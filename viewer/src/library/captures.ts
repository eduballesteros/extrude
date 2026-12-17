/**
 * Capturas de vistas guardadas y operaciones sobre la biblioteca que necesitan el visor:
 * capturar en HD o 4K, descargar, ampliar y guardar resultados de IA con su procedencia.
 */
import type { App } from '../app';
import { download } from '../export/download';
import type { MaskTarget } from '../scene/maskPass';
import type { ViewManager } from '../views/viewManager';
import type { SceneView } from '../views/viewState';
import { computeFidelityScore, type FidelityMetrics, inspectImage, resizeImage } from './bitmap';
import type { GenerationJob } from './generation';
import {
  type CapturePreset,
  captureSize,
  imageFilename,
  type ImageLibrary,
  type LibraryImage,
  MAX_PHOTO_BYTES,
  type NewImage,
  PHOTO_TYPES,
  PHOTO_VIEW_ID,
  PHOTO_VIEW_NAME,
  PRESET_BOX,
} from './images';

export class MissingFileError extends Error {
  constructor() {
    super('El archivo de esta imagen ya no está en el navegador. Quítala de la biblioteca.');
  }
}

/** Huella determinista del estado visual de una vista para detectar capturas obsoletas. */
export function viewSignature(view: SceneView): string {
  return JSON.stringify({
    camera: view.camera,
    render: view.render,
    sun: view.sun,
    ambient: view.ambient,
    shadows: view.shadows,
    lights: view.lights,
    layers: view.layers,
    ground: view.ground,
    tonemapping: view.tonemapping,
  });
}

/** Comprueba si una captura sigue reflejando la revisión actual del modelo y la vista. */
export function isCaptureFresh(
  capture: Pick<LibraryImage, 'modelRevision' | 'viewSignature'>,
  currentRevision: string | null,
  view: SceneView,
): boolean {
  if ((capture.modelRevision ?? null) !== currentRevision) return false;
  if (capture.viewSignature !== undefined && capture.viewSignature !== viewSignature(view)) {
    return false;
  }
  return true;
}

export class Captures {
  constructor(
    private readonly app: App,
    private readonly views: ViewManager,
    readonly library: ImageLibrary,
  ) {
    // La biblioteca es del proyecto (nombre del modelo), igual que las vistas
    app.on('model', () => void library.open(app.model?.name ?? null));
  }

  get project(): string | null {
    return this.app.model?.name ?? null;
  }

  get modelRevision(): string | null {
    return (
      this.app.model?.extras?.material_revision ?? this.app.model?.extras?.geometry_revision ?? null
    );
  }

  /** Indica si la captura sigue vigente para el modelo y el estado actual de la vista. */
  isFresh(capture: LibraryImage, view: SceneView): boolean {
    return isCaptureFresh(capture, this.modelRevision, view);
  }

  /** Dimensiones finales de la captura de esa vista (conserva su proporción). */
  size(view: SceneView, preset: CapturePreset): { width: number; height: number } {
    return captureSize(view.render.width, view.render.height, preset);
  }

  /** Captura temporal de una vista a una hora solar concreta (para Estudio Solar en 1 clic). */
  async captureAtHour(
    viewId: string,
    hour: number,
  ): Promise<{ blob: Blob; width: number; height: number }> {
    const view = this.views.views.find((v) => v.id === viewId);
    if (!view) throw new Error('Esa vista ya no existe.');
    const { width, height } = this.size(view, 'HD');
    const blob = await this.views.captureViewAtHour(viewId, width, height, hour);
    return { blob, width, height };
  }

  /** Renderiza la máscara binaria de edición localizada (lado mayor ≤ 1024 px). */
  async captureMask(
    viewId: string,
    target: MaskTarget,
  ): Promise<{ blob: Blob; width: number; height: number }> {
    const view = this.views.views.find((v) => v.id === viewId);
    if (!view) throw new Error('Esa vista ya no existe.');
    const hd = this.size(view, 'HD');
    const scale = Math.min(1, 1024 / Math.max(hd.width, hd.height));
    const width = Math.max(1, Math.round(hd.width * scale));
    const height = Math.max(1, Math.round(hd.height * scale));
    const blob = await this.views.captureMaskView(viewId, width, height, target);
    return { blob, width, height };
  }

  /** Renderiza el mapa semántico de capas (colores planos, lado mayor ≤ 1024 px). */
  async captureSemantic(viewId: string): Promise<{ blob: Blob; width: number; height: number }> {
    const view = this.views.views.find((v) => v.id === viewId);
    if (!view) throw new Error('Esa vista ya no existe.');
    const hd = this.size(view, 'HD');
    const scale = Math.min(1, 1024 / Math.max(hd.width, hd.height));
    const width = Math.max(1, Math.round(hd.width * scale));
    const height = Math.max(1, Math.round(hd.height * scale));
    const blob = await this.views.captureSemanticView(viewId, width, height);
    return { blob, width, height };
  }

  /** Renderiza la vista a HD o 4K y la guarda en la biblioteca como registro nuevo. */
  async capture(viewId: string, preset: CapturePreset): Promise<LibraryImage> {
    const project = this.project;
    const view = this.views.views.find((v) => v.id === viewId);
    if (!project || !view) throw new Error('Esa vista ya no existe.');
    const { width, height } = this.size(view, preset);
    const blob = await this.views.captureView(viewId, width, height);
    const facts = await inspectImage(blob);
    const date = new Date();
    return this.library.add(
      {
        project,
        viewId,
        viewName: view.name,
        kind: 'capture',
        width: facts.width,
        height: facts.height,
        mime: 'image/png',
        thumbnail: facts.thumbnail,
        preset,
        modelRevision: this.modelRevision,
        viewSignature: viewSignature(view),
        filename: imageFilename({
          project,
          view: view.name,
          kind: 'capture',
          width: facts.width,
          height: facts.height,
          mime: 'image/png',
          date,
        }),
      },
      blob,
      date,
    );
  }

