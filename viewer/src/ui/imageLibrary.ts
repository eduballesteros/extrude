/**
 * Interfaz de la biblioteca de vistas e imágenes. El panel de vistas y la biblioteca del menú
 * principal usan las mismas piezas (`imageItem`, `ImageViewer`) sobre la misma `ImageLibrary`:
 * no hay dos listas que puedan desincronizarse.
 */
import { download } from '../export/download';
import type { App } from '../app';
import { exportPresentationSheet, type SheetItem } from '../export/sheet';
import { edgeOverlayDataUrl } from '../library/bitmap';
import type { Captures } from '../library/captures';
import {
  type CapturePreset,
  kindLabel,
  type LibraryImage,
  resolutionLabel,
} from '../library/images';
import type { ViewManager } from '../views/viewManager';
import type { SceneView } from '../views/viewState';
import { button, h, icon } from './dom';

const CONFIRM_MS = 3000;

export interface LibraryContext {
  app: App;
  views: ViewManager;
  captures: Captures;
  /** Abre el flujo de generación con IA, opcionalmente con una vista ya elegida. */
  generate(viewId?: string): void;
  /** Abre el flujo de generación fijando una imagen IA aprobada como referencia de estilo. */
  useAsStyle?(image: LibraryImage): void;
  /** Abre el diálogo de vídeo (Google Gemini Omni o recorrido 3D → Render). */
  video?(startImage?: LibraryImage): void;
  /** Abre el modo de edición selectiva con máscara 3D sobre un render IA aprobado. */
  editRegion?(image: LibraryImage): void;
}

/**
 * Botón «Importar fotos» (con su selector de archivos oculto): añade fotos reales a la biblioteca
 * y avisa de lo añadido y de los archivos rechazados. `onAdded` recibe las fotos nuevas.
 */
