/**
 * Diálogo «Crear vídeo / Recorrido»:
 * 1) Vídeo IA con Google Gemini Omni (`/api/videos/*`): anima 1 imagen o vuela de A → B.
 * 2) Vuelo de dron IA: de 2 a 6 fotogramas clave (fotos reales, renders o capturas), un tramo de
 *    pago por pareja, unidos por el servidor en un solo MP4.
 * 3) Recorrido 3D → Render en el navegador (0 € de API, fidelidad geométrica 100%).
 */
import { download } from '../export/download';
import { recordWalkthrough, walkthroughDurationS } from '../export/walkthrough';
import { blobToBase64, referenceImage, videoFrame } from '../library/bitmap';
import type { LibraryImage } from '../library/images';
import {
  estimateCost,
  type VideoDuration,
  VideoGenCancelled,
  type VideoGenClient,
  VideoGenError,
  type VideoJob,
  type VideoProviderInfo,
  type VideoProviders,
} from '../library/video';
import { walkthroughFrames } from '../library/videos';
import type { SceneView } from '../views/viewState';
import { button, h, icon } from './dom';
import { importPhotosButton, type LibraryActions } from './imageLibrary';

type Tab = 'ai' | 'drone' | 'walkthrough';

const KIND_SHORT: Record<LibraryImage['kind'], string> = {
  ai: 'Render IA',
  capture: 'Captura 3D',
  photo: 'Foto real',
};

/** Nombre corto de una imagen en los selectores: origen · tipo (tamaño). */
function imageLabel(img: LibraryImage): string {
  const origin = img.kind === 'photo' ? (img.originalName ?? img.filename) : img.viewName;
  return `${origin} · ${KIND_SHORT[img.kind]} (${img.width}×${img.height})`;
}