  /**
   * Importa fotos reales (dron, solar, entorno) a la biblioteca, tal cual: sirven de fotogramas
   * para animarlas o para un vuelo de dron. Devuelve las añadidas y los problemas, por archivo.
   */
  async importPhotos(
    files: readonly File[],
  ): Promise<{ added: LibraryImage[]; problems: string[] }> {
    const project = this.project;
    if (!project) throw new Error('Abre un proyecto antes de importar fotos.');
    const added: LibraryImage[] = [];
    const problems: string[] = [];
    for (const file of files) {
      if (!(PHOTO_TYPES as readonly string[]).includes(file.type)) {
        problems.push(`${file.name}: solo se admiten JPG, PNG o WebP.`);
        continue;
      }
      if (file.size > MAX_PHOTO_BYTES) {
        problems.push(`${file.name}: supera ${MAX_PHOTO_BYTES / 1024 / 1024} MB.`);
        continue;
      }
      try {
        const facts = await inspectImage(file);
        const date = new Date();
        const name = file.name.replace(/\.[^.]+$/, '') || 'foto';
        added.push(
          await this.library.add(
            {
              project,
              viewId: PHOTO_VIEW_ID,
              viewName: PHOTO_VIEW_NAME,
              kind: 'photo',
              width: facts.width,
              height: facts.height,
              mime: file.type,
              thumbnail: facts.thumbnail,
              originalName: file.name,
              filename: imageFilename({
                project,
                view: name,
                kind: 'photo',
                width: facts.width,
                height: facts.height,
                mime: file.type,
                date,
              }),
            },
            file,
            date,
          ),
        );
      } catch (error) {
        problems.push(`${file.name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return { added, problems };
  }

  /** Guarda en la biblioteca la imagen que devolvió el proveedor, tal cual llegó. */
  async storeGenerated(options: {
    view: SceneView;
    blob: Blob;
    job: GenerationJob;
    prompt: string;
    providerName: string;
    sources: LibraryImage[];
  }): Promise<LibraryImage> {
    const { view, blob, job, prompt, providerName, sources } = options;
    const project = this.project;
    if (!project) throw new Error('No hay ningún proyecto abierto.');
    const facts = await inspectImage(blob); // dimensiones reales del archivo recibido
    const mime = job.result?.mime ?? (blob.type || 'image/png');
    const date = new Date();
    const simulated = job.result?.simulated ?? false;
    let fidelity: FidelityMetrics | undefined;
    if (!simulated && sources[0]) {
      try {
        const origBlob = await this.library.blob(sources[0].id);
        if (origBlob) {
          fidelity = (await computeFidelityScore(origBlob, blob)) ?? undefined;
        }
      } catch {
        // El cálculo de fidelidad es informativo; nunca debe impedir guardar el render.
      }
    }
    return this.library.add(
      {
        project,
        viewId: view.id,
        viewName: view.name,
        kind: 'ai',
        width: facts.width,
        height: facts.height,
        mime,
        thumbnail: facts.thumbnail,
        prompt,
        provider: job.provider,
        providerName,
        model: job.result?.model ?? job.model,
        requested: {
          label: job.requested.label,
          width: job.requested.width,
          height: job.requested.height,
        },
        sourceImageIds: sources.map((source) => source.id),
        simulated,
        matchesRequest: job.result?.matchesRequest ?? true,
        ...(fidelity ? { fidelity } : {}),
        filename: imageFilename({
          project,
          view: view.name,
          kind: 'ai',
          width: facts.width,
          height: facts.height,
          mime,
          date,
          simulated,
        }),
      },
      blob,
      date,
    );
  }

  async blob(image: LibraryImage): Promise<Blob> {
    const blob = await this.library.blob(image.id);
    if (!blob) throw new MissingFileError();
    return blob;
  }

  async download(image: LibraryImage): Promise<void> {
    download(await this.blob(image), image.filename);
  }

  /** Tamaño al que se ampliaría una imagen para llegar a 4K con su proporción; null si ya llega. */
  upscaleSize(image: LibraryImage): { width: number; height: number } | null {
    const size = captureSize(image.width, image.height, '4K');
    const box = PRESET_BOX['4K'];
    if (image.width >= size.width || image.width >= box.width) return null;
    return size;
  }

  /**
   * Amplía por interpolación un resultado de IA hasta 4K y lo guarda APARTE, marcado como
   * ampliado: el original recibido se conserva y nunca se presenta la ampliación como nativa.
   */
  async upscale(image: LibraryImage): Promise<LibraryImage> {
    const size = this.upscaleSize(image);
    if (!size) throw new Error('La imagen ya tiene resolución 4K.');
    const blob = await resizeImage(await this.blob(image), size.width, size.height);
    const facts = await inspectImage(blob);
    const date = new Date();
    const rest: Partial<LibraryImage> & NewImage = { ...image };
    delete rest.id;
    delete rest.createdAt;
    delete rest.bytes;
    return this.library.add(
      {
        ...rest,
        width: facts.width,
        height: facts.height,
        mime: 'image/png',
        thumbnail: facts.thumbnail,
        upscaledFrom: image.upscaledFrom ?? image.id,
        filename: imageFilename({
          project: image.project,
          view: image.viewName,
          kind: 'ai',
          width: facts.width,
          height: facts.height,
          mime: 'image/png',
          date,
          upscaled: true,
          simulated: image.simulated ?? false,
        }),
      },
      blob,
      date,
    );
  }
}