export function importPhotosButton(
  ctx: { captures: Captures; app: App },
  onAdded?: (images: LibraryImage[]) => void,
  label = 'Importar fotos',
): HTMLElement {
  const input = h('input', {
    type: 'file',
    attrs: {
      accept: 'image/jpeg,image/png,image/webp',
      multiple: 'true',
      hidden: 'true',
      'aria-label': 'Elegir fotos reales para importar',
    },
  });
  input.addEventListener('change', () => {
    const files = [...(input.files ?? [])];
    input.value = '';
    if (files.length === 0) return;
    ctx.captures
      .importPhotos(files)
      .then(({ added, problems }) => {
        if (added.length > 0) {
          ctx.app.notify(
            `${added.length} ${added.length === 1 ? 'foto importada' : 'fotos importadas'} a la biblioteca.`,
            'success',
          );
          onAdded?.(added);
        }
        if (problems.length > 0) ctx.app.notify(problems.join(' '), 'error');
      })
      .catch((error: unknown) => ctx.app.notify(message(error), 'error'));
  });
  const trigger = button({
    label,
    icon: 'upload',
    variant: 'secondary',
    size: 'sm',
    title:
      'Añade fotos reales (de dron, del solar o del entorno) para animarlas o volar entre ellas',
    onClick: () => input.click(),
  });
  return h('span', { class: 'import-photos' }, trigger, input);
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('es-ES', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatBytes(bytes: number): string {
  return bytes >= 1_048_576
    ? `${(bytes / 1_048_576).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} kB`;
}

/** Etiquetas que explican qué es exactamente la imagen (nunca se presenta lo que no es). */
export function imageBadges(image: LibraryImage): { text: string; kind: string; title: string }[] {
  const badges: { text: string; kind: string; title: string }[] = [];
  const resolution = resolutionLabel(image.width, image.height);
  if (image.upscaledFrom) {
    badges.push({
      text: `Ampliada${resolution ? ` a ${resolution}` : ''}`,
      kind: 'warn',
      title:
        'Ampliación por interpolación de la imagen recibida: no es una generación nativa a esta resolución.',
    });
  } else if (resolution) {
    badges.push({
      text: image.kind === 'ai' && !image.simulated ? `${resolution} nativo` : resolution,
      kind: 'ok',
      title:
        image.kind === 'ai'
          ? 'Resolución real del archivo que devolvió el proveedor.'
          : 'Renderizada por el visor a esta resolución.',
    });
  }
  if (image.kind === 'ai' && image.matchesRequest === false && !image.upscaledFrom) {
    badges.push({
      text: 'Menor que la pedida',
      kind: 'warn',
      title: `Se pidió ${image.requested?.label ?? 'otra resolución'} y el proveedor devolvió ${image.width}×${image.height}.`,
    });
  }
  if (image.kind === 'ai' && image.fidelity && !image.simulated) {
    const { score, level } = image.fidelity;
    badges.push({
      text: level === 'low' ? `Revisar 3D (${score}%)` : `Fidelidad ${score}%`,
      kind: level === 'high' ? 'ok' : level === 'low' ? 'warn' : 'info',
      title:
        'Alineación automática de aristas estructurales respecto a la captura 3D original (pulsa Comparar → Aristas 3D para inspeccionarla).',
    });
  }
  return badges;
}

/** Acciones sobre imágenes, compartidas por el panel de vistas y la biblioteca. */
export class LibraryActions {
  readonly viewer: ImageViewer;

  constructor(readonly ctx: LibraryContext) {
    this.viewer = new ImageViewer(this);
  }

  private notifyError(error: unknown): void {
    this.ctx.app.notify(message(error), 'error');
  }

  open(image: LibraryImage): void {
    void this.viewer.show(image);
  }

  compare(image: LibraryImage): void {
    const source = this.ctx.captures.library.sourceOf(image);
    if (!source) {
      this.ctx.app.notify('No queda ninguna captura original de esa vista para comparar.');
      return;
    }
    void this.viewer.show(image, source);
  }

  useAsStyle(image: LibraryImage): void {
    this.viewer.close();
    this.ctx.useAsStyle?.(image);
  }

  video(startImage?: LibraryImage): void {
    this.viewer.close();
    this.ctx.video?.(startImage);
  }

  editRegion(image: LibraryImage): void {
    this.viewer.close();
    this.ctx.editRegion?.(image);
  }

  async exportSheet(images: readonly LibraryImage[], subtitle: string): Promise<void> {
    const project = this.ctx.captures.project ?? 'Proyecto';
    try {
      const items: SheetItem[] = [];
      for (const img of images.slice(0, 4)) {
        const blob = await this.ctx.captures.library.blob(img.id);
        if (!blob) continue;
        const fid = img.fidelity && !img.simulated ? ` · Fidelidad ${img.fidelity.score}%` : '';
        items.push({
          blob,
          title: `${img.viewName} — ${kindLabel(img)}`,
          meta: `${img.width}×${img.height}${fid}`,
        });
      }
      if (items.length === 0) {
        this.ctx.app.notify(
          'No hay archivos de imagen disponibles para montar la lámina.',
          'error',
        );
        return;
      }
      const filename = await exportPresentationSheet(project, subtitle, items);
      this.ctx.app.notify(`Lámina A3 descargada (${filename}).`, 'success');
    } catch (error) {
      this.notifyError(error);
    }
  }

  download(image: LibraryImage): void {
    this.ctx.captures.download(image).catch((error: unknown) => this.notifyError(error));
  }

  async upscale(image: LibraryImage): Promise<void> {
    try {
      const result = await this.ctx.captures.upscale(image);
      this.ctx.app.notify(
        `Ampliada a ${result.width}×${result.height} y guardada aparte (no es 4K nativo).`,
        'success',
      );
    } catch (error) {
      this.notifyError(error);
    }
  }

  remove(image: LibraryImage): void {
    this.ctx.captures.library.remove(image.id).catch((error: unknown) => this.notifyError(error));
  }

  /** Captura la vista, la guarda en la biblioteca y la descarga. */
  async capture(view: SceneView, preset: CapturePreset): Promise<LibraryImage | null> {
    const { width, height } = this.ctx.captures.size(view, preset);
    try {
      this.ctx.app.notify(`Capturando «${view.name}» a ${width}×${height}…`);
      const image = await this.ctx.captures.capture(view.id, preset);
      await this.ctx.captures.download(image);
      this.ctx.app.notify(
        `Captura ${image.width}×${image.height} guardada en la biblioteca y descargada.`,
        'success',
      );
      return image;
    } catch (error) {
      this.notifyError(error);
      return null;
    }
  }
}

/** Botón que pide un segundo clic para borrar (sin diálogos modales). */
export function confirmButton(title: string, onConfirm: () => void): HTMLButtonElement {
  const el = button({ icon: 'trash', title, variant: 'ghost', size: 'sm' });
  el.addEventListener('click', (event) => {
    event.stopPropagation();
    if (el.dataset['armed']) {
      onConfirm();
      return;
    }
    el.dataset['armed'] = '1';
    el.classList.add('is-armed');
    el.title = 'Pulsa otra vez para confirmar';
    setTimeout(() => {
      delete el.dataset['armed'];
      el.classList.remove('is-armed');
      el.title = title;
    }, CONFIRM_MS);
  });
  return el;
}

/**
 * Una imagen de la biblioteca. `compact` (panel de vistas): miniatura, tipo, dimensiones y
 * acciones. Completa (biblioteca): además fecha, vista de origen, prompt y proveedor.
 */
export function imageItem(
  image: LibraryImage,
  actions: LibraryActions,
  compact: boolean,
): HTMLElement {
  const thumb = h('button', {
    type: 'button',
    class: 'lib-thumb',
    title: 'Abrir a tamaño completo',
    attrs: { style: `aspect-ratio:${image.width}/${image.height}` },
  });
  if (image.thumbnail.startsWith('data:image/')) {
    thumb.append(h('img', { src: image.thumbnail, alt: '' }));
  } else {
    thumb.append(icon('image', 14));
  }
  thumb.addEventListener('click', () => actions.open(image));

  const badges = h('span', { class: 'lib-badges' });
  for (const badge of imageBadges(image)) {
    badges.append(
      h('span', {
        class: `lib-badge is-${badge.kind}`,
        textContent: badge.text,
        title: badge.title,
      }),
    );
  }
  const title = h(
    'div',
    { class: 'lib-title' },
    h('span', { class: `lib-kind is-${image.kind}`, textContent: kindLabel(image) }),
    badges,
  );
  const meta = h('div', {
    class: 'lib-meta mono',
    textContent: `${image.width}×${image.height} · ${formatDate(image.createdAt)}${compact ? '' : ` · ${formatBytes(image.bytes)}`}`,
    title: image.filename,
  });
  const body = h('div', { class: 'lib-body' }, title, meta);
  if (!compact) {
    body.append(
      h('div', { class: 'lib-name', textContent: image.filename, title: 'Nombre del archivo' }),
      h('div', {
        class: 'lib-origin',
        textContent:
          image.kind === 'photo'
            ? `Foto importada: ${image.originalName ?? image.filename}`
            : `Vista de origen: ${image.viewName}`,
      }),
    );
    if (image.kind === 'ai') {
      body.append(
        h('div', {
          class: 'lib-origin',
          textContent: `${image.providerName ?? image.provider ?? 'Proveedor'} · ${image.model ?? '—'}${image.requested ? ` · pedido: ${image.requested.label}` : ''}`,
        }),
        h('p', { class: 'lib-prompt', textContent: image.prompt ?? '', title: 'Prompt' }),
      );
    }
  }

  const row = h('div', { class: 'row-actions lib-actions' });
  if (image.kind === 'ai') {
    row.append(
      button({
        icon: 'copy',
        title: 'Comparar con la captura original',
        variant: 'ghost',
        size: 'sm',
        onClick: () => actions.compare(image),
      }),
    );
    if (!image.simulated && actions.ctx.useAsStyle) {
      row.append(
        button({
          icon: 'palette',
          title: 'Usar este render como referencia de estilo y materiales para otras vistas',
          variant: 'ghost',
          size: 'sm',
          onClick: () => actions.useAsStyle(image),
        }),
      );
    }
    const size = actions.ctx.captures.upscaleSize(image);
    if (size && !image.upscaledFrom) {
      row.append(
        button({
          icon: 'frame',
          title: `Ampliar a ${size.width}×${size.height} (interpolación; se guarda aparte y se marca como ampliada)`,
          variant: 'ghost',
          size: 'sm',
          onClick: () => void actions.upscale(image),
        }),
      );
    }
  }
  row.append(
    button({
      icon: 'download',
      title: `Descargar ${image.filename}`,
      variant: 'ghost',
      size: 'sm',
      onClick: () => actions.download(image),
    }),
    confirmButton('Eliminar esta imagen (la vista no se borra)', () => actions.remove(image)),
  );
  return h(
    'div',
    { class: `lib-item${compact ? ' is-compact' : ''}`, data: { image: image.id } },
    thumb,
    body,
    row,
  );
}

/** Imagen a tamaño completo, o comparación original / resultado con una cortinilla. */
export class ImageViewer {
  readonly element: HTMLElement;
  private readonly stage = h('div', { class: 'viewer-stage' });
  private readonly caption = h('div', { class: 'viewer-caption' });
  private readonly bar = h('div', { class: 'viewer-bar' });
  private urls: string[] = [];
  private token = 0;

  constructor(private readonly actions: LibraryActions) {
    const close = button({
      label: 'Cerrar',
      icon: 'close',
      variant: 'ghost',
      size: 'sm',
      onClick: () => this.close(),
    });
    this.element = h(
      'div',
      {
        class: 'image-viewer',
        hidden: true,
        attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Imagen' },
      },
      h('div', { class: 'viewer-top' }, this.caption, this.bar, close),
      this.stage,
    );
    this.element.addEventListener('click', (event) => {
      if (event.target === this.element || event.target === this.stage) this.close();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !this.element.hidden) {
        // Solo se cierra lo de encima: la biblioteca o el diálogo de debajo siguen abiertos
        event.stopImmediatePropagation();
        this.close();
      }
    });
    document.body.append(this.element);
  }

  get visible(): boolean {
    return !this.element.hidden;
  }

  close(): void {
    this.token += 1;
    this.element.hidden = true;
    this.stage.replaceChildren();
    for (const url of this.urls) URL.revokeObjectURL(url);
    this.urls = [];
  }

  private async url(image: LibraryImage): Promise<string | null> {
    const blob = await this.actions.ctx.captures.library.blob(image.id);
    if (!blob) return null;
    const url = URL.createObjectURL(blob);
    this.urls.push(url);
    return url;
  }

  private missing(image: LibraryImage): HTMLElement {
    return h(
      'div',
      { class: 'viewer-missing' },
      icon('alert', 20),
      h('p', {
        textContent: `El archivo «${image.filename}» ya no está en este navegador (se vació su almacenamiento). Solo queda su ficha: quítala de la biblioteca.`,
      }),
      button({
        label: 'Quitar de la biblioteca',
        variant: 'secondary',
        size: 'sm',
        onClick: () => {
          this.actions.remove(image);
          this.close();
        },
      }),
    );
  }

  /** Muestra `image`; con `original`, la comparación deslizante entre ambas. */
  async show(image: LibraryImage, original?: LibraryImage): Promise<void> {
    this.close();
    const token = this.token;
    this.element.hidden = false;
    this.caption.replaceChildren(
      h('strong', {
        textContent: original
          ? `Comparar · ${image.viewName}`
          : `${kindLabel(image)} · ${image.viewName}`,
      }),
      h('span', {
        class: 'mono',
        textContent: original
          ? `original ${original.width}×${original.height} · resultado ${image.width}×${image.height}`
          : `${image.width}×${image.height} · ${formatDate(image.createdAt)}`,
      }),
    );
    this.bar.replaceChildren(
      ...(original
        ? [
            button({
              label: 'Lámina 3D + Render',
              icon: 'frame',
              variant: 'ghost',
              size: 'sm',
              onClick: () =>
                void this.actions.exportSheet(
                  [original, image],
                  `Comparativa Modelo 3D vs. Render · ${image.viewName}`,
                ),
            }),
            button({
              label: 'Descargar original',
              icon: 'download',
              variant: 'ghost',
              size: 'sm',
              onClick: () => this.actions.download(original),
            }),
          ]
        : image.kind === 'ai'
          ? [
              button({
                label: 'Comparar con el original',
                icon: 'copy',
                variant: 'ghost',
                size: 'sm',
                onClick: () => this.actions.compare(image),
              }),
            ]
          : []),
      ...(image.kind === 'ai' && !image.simulated && this.actions.ctx.editRegion
        ? [
            button({
              label: 'Editar zona',
              icon: 'layers',
              variant: 'ghost',
              size: 'sm',
              title:
                'Modifica solo una capa, los edificios o el cielo usando máscara 3D automática',
              onClick: () => this.actions.editRegion(image),
            }),
          ]
        : []),
      ...(image.kind === 'ai' && !image.simulated && this.actions.ctx.useAsStyle
        ? [
            button({
              label: 'Usar como estilo',
              icon: 'palette',
              variant: 'ghost',
              size: 'sm',
              onClick: () => this.actions.useAsStyle(image),
            }),
          ]
        : []),
      ...(this.actions.ctx.video
        ? [
            button({
              label: 'Animar (IA)',
              icon: 'play',
              variant: 'ghost',
              size: 'sm',
              onClick: () => this.actions.video(image),
            }),
          ]
        : []),
      button({
        label: original ? 'Descargar resultado' : 'Descargar',
        icon: 'download',
        variant: 'secondary',
        size: 'sm',
        onClick: () => this.actions.download(image),
      }),
    );
    this.stage.replaceChildren(h('p', { class: 'viewer-loading', textContent: 'Abriendo…' }));
    const [url, originalUrl] = await Promise.all([
      this.url(image),
      original ? this.url(original) : Promise.resolve(null),
    ]);
    if (token !== this.token) return;
    if (!url) {
      this.stage.replaceChildren(this.missing(image));
      return;
    }
    if (!original) {
      this.stage.replaceChildren(
        h('img', {
          class: 'viewer-image',
          src: url,
          alt: `${kindLabel(image)} de ${image.viewName}`,
        }),
      );
      return;
    }
    if (!originalUrl) {
      this.stage.replaceChildren(this.missing(original));
      return;
    }
    this.stage.replaceChildren(this.comparison(url, originalUrl, image, original));
  }

  private comparison(
    resultUrl: string,
    originalUrl: string,
    image: LibraryImage,
    original: LibraryImage,
  ): HTMLElement {
    type Mode = 'split' | 'overlay' | 'edges';
    let mode: Mode = 'split';
    let edgeUrl: string | null = null;
    let edgeLoading = false;

    const range = h('input', {
      type: 'range',
      class: 'compare-range',
      min: '0',
      max: '100',
      value: '50',
      attrs: { 'aria-label': 'Posición de la cortinilla entre original y resultado' },
    });
    const opacitySlider = h('input', {
      type: 'range',
      class: 'compare-opacity',
      min: '0',
      max: '100',
      value: '50',
      attrs: { 'aria-label': 'Opacidad de la superposición' },
    });
    const topImg = h('img', { src: originalUrl, alt: 'Original' });
    const top = h('div', { class: 'compare-top' }, topImg);
    const leftTag = h('span', { class: 'compare-tag is-left', textContent: 'Captura original' });
    const rightTag = h('span', { class: 'compare-tag is-right', textContent: kindLabel(image) });
    const frame = h(
      'div',
      { class: 'compare', attrs: { style: `aspect-ratio:${image.width}/${image.height}` } },
      h('img', { class: 'compare-base', src: resultUrl, alt: 'Resultado de IA' }),
      top,
      leftTag,
      rightTag,
      range,
    );

    const origAspect = original.width / Math.max(1, original.height);
    const resAspect = image.width / Math.max(1, image.height);
    const aspectDrift = Math.abs(origAspect - resAspect) / origAspect > 0.02;

    const syncSplit = (): void => frame.style.setProperty('--split', `${range.value}%`);
    const syncOpacity = (): void => {
      frame.style.setProperty('--overlay-alpha', String(Number(opacitySlider.value) / 100));
    };
    range.addEventListener('input', syncSplit);
    opacitySlider.addEventListener('input', syncOpacity);
    syncSplit();
    syncOpacity();

    const opacityWrap = h(
      'label',
      { class: 'compare-slider-wrap', hidden: true },
      h('span', { textContent: 'Opacidad' }),
      opacitySlider,
    );
    const modeButtons = new Map<Mode, HTMLButtonElement>();
    const setMode = (next: Mode): void => {
      mode = next;
      frame.classList.toggle('is-overlay', mode === 'overlay');
      frame.classList.toggle('is-edges', mode === 'edges');
      range.hidden = mode !== 'split';
      opacityWrap.hidden = mode === 'split';
      leftTag.textContent =
        mode === 'edges'
          ? 'Aristas 3D sobre render'
          : mode === 'overlay'
            ? 'Superposición 3D / IA'
            : 'Captura original';
      rightTag.hidden = mode !== 'split';
      for (const [m, btn] of modeButtons) {
        btn.setAttribute('aria-pressed', String(m === mode));
        btn.classList.toggle('is-active', m === mode);
      }
      if (mode === 'edges') {
        opacitySlider.value = '80';
        syncOpacity();
        if (edgeUrl) {
          topImg.src = edgeUrl;
        } else if (!edgeLoading) {
          edgeLoading = true;
          this.actions.ctx.captures.library
            .blob(original.id)
            .then((blob) => (blob ? edgeOverlayDataUrl(blob) : ''))
            .then((url) => {
              edgeLoading = false;
              if (url) {
                edgeUrl = url;
                if (mode === 'edges') topImg.src = url;
              }
            })
            .catch(() => {
              edgeLoading = false;
            });
        }
      } else {
        topImg.src = originalUrl;
        if (mode === 'overlay') {
          opacitySlider.value = '50';
          syncOpacity();
        }
      }
    };

    const controls = h('div', { class: 'compare-controls' });
    for (const [m, label] of [
      ['split', 'Cortinilla'],
      ['overlay', 'Transparencia'],
      ['edges', 'Aristas 3D'],
    ] as const) {
      const btn = button({
        label,
        variant: 'ghost',
        size: 'sm',
        onClick: () => setMode(m),
      });
      modeButtons.set(m, btn);
      controls.append(btn);
    }
    controls.append(opacityWrap);
    if (aspectDrift) {
      controls.append(
        h('span', {
          class: 'lib-badge is-warn',
          textContent: 'Proporción distinta al original',
          title: `Original ${original.width}×${original.height} vs resultado ${image.width}×${image.height}`,
        }),
      );
    }
    setMode('split');
    return h('div', { class: 'compare-wrap' }, controls, frame);
  }
}

/** Biblioteca del proyecto (menú principal): todas las imágenes agrupadas por vista de origen. */
export class LibraryDialog {
  readonly element: HTMLElement;
  private readonly body = h('div', { class: 'library-body' });
  private readonly title = h('h2', { class: 'library-title' });
  private readonly summary = h('span', { class: 'library-summary' });
  private focusView: string | null = null;
  private videoUrls: string[] = [];

  constructor(private readonly actions: LibraryActions) {
    const { ctx } = actions;
    const empty = confirmButton('Vaciar la biblioteca de este proyecto', () => {
      ctx.captures.library
        .removeAll()
        .then((n) =>
          ctx.app.notify(`Biblioteca vaciada: ${n} imágenes y sus vídeos eliminados.`, 'info'),
        )
        .catch((error: unknown) => ctx.app.notify(message(error), 'error'));
    });
    this.element = h(
      'div',
      {
        class: 'library-overlay',
        hidden: true,
        attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Biblioteca de imágenes' },
      },
      h(
        'div',
        { class: 'library-card' },
        h(
          'header',
          { class: 'library-header' },
          h('div', { class: 'library-heading' }, this.title, this.summary),
          ...(ctx.video
            ? [
                button({
                  label: 'Vídeo',
                  icon: 'play',
                  variant: 'secondary',
                  size: 'sm',
                  title: 'Crear vídeo con Google Gemini Omni o recorrido 3D → Render gratuito',
                  onClick: () => actions.video(),
                }),
              ]
            : []),
          importPhotosButton(ctx),
          button({
            label: 'Lámina A3',
            icon: 'frame',
            variant: 'secondary',
            size: 'sm',
            title: 'Exporta hasta 4 renders recientes en una lámina A3 de presentación',
            onClick: () => {
              const all = ctx.captures.library.images;
              const ai = all.filter((img) => img.kind === 'ai' && !img.simulated);
              const chosen = (ai.length > 0 ? ai : all).slice(0, 4);
              void actions.exportSheet(
                chosen,
                ai.length > 0
                  ? 'Lámina de presentación · Renders del proyecto'
                  : 'Lámina de presentación · Vistas del modelo 3D',
              );
            },
          }),
          button({
            label: 'Generar con IA',
            icon: 'palette',
            variant: 'primary',
            size: 'sm',
            onClick: () => ctx.generate(),
          }),
          empty,
          button({
            label: 'Cerrar',
            icon: 'close',
            variant: 'ghost',
            size: 'sm',
            onClick: () => this.close(),
          }),
        ),
        this.body,
      ),
    );
    this.element.addEventListener('click', (event) => {
      if (event.target === this.element) this.close();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && this.visible && !actions.viewer.visible) {
        event.stopImmediatePropagation();
        this.close();
      }
    });
    document.body.append(this.element);
    const refresh = (): void => {
      if (this.visible) this.render();
    };
    ctx.captures.library.on(refresh);
    ctx.captures.library.videos.on(refresh);
    ctx.views.on(refresh);
  }

  get visible(): boolean {
    return !this.element.hidden;
  }

  open(viewId?: string): void {
    this.focusView = viewId ?? null;
    this.element.hidden = false;
    this.render();
    if (viewId) {
      this.body.querySelector(`[data-view="${CSS.escape(viewId)}"]`)?.scrollIntoView();
    }
  }

  close(): void {
    this.element.hidden = true;
    for (const video of this.body.querySelectorAll('video')) video.pause();
    for (const url of this.videoUrls) URL.revokeObjectURL(url);
    this.videoUrls = [];
  }

  private render(): void {
    const { ctx } = this.actions;
    const library = ctx.captures.library;
    const project = library.project ?? '';
    this.title.textContent = `Biblioteca de vistas e imágenes${project ? ` · ${project}` : ''}`;
    const captures = library.images.filter((image) => image.kind === 'capture').length;
    const photos = library.images.filter((image) => image.kind === 'photo').length;
    const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
    this.summary.textContent = [
      plural(ctx.views.views.length, 'vista', 'vistas'),
      plural(captures, 'captura', 'capturas'),
      plural(library.images.length - captures - photos, 'generada', 'generadas'),
      ...(photos > 0 ? [plural(photos, 'foto real', 'fotos reales')] : []),
    ].join(' · ');
    const groups = library.groups(ctx.views.views);
    for (const url of this.videoUrls) URL.revokeObjectURL(url);
    this.videoUrls = [];
    this.body.replaceChildren();
    const videos = h('section', { class: 'library-group' }, h('h3', { textContent: 'Vídeos' }));
    if (library.videos.volatile)
      videos.append(
        h('p', { textContent: 'No se pudieron guardar vídeos. Descárgalos antes de cerrar.' }),
      );
    for (const video of library.videos.videos) {
      const url = URL.createObjectURL(video.blob);
      this.videoUrls.push(url);
      videos.append(
        h(
          'article',
          {},
          h('p', {
            textContent: `${video.filename} · ${video.description}${video.simulated ? ' · Prueba sin IA' : ''}`,
          }),
          h('video', { src: url, attrs: { controls: 'true', preload: 'metadata', width: '320' } }),
          button({
            label: 'Descargar',
            variant: 'secondary',
            size: 'sm',
            onClick: () => download(video.blob, video.filename),
          }),
          confirmButton('Borrar vídeo', () => {
            void library.videos
              .remove(video.id)
              .catch((error: unknown) => ctx.app.notify(message(error), 'error'));
          }),
        ),
      );
    }
    if (library.videos.videos.length === 0)
      videos.append(h('p', { class: 'library-note', textContent: 'Aún no hay vídeos guardados.' }));
    this.body.append(videos);
    if (library.volatile) {
      this.body.append(
        h('p', {
          class: 'library-note is-warning',
          textContent:
            'El navegador no deja guardar archivos: estas imágenes se perderán al cerrar la página. Descárgalas.',
        }),
      );
    }
    if (groups.length === 0) {
      this.body.append(
        h(
          'div',
          { class: 'generate-suggestion' },
          h('strong', { textContent: 'Aún no hay vistas ni renders en este proyecto' }),
          h('p', {
            class: 'library-note',
            textContent:
              'Guarda la cámara actual como primera vista y lanza directamente un render IA fiel al proyecto, o pulsa N en el visor para encuadrar varias vistas.',
          }),
          h(
            'div',
            { class: 'mat-row-actions' },
            button({
              label: 'Guardar vista actual y generar Render IA',
              icon: 'palette',
              variant: 'primary',
              size: 'sm',
              onClick: () => {
                try {
                  const created = ctx.views.create();
                  this.close();
                  ctx.generate(created.id);
                } catch (error) {
                  ctx.app.notify(message(error), 'error');
                }
              },
            }),
          ),
        ),
      );
      return;
    }
    for (const group of groups) {
      const view = ctx.views.views.find((v) => v.id === group.viewId);
      const header = h(
        'div',
        { class: 'library-group-header' },
        h('strong', {
          textContent: group.orphan ? `${group.viewName} (vista eliminada)` : group.viewName,
        }),
        h('span', {
          class: 'mono muted',
          textContent: `${group.images.length} ${group.images.length === 1 ? 'imagen' : 'imágenes'}`,
        }),
      );
      if (view) {
        const actions = h('div', { class: 'library-group-actions' });
        actions.append(
          button({
            label: 'Recuperar vista',
            icon: 'camera',
            title: 'Llevar el visor a esta vista',
            variant: 'ghost',
            size: 'sm',
            onClick: () => {
              ctx.views.restore(view.id);
              this.close();
            },
          }),
          ...(['HD', '4K'] as const).map((preset) => {
            const size = ctx.captures.size(view, preset);
            return button({
              label: `Capturar ${preset} · ${size.width}×${size.height}`,
              icon: 'image',
              title: `Renderizar la vista a ${size.width}×${size.height}, guardarla y descargarla`,
              variant: 'secondary',
              size: 'sm',
              onClick: () => void this.actions.capture(view, preset),
            });
          }),
          button({
            label: 'Generar con IA',
            icon: 'palette',
            variant: 'secondary',
            size: 'sm',
            onClick: () => ctx.generate(view.id),
          }),
        );
        header.append(actions);
      }
      const list = h('div', { class: 'library-items' });
      for (const image of group.images) list.append(imageItem(image, this.actions, false));
      if (group.images.length === 0) {
        list.append(
          h('p', {
            class: 'library-note',
            textContent: 'Sin imágenes todavía: captura esta vista en HD o 4K.',
          }),
        );
      }
      this.body.append(
        h(
          'section',
          {
            class: `library-group${group.viewId === this.focusView ? ' is-focus' : ''}`,
            data: { view: group.viewId },
          },
          header,
          list,
        ),
      );
    }
  }
}
