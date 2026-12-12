/**
 * Diálogo «Crear vídeo / Recorrido»:
 * 1) Vídeo IA con Google Veo (`/api/videos/*`): anima 1 render o vuela de Vista A → Vista B.
 * 2) Recorrido 3D → Render en el navegador (0 € de API, fidelidad geométrica 100%).
 */
import { download } from '../export/download';
import { recordWalkthrough, walkthroughDurationS } from '../export/walkthrough';
import { blobToBase64, referenceImage } from '../library/bitmap';
import type { LibraryImage } from '../library/images';
import {
  type VideoDuration,
  VideoGenCancelled,
  type VideoGenClient,
  VideoGenError,
  type VideoJob,
  type VideoProviderInfo,
  type VideoProviders,
} from '../library/video';
import type { SceneView } from '../views/viewState';
import { button, h, icon } from './dom';
import type { LibraryActions } from './imageLibrary';

type Tab = 'veo' | 'walkthrough';
type Phase = 'edit' | 'running' | 'done';

function errMsg(error: unknown): string {
  if (error instanceof VideoGenError) return `${error.message} ${error.fix}`.trim();
  return error instanceof Error ? error.message : String(error);
}

export class VideoDialog {
  readonly element: HTMLElement;
  private readonly body = h('div', { class: 'generate-body' });
  private readonly footer = h('div', { class: 'generate-footer' });

  private tab: Tab = 'veo';
  private phase: Phase = 'edit';
  private error: string | null = null;

  // Estado Veo
  private info: VideoProviders | null = null;
  private infoError: string | null = null;
  private provider = '';
  private model = '';
  private startId: string | null = null;
  private endId: string | null = null;
  private duration: VideoDuration = 6;
  private prompt = '';
  private requestId = crypto.randomUUID();
  private job: VideoJob | null = null;

  // Estado Recorrido 3D
  private selectedViews: string[] = [];
  private showRenders = true;
  private walkLabel = '';
  private walkProgress = 0;

  // Ejecución y resultado
  private abort: AbortController | null = null;
  private startedAt = 0;
  private ticker: ReturnType<typeof setInterval> | null = null;
  private resultBlob: Blob | null = null;
  private resultUrl: string | null = null;
  private resultFilename = 'extrude_video.mp4';
  private resultMeta = '';