function usd(value: number): string {
  return value.toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
type Phase = 'edit' | 'running' | 'done';

function errMsg(error: unknown): string {
  if (error instanceof VideoGenError) return `${error.message} ${error.fix}`.trim();
  return error instanceof Error ? error.message : String(error);
}

export class VideoDialog {
  readonly element: HTMLElement;
  private readonly body = h('div', { class: 'generate-body' });
  private readonly footer = h('div', { class: 'generate-footer' });

  private tab: Tab = 'ai';
  private phase: Phase = 'edit';
  private error: string | null = null;

  // Estado vídeo IA
  private info: VideoProviders | null = null;
  private infoError: string | null = null;
  private provider = '';
  private model = '';
  private startId: string | null = null;
  private endId: string | null = null;
  private duration: VideoDuration = 6;
  private prompt = '';
  private trajectory = 'free';
  private draft = false;
  private audio: 'ambient' | 'silent' = 'ambient';
  private useReferences = false;
  private referenceIds: string[] = [];
  private requestId = crypto.randomUUID();
  private job: VideoJob | null = null;

  // Estado vuelo de dron
  private keyframes: string[] = [];
  private flightDuration: VideoDuration = 6;
  /** Tramos ya generados de un vuelo que falló (se pueden descargar). */
  private partialSegments: string[] = [];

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
  private resultSegments: string[] = [];
  private resultJoined = true;
  private runningProject: string | null = null;
  private runningTab: Tab = 'ai';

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
                'Animación fotorrealista con Google Gemini Omni o recorrido 3D → Render gratuito',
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

  /** Imágenes que pueden ser fotogramas: renders IA primero, después fotos reales y capturas. */
  private get images(): LibraryImage[] {
    const all = this.actions.ctx.captures.library.images;
    const rank = { ai: 0, photo: 1, capture: 2 } as const;
    return [...all].sort((a, b) => rank[a.kind] - rank[b.kind]);
  }

  private get views(): SceneView[] {
    return this.actions.ctx.views.views;
  }

  open(startImage?: LibraryImage, initialTab?: Tab): void {
    if (this.phase === 'done') this.reset();
    if (initialTab) this.tab = initialTab;
    if (startImage) {
      this.tab = 'ai';
      this.startId = startImage.id;
      if (this.endId === startImage.id) this.endId = null;
    } else if (!this.startId || !this.images.some((i) => i.id === this.startId)) {
      this.startId = this.images[0]?.id ?? null;
    }
    const knownImages = new Set(this.images.map((i) => i.id));
    this.keyframes = this.keyframes.filter((id) => knownImages.has(id));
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
    this.resultSegments = [];
    this.resultJoined = true;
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

  private aiProblem(): string | null {
    if (this.infoError) return this.infoError;
    if (!this.info) return 'Consultando proveedores de vídeo…';
    if (this.tab === 'drone') {
      if (this.keyframes.length < 2) {
        return 'Elige al menos 2 fotogramas clave (fotos reales, renders o capturas).';
      }
    } else if (!this.startId) {
      return 'Genera, captura o importa al menos una imagen antes de crear un vídeo.';
    }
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

  private async runAi(): Promise<void> {
    const startImg = this.images.find((i) => i.id === this.startId);
    const endImg = this.endId ? this.images.find((i) => i.id === this.endId) : undefined;
    if (!startImg) return;
    this.runningProject = this.actions.ctx.captures.project;
    this.runningTab = this.tab;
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
      const duration: VideoDuration = this.duration;
      const { job, blob } = await this.client.generate(
        {
          provider: this.provider,
          model: this.model.trim(),
          prompt: this.prompt.trim(),
          startFrame: { data: startData },
          ...(endFrame ? { endFrame } : {}),
          durationSeconds: duration,
          trajectory: this.trajectory,
          references: await this.referenceData(),
          ...(this.draft ? { resolution: '360p' } : {}),
          audio: this.audio,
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
      const project = (
        this.runningProject ??
        this.actions.ctx.captures.project ??
        'proyecto'
      ).replace(/\.[^.]+$/, '');
      this.resultFilename = `${project}_omni_${stamp}.mp4`;
      const res = job.result;
      const dims = res?.width && res?.height ? `${res.width}×${res.height} · ` : '';
      this.resultMeta = `${dims}${res?.durationSeconds ?? duration} s · ${job.model}${res?.simulated ? ' (simulado)' : ''}`;
      await this.storeVideo(blob, job.id, job.result?.simulated ?? false);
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

  private get projectSlug(): string {
    return (this.runningProject ?? this.actions.ctx.captures.project ?? 'proyecto').replace(
      /\.[^.]+$/,
      '',
    );
  }

  private async runDrone(): Promise<void> {
    const chosen = this.keyframes
      .map((id) => this.images.find((i) => i.id === id))
      .filter((img): img is LibraryImage => Boolean(img));
    if (chosen.length < 2) return;
    this.runningProject = this.actions.ctx.captures.project;
    this.runningTab = this.tab;
    this.phase = 'running';
    this.error = null;
    this.job = null;
    this.partialSegments = [];
    this.clearResult();
    this.abort = new AbortController();
    this.startedAt = Date.now();
    this.ticker = setInterval(() => this.renderProgress(), 1000);
    this.render();
    try {
      const frames: { data: string }[] = [];
      for (const img of chosen) {
        const blob = await this.actions.ctx.captures.blob(img);
        frames.push({ data: await blobToBase64(await videoFrame(blob)) });
      }
      const { job, blob } = await this.client.generate(
        {
          provider: this.provider,
          model: this.model.trim(),
          prompt: this.prompt.trim(),
          frames,
          durationSeconds: this.flightDuration,
          trajectory: this.trajectory,
          references: await this.referenceData(),
          ...(this.draft ? { resolution: '360p' } : {}),
          audio: this.audio,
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
      const res = job.result;
      this.resultBlob = blob;
      this.resultUrl = URL.createObjectURL(blob);
      this.resultSegments = res?.segmentFiles ?? [];
      this.resultJoined = res?.joined !== false;
      if (!this.resultJoined) await this.storeSegments(this.resultSegments);
      const stamp = new Date().toISOString().slice(0, 10);
      this.resultFilename = `${this.projectSlug}_vuelo-dron_${stamp}.mp4`;
      const dims = res?.width && res?.height ? `${res.width}×${res.height} · ` : '';
      const segments = this.resultSegments.length;
      this.resultMeta = `${dims}${res?.durationSeconds ?? 0} s · ${segments} tramos · ${job.model}${res?.simulated ? ' (simulado)' : ''}`;
      if (this.resultJoined) await this.storeVideo(blob, job.id, job.result?.simulated ?? false);
      this.phase = 'done';
      this.requestId = crypto.randomUUID();
      this.actions.ctx.app.notify(
        this.resultJoined
          ? 'Vuelo de dron guardado en la biblioteca.'
          : 'Vuelo generado, pero los tramos no se pudieron unir: descárgalos por separado.',
        this.resultJoined ? 'success' : 'info',
      );
    } catch (error) {
      this.phase = 'edit';
      this.error = errMsg(error);
      if (error instanceof VideoGenError) {
        this.partialSegments = error.segmentFiles;
        await this.storeSegments(this.partialSegments);
      }
      if (!(error instanceof VideoGenError) || error.definitive) {
        this.requestId = crypto.randomUUID();
      }
      if (!(error instanceof VideoGenCancelled)) {
        this.actions.ctx.app.notify('No se pudo completar el vuelo de dron.', 'error');
      }
    } finally {
      if (this.ticker) clearInterval(this.ticker);
      this.ticker = null;
      this.abort = null;
      this.render();
    }
  }

  /** Botones para descargar los tramos de un vuelo (también los de un vuelo que falló). */
  private segmentButtons(paths: readonly string[]): HTMLElement {
    const stamp = new Date().toISOString().slice(0, 10);
    return h(
      'div',
      { class: 'mat-row-actions' },
      ...paths.map((path, index) =>
        button({
          label: `Tramo ${index + 1}`,
          icon: 'download',
          variant: 'ghost',
          size: 'sm',
          onClick: () => {
            this.client
              .file(path)
              .then((blob) =>
                download(blob, `${this.projectSlug}_vuelo-dron_tramo${index + 1}_${stamp}.mp4`),
              )
              .catch((error: unknown) => this.actions.ctx.app.notify(errMsg(error), 'error'));
          },
        }),
      ),
    );
  }

  private async runWalkthrough(): Promise<void> {
    const chosen = this.selectedViews
      .map((id) => this.views.find((v) => v.id === id))
      .filter((v): v is SceneView => Boolean(v));
    if (chosen.length < 2) return;
    this.runningProject = this.actions.ctx.captures.project;
    this.runningTab = this.tab;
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
      const project = (
        this.runningProject ??
        this.actions.ctx.captures.project ??
        'proyecto'
      ).replace(/\.[^.]+$/, '');
      this.resultFilename = `${project}_recorrido_${stamp}.${out.mime.startsWith('video/mp4') ? 'mp4' : 'webm'}`;
      this.resultMeta = `${out.width}×${out.height} · ${out.durationSeconds} s · Recorrido 3D fiel (0 €)`;
      this.phase = 'done';
      await this.storeVideo(out.blob, crypto.randomUUID(), false);
      this.actions.ctx.app.notify('Recorrido 3D guardado en la biblioteca.', 'success');
    } catch (error) {
      this.phase = 'edit';
      this.error = errMsg(error);
    } finally {
      this.abort = null;
      this.render();
    }
  }

  private async storeVideo(blob: Blob, id: string, simulated: boolean): Promise<void> {
    if (!this.runningProject) return;
    await this.actions.ctx.captures.library.videos.add(
      {
        id,
        project: this.runningProject,
        filename: this.resultFilename,
        kind:
          this.runningTab === 'walkthrough'
            ? 'walkthrough'
            : this.runningTab === 'drone'
              ? 'flight'
              : 'ai',
        simulated,
        description: this.resultMeta,
      },
      blob,
    );
  }

  /** Guarda también los tramos pagados de vuelos incompletos o que no se pudieron unir. */
  private async storeSegments(paths: readonly string[]): Promise<void> {
    if (!this.runningProject) return;
    for (const [index, path] of paths.entries()) {
      try {
        const blob = await this.client.file(path);
        await this.actions.ctx.captures.library.videos.add(
          {
            id: path,
            project: this.runningProject,
            filename: `${this.runningProject.replace(/\.[^.]+$/, '')}_tramo${index + 1}.mp4`,
            kind: 'flight',
            simulated: this.providerInfo()?.simulated ?? false,
            description: `Tramo ${index + 1} de un vuelo sin unir`,
          },
          blob,
        );
      } catch (error) {
        this.actions.ctx.app.notify(
          `No se pudo guardar el tramo ${index + 1}. ${errMsg(error)}`,
          'error',
        );
      }
    }
  }

  private async referenceData(): Promise<{ data: string }[]> {
    if (!this.useReferences) return [];
    const result: { data: string }[] = [];
    for (const id of this.referenceIds) {
      const image = this.images.find((i) => i.id === id);
      if (!image || image.kind === 'photo') continue;
      result.push({
        data: await blobToBase64(await videoFrame(await this.actions.ctx.captures.blob(image))),
      });
    }
    return result;
  }

  private viewPicker(): HTMLElement {
    return h(
      'div',
      { class: 'generate-views' },
      ...this.views.map((view) => {
        const box = h('input', { type: 'checkbox', checked: this.selectedViews.includes(view.id) });
        box.addEventListener('change', () => {
          this.selectedViews = box.checked
            ? [...this.selectedViews, view.id]
            : this.selectedViews.filter((id) => id !== view.id);
        });
        return h('label', { class: 'generate-check' }, box, view.name);
      }),
    );
  }

  private fidelityOptions(): HTMLElement {
    const toggle = (
      label: string,
      checked: boolean,
      update: (value: boolean) => void,
    ): HTMLElement => {
      const input = h('input', { type: 'checkbox', checked });
      input.addEventListener('change', () => {
        update(input.checked);
        this.requestId = crypto.randomUUID();
        this.render();
      });
      return h('label', { class: 'generate-check' }, input, label);
    };
    const audio = h(
      'select',
      { class: 'select', attrs: { 'aria-label': 'Audio' } },
      h('option', { value: 'ambient', textContent: 'Solo ambiente' }),
      h('option', { value: 'silent', textContent: 'Sin sonido' }),
    );
    audio.value = this.audio;
    audio.addEventListener('change', () => {
      this.audio = audio.value as 'ambient' | 'silent';
      this.requestId = crypto.randomUUID();
    });
    const refs = h('div', { class: 'generate-views' });
    if (this.useReferences) {
      for (const image of this.images.filter((i) => i.kind !== 'photo')) {
        const box = h('input', { type: 'checkbox', checked: this.referenceIds.includes(image.id) });
        box.disabled = !box.checked && this.referenceIds.length >= 4;
        box.addEventListener('change', () => {
          this.referenceIds = box.checked
            ? [...this.referenceIds, image.id]
            : this.referenceIds.filter((id) => id !== image.id);
          this.requestId = crypto.randomUUID();
          this.render();
        });
        refs.append(h('label', { class: 'generate-check' }, box, imageLabel(image)));
      }
      if (!refs.childElementCount) {
        refs.append(
          this.note(
            'No hay renders ni capturas en la biblioteca de este proyecto: genera un Render IA o guarda una captura de una vista para usarla como referencia (las fotos reales se usan como fotogramas).',
          ),
        );
      }
    }
    return h(
      'section',
      { class: 'generate-step' },
      toggle('Borrador 360p', this.draft, (value) => {
        this.draft = value;
      }),
      this.field('Audio', audio),
      toggle(
        'Añadir referencias de arquitectura (experimental, hasta 4)',
        this.useReferences,
        (value) => {
          this.useReferences = value;
        },
      ),
      this.note(
        'Google no confirma la combinación de referencias con fotogramas inicial/final. Puede rechazar la solicitud o interpretar las imágenes de otra forma. Desactivado por defecto; no se reintenta automáticamente.',
      ),
      refs,
    );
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
      ['ai', 'Vídeo IA (Google Gemini Omni)'],
      ['drone', 'Vuelo de dron IA'],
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

    if (this.tab === 'ai') {
      this.renderAiEdit(tabs);
    } else if (this.tab === 'drone') {
      this.renderDroneEdit(tabs);
    } else {
      this.renderWalkthroughEdit(tabs);
    }
  }

  private trajectorySelect(): HTMLSelectElement {
    const select = h('select', { class: 'select', attrs: { 'aria-label': 'Trayectoria' } });
    const options = this.info?.trajectories ?? [{ id: 'free', label: 'Libre' }];
    for (const t of options) select.append(h('option', { value: t.id, textContent: t.label }));
    if (!options.some((t) => t.id === this.trajectory)) this.trajectory = 'free';
    select.value = this.trajectory;
    select.addEventListener('change', () => {
      this.trajectory = select.value;
      this.requestId = crypto.randomUUID();
    });
    return select;
  }

  private providerSelect(): HTMLSelectElement {
    const select = h('select', { class: 'select', attrs: { 'aria-label': 'Proveedor' } });
    for (const p of this.info?.providers ?? []) {
      select.append(
        h('option', {
          value: p.id,
          textContent: p.available ? p.name : `${p.name} (no disponible)`,
        }),
      );
    }
    select.value = this.provider;
    select.addEventListener('change', () => {
      this.provider = select.value;
      this.model = this.providerInfo()?.models[0] ?? '';
      this.requestId = crypto.randomUUID();
      this.render();
    });
    return select;
  }

  private promptInput(placeholder: string): HTMLTextAreaElement {
    const input = h('textarea', {
      class: 'input generate-prompt',
      rows: 3,
      value: this.prompt,
      placeholder,
      attrs: { 'aria-label': 'Indicaciones de movimiento' },
    });
    input.addEventListener('input', () => {
      this.prompt = input.value;
      this.requestId = crypto.randomUUID();
    });
    return input;
  }

  private field(label: string, control: HTMLElement): HTMLElement {
    return h(
      'label',
      { class: 'field field-stack' },
      h('span', { class: 'field-label', textContent: label }),
      control,
    );
  }

  private renderDroneEdit(tabs: HTMLElement): void {
    const imgs = this.images;
    const max = this.info?.limits.maxFrames ?? 6;
    const move = (index: number, delta: number): void => {
      const target = index + delta;
      if (target < 0 || target >= this.keyframes.length) return;
      const next = [...this.keyframes];
      [next[index], next[target]] = [next[target]!, next[index]!];
      this.keyframes = next;
      this.requestId = crypto.randomUUID();
      this.render();
    };
    const list = h('ol', { class: 'drone-keyframes' });
    this.keyframes.forEach((id, index) => {
      const img = imgs.find((i) => i.id === id);
      if (!img) return;
      const up = button({
        label: '↑',
        title: 'Subir (antes en el vuelo)',
        variant: 'ghost',
        size: 'sm',
        onClick: () => move(index, -1),
      });
      up.disabled = index === 0;
      const down = button({
        label: '↓',
        title: 'Bajar (después en el vuelo)',
        variant: 'ghost',
        size: 'sm',
        onClick: () => move(index, 1),
      });
      down.disabled = index === this.keyframes.length - 1;
      list.append(
        h(
          'li',
          { class: 'drone-keyframe' },
          h('img', { src: img.thumbnail, alt: '' }),
          h(
            'span',
            { class: 'generate-view-text' },
            h('strong', { textContent: `${index + 1}. ${KIND_SHORT[img.kind]}` }),
            h('span', { class: 'mono muted', textContent: imageLabel(img) }),
          ),
          h(
            'span',
            { class: 'row-actions' },
            up,
            down,
            button({
              icon: 'close',
              title: 'Quitar del vuelo',
              variant: 'ghost',
              size: 'sm',
              onClick: () => {
                this.keyframes = this.keyframes.filter((_, i) => i !== index);
                this.requestId = crypto.randomUUID();
                this.render();
              },
            }),
          ),
        ),
      );
    });

    const addSelect = h('select', { class: 'select', attrs: { 'aria-label': 'Añadir fotograma' } });
    addSelect.append(h('option', { value: '', textContent: 'Elige una imagen de la biblioteca…' }));
    for (const img of imgs) {
      addSelect.append(h('option', { value: img.id, textContent: imageLabel(img) }));
    }
    const full = this.keyframes.length >= max;
    addSelect.disabled = full || imgs.length === 0;
    addSelect.addEventListener('change', () => {
      if (!addSelect.value || this.keyframes.length >= max) return;
      this.keyframes = [...this.keyframes, addSelect.value];
      this.requestId = crypto.randomUUID();
      this.render();
    });
    const importer = importPhotosButton(
      this.actions.ctx,
      (added) => {
        const room = max - this.keyframes.length;
        this.keyframes = [...this.keyframes, ...added.slice(0, room).map((img) => img.id)];
        this.requestId = crypto.randomUUID();
        this.render();
      },
      'Importar fotos reales',
    );

    const durSelect = h('select', {
      class: 'select',
      attrs: { 'aria-label': 'Duración por tramo' },
    });
    for (const d of this.info?.durations ?? [4, 6, 8, 10]) {
      durSelect.append(h('option', { value: String(d), textContent: `${d} s por tramo` }));
    }
    durSelect.value = String(this.flightDuration);
    durSelect.addEventListener('change', () => {
      this.flightDuration = Number(durSelect.value) as VideoDuration;
      this.requestId = crypto.randomUUID();
      this.render();
    });

    const segments = Math.max(0, this.keyframes.length - 1);
    const total = segments * this.flightDuration;
    const provider = this.providerInfo();
    const cost = estimateCost(provider, total, this.draft ? '360p' : undefined);
    const budget =
      segments === 0
        ? 'Añade al menos 2 fotogramas clave: cada pareja consecutiva es un tramo del vuelo.'
        : `${segments} ${segments === 1 ? 'tramo' : 'tramos'} × ${this.flightDuration} s = ${total} s de vídeo` +
          (cost === null
            ? '.'
            : cost === 0
              ? ' · sin coste (proveedor simulado).'
              : ` · coste orientativo ≈ ${usd(cost)} $ a ${this.draft ? '360p' : (provider?.pricing?.resolution ?? '')} (${segments} ${segments === 1 ? 'llamada' : 'llamadas'} de pago a Google, sin reintentos).`);

    this.body.replaceChildren(
      tabs,
      h(
        'section',
        { class: 'generate-step' },
        h(
          'h3',
          {},
          h('span', { class: 'generate-num', textContent: '1' }),
          `Fotogramas clave del vuelo, en orden (máx. ${max})`,
        ),
        this.viewPicker(),
        button({
          label: 'Usar vistas del recorrido',
          variant: 'secondary',
          size: 'sm',
          onClick: () => {
            const frames = walkthroughFrames(this.images, this.selectedViews);
            this.keyframes = frames.slice(0, max).map((img) => img.id);
            this.error =
              frames.length < this.selectedViews.length
                ? 'Hay vistas sin render ni captura. Captúralas antes de usarlas.'
                : frames.length > max
                  ? `Solo caben ${max} vistas en un vuelo. Reduce la selección.`
                  : null;
            this.requestId = crypto.randomUUID();
            this.render();
          },
        }),
        this.keyframes.length > 0 ? list : null,
        h(
          'div',
          { class: 'generate-row' },
          this.field(full ? 'Máximo alcanzado' : 'Añadir fotograma', addSelect),
          h(
            'div',
            { class: 'field field-stack' },
            h('span', { class: 'field-label', textContent: 'Fotos de dron o del solar' }),
            importer,
          ),
        ),
        this.note(
          'El vuelo pasa por cada fotograma en orden: A → B → C… Mezcla fotos reales (p. ej. el solar hoy) con renders del proyecto para un vuelo «antes → después». Todas deberían tener la misma orientación (horizontal o vertical).',
        ),
      ),
      h(
        'section',
        { class: 'generate-step' },
        h(
          'h3',
          {},
          h('span', { class: 'generate-num', textContent: '2' }),
          'Trayectoria, duración y presupuesto',
        ),
        h(
          'div',
          { class: 'generate-row' },
          this.field('Trayectoria del dron', this.trajectorySelect()),
          this.field('Duración por tramo', durSelect),
          this.field('Proveedor', this.providerSelect()),
        ),
        this.promptInput(
          'Opcional: ambiente o detalles (ej.: atardecer dorado, gente en la plaza, sin coches).',
        ),
        this.note(budget, cost && cost > 0 ? 'is-warning' : ''),
        this.fidelityOptions(),
        this.info ? this.note(this.info.fidelityNote) : null,
        this.partialSegments.length > 0
          ? h(
              'div',
              { class: 'generate-suggestion' },
              h('strong', { textContent: 'Tramos ya generados del intento anterior' }),
              this.segmentButtons(this.partialSegments),
            )
          : null,
      ),
    );

    const problem = this.aiProblem();
    const go = button({
      label:
        segments > 0
          ? `Generar vuelo · ${total} s${cost ? ` · ≈ ${usd(cost)} $` : ''}`
          : 'Generar vuelo',
      icon: 'check',
      variant: 'primary',
      onClick: () => void this.runDrone(),
    });
    go.disabled = problem !== null;
    this.footer.replaceChildren(
      h('span', {
        class: `generate-status${this.error ? ' is-error' : ''}`,
        textContent:
          this.error ??
          problem ??
          `Una pulsación = ${segments} ${segments === 1 ? 'llamada' : 'llamadas'} a ${this.providerInfo()?.name ?? 'Google Gemini Omni'}, una por tramo.`,
        attrs: { role: 'status' },
      }),
      go,
    );
  }

  private renderAiEdit(tabs: HTMLElement): void {
    const imgs = this.images;
    const startSelect = h('select', {
      class: 'select',
      attrs: { 'aria-label': 'Fotograma inicial' },
    });
    for (const img of imgs) {
      startSelect.append(
        h('option', {
          value: img.id,
          textContent: imageLabel(img),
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
          textContent: imageLabel(img),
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
    for (const d of this.info?.durations ?? [4, 6, 8, 10]) {
      durSelect.append(h('option', { value: String(d), textContent: `${d} segundos` }));
    }
    durSelect.value = String(this.duration);
    durSelect.addEventListener('change', () => {
      this.duration = Number(durSelect.value) as VideoDuration;
      this.requestId = crypto.randomUUID();
      this.render();
    });

    const providerSelect = this.providerSelect();
    const promptInput = this.promptInput(
      'Opcional: describe el movimiento o ambiente (ej.: vuelo lento de dron acercándose a la plaza, personas paseando, brisa suave en los árboles).',
    );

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
          ? h(
              'div',
              {},
              this.note(
                'Genera un render IA, captura una vista o importa una foto real para animarla con Gemini Omni.',
              ),
              importPhotosButton(this.actions.ctx, (added) => {
                this.startId = added[0]?.id ?? this.startId;
                this.render();
              }),
            )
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
              'Modo transición: Gemini Omni generará un vuelo continuo desde el fotograma inicial hasta el final.',
            )
          : this.note(
              'Modo animar: Gemini Omni da vida al render elegido con movimiento suave de cámara, personas y vegetación.',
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
          this.field('Trayectoria de cámara', this.trajectorySelect()),
          h(
            'label',
            { class: 'field field-stack' },
            h('span', { class: 'field-label', textContent: 'Proveedor' }),
            providerSelect,
          ),
        ),
        this.fidelityOptions(),
        this.info ? this.note(this.info.fidelityNote) : null,
      ),
    );

    const problem = this.aiProblem();
    const aiCost = estimateCost(
      this.providerInfo(),
      this.duration,
      this.draft ? '360p' : undefined,
    );
    const go = button({
      label: `${this.endId ? 'Generar transición' : 'Generar vídeo'} (${this.duration} s${aiCost ? ` · ≈ ${usd(aiCost)} $` : ''})`,
      icon: 'check',
      variant: 'primary',
      onClick: () => void this.runAi(),
    });
    go.disabled = problem !== null;
    this.footer.replaceChildren(
      h('span', {
        class: `generate-status${this.error ? ' is-error' : ''}`,
        textContent: this.error ?? problem ?? 'Una pulsación = una llamada a Google Gemini Omni.',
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
          `Duración estimada: ~${estS} s (HD 1280×720 · MP4 si está disponible, si no WebM). Se graba en tu navegador: 0 € de coste y 100% fiel al CAD.`,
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
          this.tab === 'walkthrough'
            ? 'Grabando fotogramas del recorrido 3D en tu navegador…'
            : this.tab === 'drone'
              ? 'Cada tramo tarda entre 1 y 3 minutos y se genera uno detrás de otro. Puedes esperar aquí; cancelar detiene los tramos pendientes, pero el que esté en curso puede facturarse igualmente.'
              : 'Gemini Omni suele tardar entre 1 y 3 minutos. Puedes esperar aquí; cancelar descarta el resultado pero el proveedor puede facturar igualmente.',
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
    const progress = this.job?.progress;
    if (
      this.tab === 'drone' &&
      progress &&
      progress.segments > 1 &&
      this.job?.state === 'running'
    ) {
      label.textContent = `Tramo ${Math.max(1, progress.segment)} de ${progress.segments} · ${progress.completed} listos · ${seconds} s`;
      return;
    }
    const state =
      this.job?.state === 'running'
        ? `Generando en ${this.providerInfo()?.name ?? this.provider}`
        : this.job
          ? 'En cola en el servidor'
          : 'Enviando fotogramas a Gemini Omni';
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
        this.resultJoined
          ? null
          : this.note(
              'Los tramos no se pudieron unir sin recodificar: el vídeo de arriba es solo el primer tramo. Descarga todos y únelos en tu editor de vídeo.',
              'is-warning',
            ),
        this.resultSegments.length > 1
          ? h(
              'div',
              {},
              h('strong', { textContent: 'Tramos por separado' }),
              this.segmentButtons(this.resultSegments),
            )
          : null,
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