  constructor(
    private readonly actions: LibraryActions,
    private readonly client: VideoGenClient,
  ) {
    this.element = h(
      'div',
      {
        class: 'library-overlay generate-overlay',
        hidden: true,
        attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Crear vídeo y recorrido' },
      },
      h(
        'div',
        { class: 'library-card generate-card' },
        h(
          'header',
          { class: 'library-header' },
          h(
            'div',
            { class: 'library-heading' },
            h('h2', { class: 'library-title', textContent: 'Vídeo y recorrido arquitectónico' }),
            h('span', {
              class: 'library-summary',
              textContent:
                'Animación fotorrealista con Google Veo o recorrido 3D → Render gratuito',
            }),
          ),
          button({
            label: 'Cerrar',
            icon: 'close',
            variant: 'ghost',
            size: 'sm',
            onClick: () => this.close(),
          }),
        ),
        this.body,
        this.footer,
      ),
    );
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && this.visible && !actions.viewer.visible) {
        event.stopImmediatePropagation();
        this.close();
      }
    });
    document.body.append(this.element);
  }

  get visible(): boolean {
    return !this.element.hidden;
  }

  private get images(): LibraryImage[] {
    const all = this.actions.ctx.captures.library.images;
    const ai = all.filter((img) => img.kind === 'ai');
    return ai.length > 0 ? [...ai, ...all.filter((img) => img.kind !== 'ai')] : all;
  }

  private get views(): SceneView[] {
    return this.actions.ctx.views.views;
  }

  open(startImage?: LibraryImage, initialTab?: Tab): void {
    if (this.phase === 'done') this.reset();
    if (initialTab) this.tab = initialTab;
    if (startImage) {
      this.tab = 'veo';
      this.startId = startImage.id;
      if (this.endId === startImage.id) this.endId = null;
    } else if (!this.startId || !this.images.some((i) => i.id === this.startId)) {
      this.startId = this.images[0]?.id ?? null;
    }
    const knownViews = new Set(this.views.map((v) => v.id));
    this.selectedViews = this.selectedViews.filter((id) => knownViews.has(id));
    if (this.selectedViews.length === 0) {
      this.selectedViews = this.views.slice(0, 4).map((v) => v.id);
    }
    this.element.hidden = false;
    this.render();
    void this.loadProviders();
  }

  close(): void {
    this.element.hidden = true;
  }

  private clearResult(): void {
    if (this.resultUrl) URL.revokeObjectURL(this.resultUrl);
    this.resultUrl = null;
    this.resultBlob = null;
    this.resultMeta = '';
  }

  private reset(): void {
    this.phase = 'edit';
    this.error = null;
    this.job = null;
    this.requestId = crypto.randomUUID();
    this.clearResult();
  }

  private providerInfo(): VideoProviderInfo | undefined {
    return this.info?.providers.find((p) => p.id === this.provider);
  }

  private async loadProviders(): Promise<void> {
    try {
      this.info = await this.client.providers();
      this.infoError = null;
      if (!this.providerInfo()?.available) {
        const first = this.info.providers.find((p) => p.available);
        this.provider = (first ?? this.info.providers[0])?.id ?? '';
        this.model = this.providerInfo()?.models[0] ?? '';
      }
    } catch (error) {
      this.info = null;
      this.infoError = errMsg(error);
    }
    this.render();
  }

  private veoProblem(): string | null {
    if (this.infoError) return this.infoError;
    if (!this.info) return 'Consultando proveedores de vídeo…';
    if (!this.startId) return 'Genera o captura al menos una imagen antes de crear un vídeo.';
    const provider = this.providerInfo();
    if (!provider) return 'No hay proveedores de vídeo configurados en el servidor.';
    if (!provider.available) return `${provider.name}: ${provider.reason ?? 'no disponible'}`;
    if (!this.model.trim()) return 'Indica el modelo de vídeo.';
    if (this.prompt.length > this.info.limits.maxPromptChars) {
      return `El prompt supera ${this.info.limits.maxPromptChars} caracteres.`;
    }
    return null;
  }

  private walkthroughProblem(): string | null {
    if (this.selectedViews.length < 2) {
      return 'Elige al menos 2 vistas guardadas para grabar un recorrido.';
    }
    return null;
  }

  private async runVeo(): Promise<void> {
    const startImg = this.images.find((i) => i.id === this.startId);
    const endImg = this.endId ? this.images.find((i) => i.id === this.endId) : undefined;
    if (!startImg) return;
    this.phase = 'running';
    this.error = null;
    this.job = null;
    this.clearResult();
    this.abort = new AbortController();
    this.startedAt = Date.now();
    this.ticker = setInterval(() => this.renderProgress(), 1000);
    this.render();
    try {
      const startBlob = await this.actions.ctx.captures.blob(startImg);
      const startRef = await referenceImage(startBlob, startImg.width, startImg.height);
      const startData = await blobToBase64(startRef.blob);
      let endFrame: { data: string } | undefined;
      if (endImg) {
        const endBlob = await this.actions.ctx.captures.blob(endImg);
        const endRef = await referenceImage(endBlob, endImg.width, endImg.height);
        endFrame = { data: await blobToBase64(endRef.blob) };
      }
      const duration: VideoDuration = endFrame ? 8 : this.duration;
      const { job, blob } = await this.client.generate(
        {
          provider: this.provider,
          model: this.model.trim(),
          prompt: this.prompt.trim(),
          startFrame: { data: startData },
          ...(endFrame ? { endFrame } : {}),
          durationSeconds: duration,
          requestId: this.requestId,
        },
        {
          signal: this.abort.signal,
          onJob: (current) => {
            this.job = current;
            this.renderProgress();
          },
        },
      );
      this.resultBlob = blob;
      this.resultUrl = URL.createObjectURL(blob);
      const stamp = new Date().toISOString().slice(0, 10);
      const project = (this.actions.ctx.captures.project ?? 'proyecto').replace(/\.[^.]+$/, '');
      this.resultFilename = `${project}_veo_${stamp}.mp4`;
      const res = job.result;
      const dims = res?.width && res?.height ? `${res.width}×${res.height} · ` : '';
      this.resultMeta = `${dims}${res?.durationSeconds ?? duration} s · ${job.model}${res?.simulated ? ' (simulado)' : ''}`;
      this.phase = 'done';
      this.requestId = crypto.randomUUID();
      this.actions.ctx.app.notify('Vídeo generado y listo para descargar.', 'success');
    } catch (error) {
      this.phase = 'edit';
      this.error = errMsg(error);
      if (!(error instanceof VideoGenError) || error.definitive) {
        this.requestId = crypto.randomUUID();
      }
      if (!(error instanceof VideoGenCancelled)) {
        this.actions.ctx.app.notify('No se pudo completar el vídeo.', 'error');
      }
    } finally {
      if (this.ticker) clearInterval(this.ticker);
      this.ticker = null;
      this.abort = null;
      this.render();
    }
  }

  private async runWalkthrough(): Promise<void> {
    const chosen = this.selectedViews
      .map((id) => this.views.find((v) => v.id === id))
      .filter((v): v is SceneView => Boolean(v));
    if (chosen.length < 2) return;
    this.phase = 'running';
    this.error = null;
    this.walkProgress = 0;
    this.walkLabel = 'Preparando recorrido 3D…';
    this.clearResult();
    this.abort = new AbortController();
    this.startedAt = Date.now();
    this.render();
    try {
      const out = await recordWalkthrough(this.actions.ctx.app, chosen, this.actions.ctx.captures, {
        showRenders: this.showRenders,
        signal: this.abort.signal,
        onProgress: (fraction, label) => {
          this.walkProgress = fraction;
          this.walkLabel = label;
          this.renderProgress();
        },
      });
      this.resultBlob = out.blob;
      this.resultUrl = URL.createObjectURL(out.blob);
      const stamp = new Date().toISOString().slice(0, 10);
      const project = (this.actions.ctx.captures.project ?? 'proyecto').replace(/\.[^.]+$/, '');
      this.resultFilename = `${project}_recorrido_${stamp}.webm`;
      this.resultMeta = `${out.width}×${out.height} · ${out.durationSeconds} s · Recorrido 3D fiel (0 €)`;
      this.phase = 'done';
      this.actions.ctx.app.notify('Recorrido 3D grabado y listo para descargar.', 'success');
    } catch (error) {
      this.phase = 'edit';
      this.error = errMsg(error);
    } finally {
      this.abort = null;
      this.render();
    }
  }

  private note(text: string, kind = ''): HTMLElement {
    return h('p', { class: `library-note${kind ? ` ${kind}` : ''}`, textContent: text });
  }

  private render(): void {
    if (this.phase === 'running') this.renderRunning();
    else if (this.phase === 'done') this.renderDone();
    else this.renderEdit();
  }

  private renderEdit(): void {
    const tabs = h('div', { class: 'generate-categories', attrs: { role: 'tablist' } });
    for (const [id, label] of [
      ['veo', 'Vídeo IA (Google Veo)'],
      ['walkthrough', 'Recorrido 3D → Render (gratis)'],
    ] as const) {
      const btn = button({
        label,
        variant: 'ghost',
        size: 'sm',
        onClick: () => {
          this.tab = id;
          this.error = null;
          this.render();
        },
      });
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', String(this.tab === id));
      btn.classList.toggle('is-active', this.tab === id);
      tabs.append(btn);
    }

    if (this.tab === 'veo') {
      this.renderVeoEdit(tabs);
    } else {
      this.renderWalkthroughEdit(tabs);
    }
  }

  private renderVeoEdit(tabs: HTMLElement): void {
    const imgs = this.images;
    const startSelect = h('select', {
      class: 'select',
      attrs: { 'aria-label': 'Fotograma inicial' },
    });
    for (const img of imgs) {
      startSelect.append(
        h('option', {
          value: img.id,
          textContent: `${img.viewName} · ${img.kind === 'ai' ? 'Render IA' : 'Captura 3D'} (${img.width}×${img.height})`,
        }),
      );
    }
    if (this.startId) startSelect.value = this.startId;
    startSelect.addEventListener('change', () => {
      this.startId = startSelect.value || null;
      if (this.endId === this.startId) this.endId = null;
      this.requestId = crypto.randomUUID();
      this.render();
    });

    const endSelect = h('select', { class: 'select', attrs: { 'aria-label': 'Fotograma final' } });
    endSelect.append(
      h('option', { value: '', textContent: 'Ninguno (animar solo el fotograma inicial)' }),
    );
    for (const img of imgs) {
      if (img.id === this.startId) continue;
      endSelect.append(
        h('option', {
          value: img.id,
          textContent: `${img.viewName} · ${img.kind === 'ai' ? 'Render IA' : 'Captura 3D'} (${img.width}×${img.height})`,
        }),
      );
    }
    endSelect.value = this.endId ?? '';
    endSelect.addEventListener('change', () => {
      this.endId = endSelect.value || null;
      this.requestId = crypto.randomUUID();
      this.render();
    });

    const durSelect = h('select', { class: 'select', attrs: { 'aria-label': 'Duración' } });
    for (const d of this.info?.durations ?? [4, 6, 8]) {
      durSelect.append(h('option', { value: String(d), textContent: `${d} segundos` }));
    }
    durSelect.value = String(this.endId ? 8 : this.duration);
    durSelect.disabled = Boolean(this.endId);
    durSelect.addEventListener('change', () => {
      this.duration = Number(durSelect.value) as VideoDuration;
      this.requestId = crypto.randomUUID();
    });

    const providerSelect = h('select', { class: 'select', attrs: { 'aria-label': 'Proveedor' } });
    for (const p of this.info?.providers ?? []) {
      providerSelect.append(
        h('option', {
          value: p.id,
          textContent: p.available ? p.name : `${p.name} (no disponible)`,
        }),
      );
    }
    providerSelect.value = this.provider;
    providerSelect.addEventListener('change', () => {
      this.provider = providerSelect.value;
      this.model = this.providerInfo()?.models[0] ?? '';
      this.requestId = crypto.randomUUID();
      this.render();
    });

    const promptInput = h('textarea', {
      class: 'input generate-prompt',
      rows: 3,
      value: this.prompt,
      placeholder:
        'Opcional: describe el movimiento o ambiente (ej.: vuelo lento de dron acercándose a la plaza, personas paseando, brisa suave en los árboles).',
      attrs: { 'aria-label': 'Indicaciones de movimiento' },
    });
    promptInput.addEventListener('input', () => {
      this.prompt = promptInput.value;
      this.requestId = crypto.randomUUID();
    });

    const startImg = imgs.find((i) => i.id === this.startId);
    const endImg = this.endId ? imgs.find((i) => i.id === this.endId) : undefined;
    const previews = h('div', { class: 'generate-sent' });
    if (startImg) {
      previews.append(
        h(
          'figure',
          {},
          h('img', { src: startImg.thumbnail, alt: '' }),
          h('figcaption', { class: 'mono', textContent: `Inicio: ${startImg.viewName}` }),
        ),
      );
    }
    if (endImg) {
      previews.append(
        h(
          'figure',
          {},
          h('img', { src: endImg.thumbnail, alt: '' }),
          h('figcaption', { class: 'mono', textContent: `Final: ${endImg.viewName}` }),
        ),
      );
    }

    this.body.replaceChildren(
      tabs,
      h(
        'section',
        { class: 'generate-step' },
        h(
          'h3',
          {},
          h('span', { class: 'generate-num', textContent: '1' }),
          'Fotogramas de referencia',
        ),
        imgs.length === 0
          ? this.note('Genera antes un render IA (o captura una vista) para animarlo con Veo.')
          : h(
              'div',
              { class: 'generate-row' },
              h(
                'label',
                { class: 'field field-stack' },
                h('span', { class: 'field-label', textContent: 'Fotograma inicial' }),
                startSelect,
              ),
              h(
                'label',
                { class: 'field field-stack' },
                h('span', { class: 'field-label', textContent: 'Fotograma final (opcional)' }),
                endSelect,
              ),
            ),
        previews,
        this.endId
          ? this.note(
              'Modo transición: Veo generará un vuelo continuo de 8 s desde el fotograma inicial hasta el final.',
            )
          : this.note(
              'Modo animar: Veo da vida al render elegido con movimiento suave de cámara, personas y vegetación.',
            ),
      ),
      h(
        'section',
        { class: 'generate-step' },
        h(
          'h3',
          {},
          h('span', { class: 'generate-num', textContent: '2' }),
          'Movimiento, duración y proveedor',
        ),
        promptInput,
        h(
          'div',
          { class: 'generate-row' },
          h(
            'label',
            { class: 'field field-stack' },
            h('span', { class: 'field-label', textContent: 'Duración' }),
            durSelect,
          ),
          h(
            'label',
            { class: 'field field-stack' },
            h('span', { class: 'field-label', textContent: 'Proveedor' }),
            providerSelect,
          ),
        ),
        this.info ? this.note(this.info.fidelityNote) : null,
      ),
    );

    const problem = this.veoProblem();
    const go = button({
      label: this.endId ? 'Generar vuelo (8 s)' : `Generar vídeo (${this.duration} s)`,
      icon: 'check',
      variant: 'primary',
      onClick: () => void this.runVeo(),
    });
    go.disabled = problem !== null;
    this.footer.replaceChildren(
      h('span', {
        class: `generate-status${this.error ? ' is-error' : ''}`,
        textContent: this.error ?? problem ?? 'Una pulsación = una llamada a Google Veo.',
        attrs: { role: 'status' },
      }),
      go,
    );
  }

  private renderWalkthroughEdit(tabs: HTMLElement): void {
    const list = h('div', { class: 'generate-views' });
    for (const view of this.views) {
      const checked = this.selectedViews.includes(view.id);
      const box = h('input', { type: 'checkbox', checked });
      box.addEventListener('change', () => {
        this.selectedViews = box.checked
          ? [...this.selectedViews, view.id]
          : this.selectedViews.filter((id) => id !== view.id);
        this.render();
      });
      const hasAi = this.actions.ctx.captures.library.images.some(
        (img) => img.viewId === view.id && img.kind === 'ai' && !img.simulated,
      );
      const thumb = view.thumbnailDataUrl?.startsWith('data:image/')
        ? h('img', { src: view.thumbnailDataUrl, alt: '' })
        : icon('image', 14);
      list.append(
        h(
          'label',
          { class: `generate-view${checked ? ' is-checked' : ''}` },
          box,
          h('span', { class: 'generate-view-thumb' }, thumb),
          h(
            'span',
            { class: 'generate-view-text' },
            h('strong', { textContent: view.name }),
            h('span', {
              class: 'mono muted',
              textContent: hasAi ? 'con render IA listo' : 'solo modelo 3D',
            }),
          ),
        ),
      );
    }

    const rendersToggle = h('input', { type: 'checkbox', checked: this.showRenders });
    rendersToggle.addEventListener('change', () => {
      this.showRenders = rendersToggle.checked;
      this.render();
    });

    const renderStops = this.showRenders
      ? this.selectedViews.filter((id) =>
          this.actions.ctx.captures.library.images.some(
            (img) => img.viewId === id && img.kind === 'ai' && !img.simulated,
          ),
        ).length
      : 0;
    const estS = walkthroughDurationS(this.selectedViews.length, renderStops);

    this.body.replaceChildren(
      tabs,
      h(
        'section',
        { class: 'generate-step' },
        h(
          'h3',
          {},
          h('span', { class: 'generate-num', textContent: '1' }),
          'Vistas del recorrido (en orden)',
        ),
        this.views.length < 2
          ? this.note('Guarda al menos 2 vistas (tecla N) para grabar un recorrido 3D.')
          : list,
        h(
          'label',
          { class: 'generate-check' },
          rendersToggle,
          h('span', {
            textContent:
              'En cada parada, hacer transición suave del modelo 3D al render IA aprobado de esa vista.',
          }),
        ),
        this.note(
          `Duración estimada: ~${estS} s (HD 1280×720 WebM). Se graba en tu navegador: 0 € de coste y 100% fiel al CAD.`,
        ),
      ),
    );

    const problem = this.walkthroughProblem();
    const go = button({
      label: 'Grabar recorrido',
      icon: 'check',
      variant: 'primary',
      onClick: () => void this.runWalkthrough(),
    });
    go.disabled = problem !== null;
    this.footer.replaceChildren(
      h('span', {
        class: `generate-status${this.error ? ' is-error' : ''}`,
        textContent: this.error ?? problem ?? 'No sale nada de tu ordenador.',
        attrs: { role: 'status' },
      }),
      go,
    );
  }

  private renderRunning(): void {
    this.body.replaceChildren(
      h(
        'div',
        { class: 'generate-running', attrs: { role: 'status', 'aria-live': 'polite' } },
        h(
          'div',
          { class: 'layer-heights-progress is-indeterminate' },
          h('span', { class: 'generate-elapsed' }),
          h('div', { class: 'progress-track' }, h('div', { class: 'progress-bar' })),
        ),
        this.note(
          this.tab === 'veo'
            ? 'Google Veo suele tardar entre 45 y 120 segundos. Puedes esperar aquí; cancelar descarta el resultado pero el proveedor puede facturar igualmente.'
            : 'Grabando fotogramas del recorrido 3D en tu navegador…',
        ),
      ),
    );
    this.footer.replaceChildren(
      h('span', { class: 'generate-status', textContent: '' }),
      button({
        label: 'Cancelar',
        variant: 'secondary',
        onClick: () => this.abort?.abort(),
      }),
    );
    this.renderProgress();
  }

  private renderProgress(): void {
    const label = this.body.querySelector('.generate-elapsed');
    if (!label) return;
    if (this.tab === 'walkthrough') {
      label.textContent = `${this.walkLabel} · ${Math.round(this.walkProgress * 100)}%`;
      return;
    }
    const seconds = Math.round((Date.now() - this.startedAt) / 1000);
    const state =
      this.job?.state === 'running'
        ? `Generando en ${this.providerInfo()?.name ?? this.provider}`
        : this.job
          ? 'En cola en el servidor'
          : 'Enviando fotogramas a Veo';
    label.textContent = `${state} · ${seconds} s`;
  }

  private renderDone(): void {
    const video = this.resultUrl
      ? h('video', {
          src: this.resultUrl,
          attrs: {
            controls: 'true',
            autoplay: 'true',
            loop: 'true',
            muted: 'true',
            playsinline: 'true',
            style: 'width:100%;max-height:420px;border-radius:8px;background:#000;',
          },
        })
      : null;

    this.body.replaceChildren(
      h(
        'div',
        { class: 'generate-result' },
        video,
        h(
          'dl',
          { class: 'kv generate-kv' },
          h('dt', { textContent: 'Resultado' }),
          h('dd', { class: 'mono', textContent: this.resultMeta }),
          h('dt', { textContent: 'Archivo' }),
          h('dd', { class: 'mono', textContent: this.resultFilename }),
        ),
      ),
    );
    this.footer.replaceChildren(
      h('span', { class: 'generate-status', textContent: 'Vídeo listo para descargar.' }),
      button({
        label: 'Descargar vídeo',
        icon: 'download',
        variant: 'primary',
        onClick: () => {
          if (this.resultBlob) download(this.resultBlob, this.resultFilename);
        },
      }),
      button({
        label: 'Crear otro',
        variant: 'secondary',
        onClick: () => {
          this.reset();
          this.render();
        },
      }),
    );
  }
}
