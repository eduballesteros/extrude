/**
 * Generar una imagen arquitectónica a partir de vistas guardadas.
 *
 * El prompt libre del usuario es la instrucción principal. Antes de enviar nada se muestra qué
 * capturas se envían, a qué proveedor y con qué texto exacto; la generación se lanza con un
 * botón explícito. El resultado se guarda en la biblioteca junto a su captura original, con el
 * prompt, el proveedor y las dimensiones reales del archivo recibido.
 */
import { blobToBase64, inspectImage, referenceImage } from '../library/bitmap';
import {
  GenerationCancelled,
  GenerationError,
  type GenerationJob,
  type ImageGenClient,
  type ImageProviderInfo,
  type ImageProviders,
  type PromptAssistant,
  promptAssistants,
  type ReferenceRole,
  type SizePlan,
  type Target,
  TARGET_LABEL,
} from '../library/generation';
import type { LibraryImage } from '../library/images';
import { maskPromptInstruction, type MaskTarget, maskTargetsForView } from '../scene/maskPass';
import { semanticColorLegend } from '../scene/semanticPass';
import type { SceneView } from '../views/viewState';
import { button, h, icon } from './dom';
import type { LibraryActions } from './imageLibrary';
import { layerLegend, sceneContextSummary } from './layerLegend';
import { applySuggestion, promptHas, SUGGESTION_CATEGORIES } from './promptSuggestions';
import {
  applyVariantPrompt,
  MATERIAL_STUDY_VARIANTS,
  SOLAR_STUDY_VARIANTS,
  type StudyMode,
} from './studyVariants';

/** Frase opcional de fidelidad: se muestra entera y el usuario decide si se añade. */
export const FIDELITY_SENTENCE =
  'Conserva exactamente el encuadre, el punto de vista, la volumetría, la distribución y las relaciones espaciales de la imagen de referencia; no añadas, quites ni muevas edificios.';

type Phase = 'edit' | 'review' | 'running' | 'done';

interface PreparedSource {
  view: SceneView;
  capture: LibraryImage;
  /** Lo que se envía: la captura, reducida si pasa de 2048 px de lado. */
  sent: { data: string; width: number; height: number };
  /** Pase auxiliar de mapa semántico (colores planos por tipo de capa). */
  semantic?: { data: string; width: number; height: number };
  /** Etiqueta y sufijo de prompt en modos de estudio (solar / materiales). */
  variantLabel?: string;
  variantSuffix?: string;
}

function message(error: unknown): string {
  if (error instanceof GenerationError) return `${error.message} ${error.fix}`.trim();
  return error instanceof Error ? error.message : String(error);
}

/**
 * Prompt que se envía: cuando se activa la fidelidad o la leyenda/datos 3D, las restricciones
 * invariantes del proyecto abren el prompt para que el generador ancle primero la geometría, y
 * a continuación va la descripción artística del usuario. Sin texto del usuario no se añade nada.
 */
export function finalPrompt(
  text: string,
  keepGeometry: boolean,
  legend: string | null = null,
  sceneContext: string | null = null,
): string {
  const prompt = text.trim();
  if (!prompt) return prompt;
  return [keepGeometry ? FIDELITY_SENTENCE : null, sceneContext, legend, prompt]
    .filter((part): part is string => Boolean(part))
    .join('\n\n');
}

/**
 * Vistas de origen al abrir el diálogo. Abierto desde una vista concreta (`viewId`), esa pasa a
 * ser la ÚNICA de origen: antes se sumaba a las elegidas la vez anterior y se enviaban todas sin
 * que el usuario lo viera. Sin `viewId` (menú de la biblioteca) se conserva la selección
 * anterior. Con una generación en revisión o en curso no se cambia: se envía lo que se revisó.
 */
export function openingSelection(
  previous: readonly string[],
  known: readonly string[],
  viewId: string | undefined,
  phase: 'edit' | 'review' | 'running' | 'done',
): string[] {
  const valid = new Set(known);
  let selected = previous.filter((id) => valid.has(id));
  if (viewId && valid.has(viewId) && (phase === 'edit' || phase === 'done')) selected = [viewId];
  if (selected.length === 0 && known[0]) selected = [known[0]];
  return selected;
}

/**
 * Solicitudes que se lanzan con las vistas elegidas. «Una imagen por vista» manda cada captura
 * por separado con el mismo prompt (una imagen para cada vista); si no, todas van juntas como
 * referencias de una sola imagen, encuadrada según la primera.
 */
export function generationBatches<T>(sources: readonly T[], perView: boolean): T[][] {
  if (sources.length === 0) return [];
  return perView ? sources.map((source) => [source]) : [[...sources]];
}

export class GenerateDialog {
  readonly element: HTMLElement;
  private readonly body = h('div', { class: 'generate-body' });
  private readonly footer = h('div', { class: 'generate-footer' });
  private info: ImageProviders | null = null;
  private infoError: string | null = null;
  private phase: Phase = 'edit';
  private selected: string[] = [];
  private prompt = '';
  private keepGeometry = true;
  /** Añadir la leyenda de capas (qué es cada cosa en la captura, según el tipo de capa). */
  private includeLegend = true;
  /** Con varias vistas: una imagen por vista (mismo prompt) en vez de una sola con todas. */
  private perView = true;
  /** Modo de generación: normal, estudio solar (4 horas) o 3 propuestas materiales. */
  private studyMode: StudyMode = 'normal';
  /** En tanda de varias vistas: usar el primer render como ancla de estilo y materiales. */
  private consistentBatch = true;
  /** Imagen de referencia de estilo/materiales (render IA de la biblioteca o foto externa). */
  private styleAnchor: {
    label: string;
    thumbnail: string;
    data: string;
    source: 'library' | 'external';
  } | null = null;
  /** Modo de edición selectiva sobre un render IA ya aprobado usando máscara 3D. */
  private localizedEdit: {
    baseRender: LibraryImage;
    baseData: string;
    target: MaskTarget;
    mask?: { data: string; width: number; height: number };
  } | null = null;
  private provider = '';
  private model = '';
  private target: Target = 'hd';
  private plans: SizePlan[] = [];
  private planError: string | null = null;
  private planToken = 0;
  private suggestion: string | null = null;
  /** Quién propuso la sugerencia visible (o la está preparando). */
  private suggestionBy: PromptAssistant | null = null;
  /** Categoría de frases opcionales visible (se recuerda mientras el visor esté abierto). */
  private category = SUGGESTION_CATEGORIES[0]!.id;
  private suggesting = false;
  private error: string | null = null;
  private sources: PreparedSource[] = [];
  /** Identifica la solicitud: se conserva en un reintento que el servidor pudo haber recibido. */
  private requestId = crypto.randomUUID();
  private abort: AbortController | null = null;
  private job: GenerationJob | null = null;
  private startedAt = 0;
  private ticker: ReturnType<typeof setInterval> | null = null;
  /** Imágenes ya generadas en esta tanda; un reintento continúa con las que faltan. */
  private results: LibraryImage[] = [];
  /** Solicitud en curso dentro de la tanda (0-based) y cuántas hay. */
  private current = 0;
  private total = 1;

  constructor(
    private readonly actions: LibraryActions,
    private readonly client: ImageGenClient,
  ) {
    this.element = h(
      'div',
      {
        class: 'library-overlay generate-overlay',
        hidden: true,
        attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Generar imagen con IA' },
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
            h('h2', { class: 'library-title', textContent: 'Generar imagen con IA' }),
            h('span', {
              class: 'library-summary',
              textContent: 'A partir de vistas guardadas y de tu prompt',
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

  private get views(): SceneView[] {
    return this.actions.ctx.views.views;
  }

  open(viewId?: string): void {
    if (this.phase === 'done') this.reset();
    const known = this.views.map((view) => view.id);
    this.selected = openingSelection(this.selected, known, viewId, this.phase);
    this.element.hidden = false;
    this.render();
    void this.loadProviders();
  }

  /** Abre el diálogo fijando un render IA ya aprobado como ancla de estilo y materiales. */
  async openWithStyle(image: LibraryImage, viewId?: string): Promise<void> {
    try {
      const blob = await this.actions.ctx.captures.blob(image);
      const ref = await referenceImage(blob, image.width, image.height);
      this.styleAnchor = {
        label: `Render «${image.viewName}»`,
        thumbnail: image.thumbnail,
        data: await blobToBase64(ref.blob),
        source: 'library',
      };
      this.touched();
      this.open(viewId);
    } catch (error) {
      this.actions.ctx.app.notify(message(error), 'error');
    }
  }

  /** Abre el diálogo en modo edición selectiva (máscara 3D) sobre un render IA aprobado. */
  async openLocalizedEdit(image: LibraryImage): Promise<void> {
    const view = this.views.find((v) => v.id === image.viewId);
    if (!view) {
      this.actions.ctx.app.notify(
        'La vista original de este render ya no existe: no se puede generar su máscara 3D.',
        'error',
      );
      return;
    }
    try {
      const blob = await this.actions.ctx.captures.blob(image);
      const ref = await referenceImage(blob, image.width, image.height);
      const targets = this.maskTargets(view.id);
      const defaultTarget =
        targets.find((t) => t.type === 'kind' && t.kind === 'building') ?? targets[0]!;
      this.localizedEdit = {
        baseRender: image,
        baseData: await blobToBase64(ref.blob),
        target: defaultTarget,
      };
      this.styleAnchor = null;
      this.studyMode = 'normal';
      this.prompt = '';
      this.touched();
      this.open(view.id);
    } catch (error) {
      this.actions.ctx.app.notify(message(error), 'error');
    }
  }

  private maskTargets(viewId: string): MaskTarget[] {
    const view = this.views.find((v) => v.id === viewId);
    const layers = [...this.actions.ctx.app.layers.layers.values()].map((info) => ({
      name: info.name,
      kind: info.kind,
      visible: view?.layers[info.name]?.visible ?? true,
    }));
    return maskTargetsForView(layers);
  }

  /** Carga una foto externa (moodboard de fachada/materiales) como referencia de estilo. */
  private async loadExternalStyle(file: File): Promise<void> {
    if (!/^image\/(png|jpeg|webp)$/i.test(file.type)) {
      this.error = 'La foto de referencia debe ser PNG, JPEG o WebP.';
      this.render();
      return;
    }
    const maxBytes = this.info?.limits.maxReferenceBytes ?? 12 * 1024 * 1024;
    if (file.size > maxBytes) {
      this.error = 'La foto de referencia supera 12 MB. Reduce su tamaño.';
      this.render();
      return;
    }
    try {
      const facts = await inspectImage(file);
      const ref = await referenceImage(file, facts.width, facts.height);
      this.styleAnchor = {
        label: file.name,
        thumbnail: facts.thumbnail,
        data: await blobToBase64(ref.blob),
        source: 'external',
      };
      this.touched();
      this.render();
    } catch (error) {
      this.error = message(error);
      this.render();
    }
  }

  /** Cerrar no cancela una generación en curso: sigue y se guarda al terminar. */
  close(): void {
    this.element.hidden = true;
  }

  private reset(): void {
    this.phase = 'edit';
    this.error = null;
    this.results = [];
    this.job = null;
    this.sources = [];
    this.requestId = crypto.randomUUID();
  }

  private get maxReferences(): number {
    return this.info?.limits.maxReferences ?? 4;
  }

  private get maxPrompt(): number {
    return this.info?.limits.maxPromptChars ?? 4000;
  }

  private providerInfo(): ImageProviderInfo | undefined {
    return this.info?.providers.find((provider) => provider.id === this.provider);
  }

  private async loadProviders(): Promise<void> {
    try {
      this.info = await this.client.providers();
      this.infoError = null;
      if (!this.providerInfo()?.available) {
        const first = this.info.providers.find((provider) => provider.available);
        this.provider = (first ?? this.info.providers[0])?.id ?? '';
        this.model = this.providerInfo()?.models[0] ?? '';
      }
    } catch (error) {
      this.info = null;
      this.infoError = message(error);
    }
    this.render();
    void this.loadPlans();
  }

  /** Resolución que se pediría para cada objetivo, según el proveedor, el modelo y la vista. */
  private async loadPlans(): Promise<void> {
    const view = this.views.find((v) => v.id === this.selected[0]);
    const token = ++this.planToken;
    this.plans = [];
    this.planError = null;
    if (!view || !this.providerInfo()?.available) {
      this.render();
      return;
    }
    try {
      const plans = await this.client.plan(
        this.provider,
        this.model,
        view.render.width,
        view.render.height,
      );
      if (token !== this.planToken) return;
      this.plans = plans;
    } catch (error) {
      if (token !== this.planToken) return;
      this.planError = message(error);
    }
    this.render();
  }

  private plan(): SizePlan | undefined {
    return this.plans.find((plan) => plan.target === this.target);
  }

  /** Cambiar lo que se enviaría invalida la revisión y crea una solicitud nueva. */
  private touched(): void {
    this.requestId = crypto.randomUUID();
    this.results = [];
    this.error = null;
    if (this.phase === 'review') this.phase = 'edit';
  }

  private problem(): string | null {
    if (this.infoError) return this.infoError;
    if (!this.info) return 'Consultando los proveedores de imágenes…';
    if (this.views.length === 0) return 'Guarda antes una vista (N) para usarla como origen.';
    if (this.selected.length === 0) return 'Elige al menos una vista de origen.';
    const provider = this.providerInfo();
    if (!provider) return 'No hay proveedores de imágenes en el servidor.';
    if (!provider.available) return `${provider.name}: ${provider.reason ?? 'no disponible'}`;
    if (!this.model.trim()) return 'Indica el modelo de generación.';
    if ((this.studyMode === 'normal' || this.localizedEdit) && !this.prompt.trim()) {
      return this.localizedEdit
        ? 'Describe qué cambio quieres aplicar en la zona seleccionada.'
        : 'Escribe el prompt: es la instrucción principal.';
    }
    if (this.selected.some((id) => this.composedPrompt(id).length > this.maxPrompt)) {
      return `El prompt supera ${this.maxPrompt} caracteres.`;
    }
    if (this.planError) return this.planError;
    if (!this.plan()) return 'Consultando la resolución que admite el proveedor…';
    return null;
  }

  // --- Preparar las capturas de origen ---------------------------------------------------------

  /** Captura de cada vista elegida (la más reciente vigente o una nueva en HD) y variantes. */
  private async prepareSources(): Promise<PreparedSource[]> {
    const { captures } = this.actions.ctx;
    if (this.localizedEdit) {
      const view = this.views.find((v) => v.id === this.localizedEdit!.baseRender.viewId);
      if (!view) throw new Error('La vista original de este render ya no existe.');
      const mask = await captures.captureMask(view.id, this.localizedEdit.target);
      this.localizedEdit.mask = {
        data: await blobToBase64(mask.blob),
        width: mask.width,
        height: mask.height,
      };
      const origCapture =
        captures.library.sourceOf(this.localizedEdit.baseRender) ??
        captures.library.latestCapture(view.id) ??
        this.localizedEdit.baseRender;
      return [
        {
          view,
          capture: origCapture,
          sent: {
            data: this.localizedEdit.baseData,
            width: this.localizedEdit.baseRender.width,
            height: this.localizedEdit.baseRender.height,
          },
          variantLabel: `Editar: ${this.localizedEdit.target.label}`,
        },
      ];
    }
    const prepared: PreparedSource[] = [];
    const targetIds = this.studyMode === 'normal' ? this.selected : this.selected.slice(0, 1);
    for (const id of targetIds) {
      const view = this.views.find((v) => v.id === id);
      if (!view) continue;
      let capture = captures.library.latestCapture(id);
      if (capture && !captures.isFresh(capture, view)) capture = undefined;
      let blob = capture ? await captures.library.blob(capture.id) : null;
      if (!capture || !blob) {
        capture = await captures.capture(id, 'HD'); // queda en la biblioteca como origen
        blob = await captures.blob(capture);
      }
      let semantic: { data: string; width: number; height: number } | undefined;
      if (this.keepGeometry && this.includeLegend && this.semanticLegend(id)) {
        try {
          const map = await captures.captureSemantic(id);
          semantic = {
            data: await blobToBase64(map.blob),
            width: map.width,
            height: map.height,
          };
        } catch {
          // Si el pase semántico falla (p. ej. memoria GPU), continúa solo con la captura RGB.
        }
      }

      if (this.studyMode === 'solar') {
        for (const variant of SOLAR_STUDY_VARIANTS) {
          const shot = await captures.captureAtHour(id, variant.hour ?? 12);
          const ref = await referenceImage(shot.blob, shot.width, shot.height);
          prepared.push({
            view,
            capture,
            sent: {
              data: await blobToBase64(ref.blob),
              width: ref.width,
              height: ref.height,
            },
            ...(semantic ? { semantic } : {}),
            variantLabel: variant.label,
            variantSuffix: variant.promptSuffix,
          });
        }
        continue;
      }

      const reference = await referenceImage(blob, capture.width, capture.height);
      const sent = {
        data: await blobToBase64(reference.blob),
        width: reference.width,
        height: reference.height,
      };
      if (this.studyMode === 'materials') {
        for (const variant of MATERIAL_STUDY_VARIANTS) {
          prepared.push({
            view,
            capture,
            sent,
            ...(semantic ? { semantic } : {}),
            variantLabel: variant.label,
            variantSuffix: variant.promptSuffix,
          });
        }
        continue;
      }

      prepared.push({
        view,
        capture,
        sent,
        ...(semantic ? { semantic } : {}),
      });
    }
    if (prepared.length === 0) throw new Error('Las vistas elegidas ya no existen.');
    return prepared;
  }

  private async review(): Promise<void> {
    this.error = null;
    try {
      this.sources = await this.prepareSources();
      this.phase = 'review';
    } catch (error) {
      this.error = message(error);
    }
    this.render();
  }

  /** Leyenda de las capas visibles en una vista (por defecto, la primera elegida). */
  private legend(viewId = this.selected[0]): string | null {
    const view = this.views.find((v) => v.id === viewId);
    const layers = [...this.actions.ctx.app.layers.layers.values()].map((info) => ({
      name: info.name,
      kind: info.kind,
      visible: view?.layers[info.name]?.visible ?? true,
    }));
    return layerLegend(layers);
  }

  /** Leyenda de colores planos del mapa semántico para una vista. */
  private semanticLegend(viewId = this.selected[0]): string | null {
    const view = this.views.find((v) => v.id === viewId);
    const layers = [...this.actions.ctx.app.layers.layers.values()].map((info) => ({
      kind: info.kind,
      visible: view?.layers[info.name]?.visible ?? true,
    }));
    return semanticColorLegend(layers);
  }

  /** Hechos reales del modelo 3D y de la vista (cámara, plantas/alturas, sol). */
  private sceneContext(viewId = this.selected[0]): string | null {
    const view = this.views.find((v) => v.id === viewId);
    if (!view) return null;
    const floors: number[] = [];
    const heights: number[] = [];
    for (const info of this.actions.ctx.app.layers.layers.values()) {
      if (info.kind !== 'building') continue;
      if (view.layers[info.name]?.visible === false) continue;
      for (const node of info.nodes) {
        const objects = (
          node.userData as { objects?: { floors?: number[]; height?: number[] } } | undefined
        )?.objects;
        if (Array.isArray(objects?.floors)) floors.push(...objects.floors);
        if (Array.isArray(objects?.height)) heights.push(...objects.height);
      }
    }
    const cameraHeightM = Math.max(0, view.camera.position[1] - view.camera.target[1]);
    return sceneContextSummary({
      cameraType: view.camera.type,
      cameraHeightM,
      sunMode: view.sun.mode,
      sunIsoDate: view.sun.isoDate,
      sunElevationDeg: view.sun.elevationDeg,
      buildingFloors: floors,
      buildingHeightsM: heights,
    });
  }

  private composedPrompt(viewId = this.selected[0], variantSuffix?: string): string {
    if (this.localizedEdit) {
      if (!this.prompt.trim()) return '';
      return maskPromptInstruction(this.localizedEdit.target.label, this.prompt);
    }
    const baseText = variantSuffix ? applyVariantPrompt(this.prompt, variantSuffix) : this.prompt;
    const legendParts = this.includeLegend
      ? [this.legend(viewId), this.keepGeometry ? this.semanticLegend(viewId) : null].filter(
          (p): p is string => Boolean(p),
        )
      : [];
    return finalPrompt(
      baseText,
      this.keepGeometry,
      legendParts.length > 0 ? legendParts.join('\n\n') : null,
      this.includeLegend ? this.sceneContext(viewId) : null,
    );
  }

  /** Varias vistas elegidas y cada una genera su propia imagen. */
  private get batched(): boolean {
    return this.perView && this.selected.length > 1;
  }

  private async suggest(assistant: PromptAssistant): Promise<void> {
    if (this.suggesting) return;
    this.suggesting = true;
    this.suggestionBy = assistant;
    this.error = null;
    this.render();
    try {
      const sources = await this.prepareSources();
      // El asistente ve las mismas capturas, la leyenda de capas y los hechos reales del proyecto 3D
      const context = this.includeLegend
        ? [this.sceneContext(), this.legend()].filter((p): p is string => Boolean(p)).join('\n\n')
        : '';
      this.suggestion = await this.client.suggest(
        context ? `${this.prompt.trim()}\n\n${context}`.trim() : this.prompt,
        sources.map((source) => ({ data: source.sent.data })),
        assistant.id,
      );
    } catch (error) {
      this.error = message(error);
    } finally {
      this.suggesting = false;
      this.render();
    }
  }

  // --- Generar -----------------------------------------------------------------------------------

  private async generate(): Promise<void> {
    if (this.phase === 'running') return; // un segundo clic no lanza otra solicitud
    const provider = this.providerInfo();
    const batches = generationBatches(
      this.sources,
      this.studyMode !== 'normal' ? true : this.perView,
    );
    if (!provider || batches.length === 0) return;
    const useBatchAnchor =
      this.studyMode === 'solar' || (this.studyMode === 'normal' && this.consistentBatch);
    if (this.results.length > batches.length) this.results = [];
    this.phase = 'running';
    this.error = null;
    this.job = null;
    this.total = batches.length;
    this.current = this.results.length;
    this.abort = new AbortController();
    this.startedAt = Date.now();
    this.ticker = setInterval(() => this.renderProgress(), 1000);
    this.render();
    try {
      // En serie, una solicitud por tanda; las imágenes ya guardadas no se vuelven a pedir
      let batchStyleData: string | null = this.styleAnchor?.data ?? null;
      if (!batchStyleData && useBatchAnchor && batches.length > 1 && this.results[0]) {
        try {
          const firstBlob = await this.actions.ctx.captures.blob(this.results[0]);
          const ref = await referenceImage(
            firstBlob,
            this.results[0].width,
            this.results[0].height,
          );
          batchStyleData = await blobToBase64(ref.blob);
        } catch {
          batchStyleData = null;
        }
      }
      for (let index = this.results.length; index < batches.length; index++) {
        const group = batches[index]!;
        const lead = group[0]!;
        const prompt = this.composedPrompt(lead.view.id, lead.variantSuffix);
        this.current = index;
        this.job = null;
        this.renderProgress();
        const images: { data: string; role?: ReferenceRole }[] = this.localizedEdit?.mask
          ? [
              { data: this.localizedEdit.baseData, role: 'base_render' },
              { data: this.localizedEdit.mask.data, role: 'mask' },
            ]
          : group.map((source) => ({
              data: source.sent.data,
              role: 'view',
            }));
        if (
          !this.localizedEdit &&
          group.length === 1 &&
          lead.semantic &&
          this.keepGeometry &&
          this.includeLegend &&
          images.length < this.maxReferences
        ) {
          images.push({ data: lead.semantic.data, role: 'semantic' });
        }
        if (!this.localizedEdit && batchStyleData && images.length < this.maxReferences) {
          images.push({ data: batchStyleData, role: 'style' });
        }
        const { job, blob } = await this.client.generate(
          {
            provider: this.provider,
            model: this.model.trim(),
            prompt,
            target: this.target,
            images,
            requestId: batches.length > 1 ? `${this.requestId}-${index + 1}` : this.requestId,
          },
          {
            signal: this.abort.signal,
            onJob: (current) => {
              this.job = current;
              this.renderProgress();
            },
          },
        );
        const storedView = lead.variantLabel
          ? { ...lead.view, name: `${lead.view.name} · ${lead.variantLabel}` }
          : lead.view;
        const stored = await this.actions.ctx.captures.storeGenerated({
          view: storedView,
          blob,
          job,
          prompt,
          providerName: provider.name,
          sources: group.map((source) => source.capture),
        });
        this.results.push(stored);
        if (!batchStyleData && useBatchAnchor && batches.length > 1 && index === 0) {
          try {
            const ref = await referenceImage(blob, stored.width, stored.height);
            batchStyleData = await blobToBase64(ref.blob);
          } catch {
            batchStyleData = null;
          }
        }
      }
      this.phase = 'done';
      this.requestId = crypto.randomUUID();
      const only = this.results.length === 1 ? this.results[0] : null;
      this.actions.ctx.app.notify(
        only
          ? `Imagen ${only.width}×${only.height} guardada en la biblioteca.`
          : `${this.results.length} imágenes guardadas en la biblioteca.`,
        'success',
      );
    } catch (error) {
      this.phase = 'review';
      const saved = this.results.length;
      this.error =
        this.total > 1 && saved > 0
          ? `${message(error)} Se guardaron ${saved} de ${this.total}; reintentar genera solo las que faltan.`
          : message(error);
      // Respuesta definitiva del servidor (fallo, cancelación, rechazo): reintentar es una
      // solicitud nueva. Un corte de red conserva el identificador: no se duplica la llamada.
      if (!(error instanceof GenerationError) || error.definitive) {
        this.requestId = crypto.randomUUID();
      }
      if (!(error instanceof GenerationCancelled)) {
        this.actions.ctx.app.notify('La generación no se completó.', 'error');
      }
    } finally {
      if (this.ticker) clearInterval(this.ticker);
      this.ticker = null;
      this.abort = null;
      this.render();
    }
  }

  // --- Pintado ------------------------------------------------------------------------------------

  private render(): void {
    if (this.phase === 'running') this.renderRunning();
    else if (this.phase === 'done') this.renderDone();
    else if (this.phase === 'review') this.renderReview();
    else this.renderEdit();
  }

  private note(text: string, kind = ''): HTMLElement {
    return h('p', { class: `library-note${kind ? ` ${kind}` : ''}`, textContent: text });
  }

  private step(number: string | Node, title: string, ...children: (Node | null)[]): HTMLElement {
    const badge =
      typeof number === 'string'
        ? h('span', { class: 'generate-num', textContent: number })
        : h('span', { class: 'generate-num' }, number);
    return h('section', { class: 'generate-step' }, h('h3', {}, badge, title), ...children);
  }

  private renderEdit(): void {
    const max = this.maxReferences;
    const library = this.actions.ctx.captures.library;
    const viewList = h('div', { class: 'generate-views' });
    for (const view of this.views) {
      const checked = this.selected.includes(view.id);
      const capture = library.latestCapture(view.id);
      const box = h('input', { type: 'checkbox', checked });
      box.disabled = !checked && this.selected.length >= max;
      box.addEventListener('change', () => {
        this.selected = box.checked
          ? [...this.selected, view.id]
          : this.selected.filter((id) => id !== view.id);
        this.touched();
        this.render();
        void this.loadPlans();
      });
      const thumb = view.thumbnailDataUrl?.startsWith('data:image/')
        ? h('img', { src: view.thumbnailDataUrl, alt: '' })
        : icon('image', 14);
      viewList.append(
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
              class: 'muted',
              textContent: capture
                ? this.actions.ctx.captures.isFresh(capture, view)
                  ? `captura ${capture.width}×${capture.height}`
                  : 'se recapturará en HD (el modelo o la vista cambió)'
                : 'se capturará en HD al revisar',
            }),
          ),
        ),
      );
    }
    if (this.views.length === 0) {
      viewList.append(this.note('No hay vistas guardadas: encuadra el modelo y pulsa N.'));
    }

    const textarea = h('textarea', {
      class: 'input generate-prompt',
      rows: 5,
      value: this.prompt,
      placeholder:
        'Describe la imagen que quieres. Ej.: Conjunto residencial en ladera con fachadas de piedra clara, cubiertas ajardinadas, pinos y encinas, luz dorada de tarde.',
      spellcheck: true,
      attrs: { 'aria-label': 'Prompt' },
    });
    const counter = h('span', { class: 'ai-counter mono' });
    const syncCounter = (): void => {
      const length = this.composedPrompt().length;
      counter.textContent = `${length}/${this.maxPrompt}`;
      counter.classList.toggle('is-over', length > this.maxPrompt);
    };
    textarea.addEventListener('input', () => {
      this.prompt = textarea.value;
      this.touched();
      syncCounter();
      this.renderFooter();
    });
    syncCounter();
    // Frases opcionales por categorías: se añaden al pulsarlas; el rol abre el prompt
    const categories = h('div', {
      class: 'generate-categories',
      attrs: { role: 'tablist', 'aria-label': 'Categorías de frases opcionales' },
    });
    for (const category of SUGGESTION_CATEGORIES) {
      const tab = button({
        label: category.label,
        variant: 'ghost',
        size: 'sm',
        onClick: () => {
          this.category = category.id;
          this.render();
        },
      });
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', String(category.id === this.category));
      categories.append(tab);
    }
    const active =
      SUGGESTION_CATEGORIES.find((category) => category.id === this.category) ??
      SUGGESTION_CATEGORIES[0]!;
    const chips = h('div', { class: 'generate-chips', attrs: { role: 'tabpanel' } });
    for (const phrase of active.phrases) {
      const added = promptHas(this.prompt, phrase);
      const chip = button({
        label: phrase,
        icon: added ? 'check' : 'plus',
        variant: 'ghost',
        size: 'sm',
        title: added
          ? 'Ya está en el prompt'
          : active.position === 'start'
            ? 'Poner al principio del prompt (sustituye otro rol)'
            : 'Añadir al prompt (opcional)',
        onClick: () => {
          this.prompt = applySuggestion(this.prompt, active, phrase);
          this.touched();
          this.render();
        },
      });
      chip.disabled = added;
      chip.setAttribute('aria-pressed', String(added));
      chips.append(chip);
    }
    const keep = h('input', { type: 'checkbox', checked: this.keepGeometry });
    keep.addEventListener('change', () => {
      this.keepGeometry = keep.checked;
      this.touched();
      syncCounter();
    });
    const legendText = this.legend();
    const legendBox = h('input', {
      type: 'checkbox',
      checked: this.includeLegend && legendText !== null,
    });
    legendBox.disabled = legendText === null;
    legendBox.addEventListener('change', () => {
      this.includeLegend = legendBox.checked;
      this.touched();
      syncCounter();
    });
    const assistButtons = promptAssistants(this.info).map((assist) => {
      const busy = this.suggesting && this.suggestionBy?.id === assist.id;
      const assistButton = button({
        label: busy ? `${assist.name} está analizando las vistas…` : `Mejorar con ${assist.name}`,
        icon: 'palette',
        variant: 'secondary',
        size: 'sm',
        title: assist.available
          ? `Envía las vistas elegidas y tu borrador a ${assist.vendor} (${assist.model}) para proponer un prompt. No genera la imagen.`
          : (assist.reason ?? 'No disponible'),
        onClick: () => void this.suggest(assist),
      });
      assistButton.disabled = !assist.available || this.suggesting || this.selected.length === 0;
      return assistButton;
    });
    const suggestedBy = this.suggestionBy?.name ?? 'la IA';
    let suggestionBox: HTMLElement | null = null;
    if (this.suggestion !== null) {
      const edit = h('textarea', {
        class: 'input generate-prompt',
        rows: 5,
        value: this.suggestion,
        attrs: { 'aria-label': `Sugerencia de ${suggestedBy} (editable)` },
      });
      edit.addEventListener('input', () => (this.suggestion = edit.value));
      suggestionBox = h(
        'div',
        { class: 'generate-suggestion' },
        h('strong', { textContent: `Sugerencia de ${suggestedBy} (puedes editarla)` }),
        edit,
        h(
          'div',
          { class: 'mat-row-actions' },
          button({
            label: 'Usar esta sugerencia',
            variant: 'primary',
            size: 'sm',
            onClick: () => {
              this.prompt = (this.suggestion ?? '').trim();
              this.suggestion = null;
              this.touched();
              this.render();
            },
          }),
          button({
            label: 'Descartar',
            variant: 'ghost',
            size: 'sm',
            onClick: () => {
              this.suggestion = null;
              this.render();
            },
          }),
        ),
      );
    }

    const providerSelect = h('select', { class: 'select', attrs: { 'aria-label': 'Proveedor' } });
    for (const provider of this.info?.providers ?? []) {
      providerSelect.append(
        h('option', {
          value: provider.id,
          textContent: provider.available ? provider.name : `${provider.name} (no disponible)`,
        }),
      );
    }
    providerSelect.value = this.provider;
    providerSelect.addEventListener('change', () => {
      this.provider = providerSelect.value;
      this.model = this.providerInfo()?.models[0] ?? '';
      this.touched();
      this.render();
      void this.loadPlans();
    });
    const modelInput = h('input', {
      class: 'input',
      type: 'text',
      value: this.model,
      spellcheck: false,
      attrs: { list: 'generate-models', 'aria-label': 'Modelo', autocomplete: 'off' },
    });
    modelInput.addEventListener('change', () => {
      this.model = modelInput.value.trim();
      this.touched();
      void this.loadPlans();
    });
    const models = h('datalist', { id: 'generate-models' });
    for (const model of this.providerInfo()?.models ?? [])
      models.append(h('option', { value: model }));
    const provider = this.providerInfo();

    const targets = h('div', { class: 'generate-targets', attrs: { role: 'radiogroup' } });
    for (const target of ['standard', 'hd', '4k'] as const) {
      const plan = this.plans.find((p) => p.target === target);
      const radio = h('input', {
        type: 'radio',
        name: 'generate-target',
        checked: this.target === target,
      });
      radio.addEventListener('change', () => {
        this.target = target;
        this.touched();
        this.render();
      });
      targets.append(
        h(
          'label',
          { class: `generate-target${this.target === target ? ' is-checked' : ''}` },
          radio,
          h('strong', { textContent: TARGET_LABEL[target] }),
          h('span', {
            class: 'mono',
            textContent: plan ? `se pide ${plan.label}` : '…',
          }),
          plan && !plan.native
            ? h('span', { class: 'lib-badge is-warn', textContent: 'no nativo' })
            : null,
        ),
      );
    }
    const plan = this.plan();
    let modeBox: HTMLElement | null = null;
    let consistencyBox: HTMLElement | null = null;
    if (this.selected.length > 1) {
      const perView = h('input', { type: 'checkbox', checked: this.perView });
      perView.addEventListener('change', () => {
        this.perView = perView.checked;
        this.touched();
        this.render();
      });
      modeBox = h(
        'label',
        { class: 'generate-check' },
        perView,
        h('span', {
          textContent: `Una imagen por vista: ${this.selected.length} generaciones con el mismo prompt (cada una puede tener coste).`,
        }),
      );
      if (this.perView && !this.styleAnchor) {
        const consistent = h('input', { type: 'checkbox', checked: this.consistentBatch });
        consistent.addEventListener('change', () => {
          this.consistentBatch = consistent.checked;
          this.touched();
        });
        consistencyBox = h(
          'label',
          { class: 'generate-check' },
          consistent,
          h('span', {
            textContent:
              'Mantener coherencia entre vistas: usa el render de la primera vista como referencia de materiales y estilo para las siguientes.',
          }),
        );
      }
    }
    const styleInput = h('input', {
      type: 'file',
      attrs: {
        accept: 'image/png,image/jpeg,image/webp',
        hidden: 'true',
        'aria-label': 'Subir foto de referencia de estilo o materiales',
      },
    });
    styleInput.addEventListener('change', () => {
      const file = styleInput.files?.[0];
      styleInput.value = '';
      if (file) void this.loadExternalStyle(file);
    });
    const styleBanner = this.styleAnchor
      ? h(
          'div',
          { class: 'generate-suggestion' },
          h(
            'div',
            { class: 'mat-row-actions' },
            this.styleAnchor.thumbnail.startsWith('data:image/')
              ? h('img', {
                  src: this.styleAnchor.thumbnail,
                  alt: '',
                  attrs: { style: 'width:56px;height:40px;object-fit:cover;border-radius:4px;' },
                })
              : null,
            h(
              'div',
              {},
              h('strong', {
                textContent:
                  this.styleAnchor.source === 'external'
                    ? `Moodboard externo: ${this.styleAnchor.label}`
                    : `Referencia de estilo activa: ${this.styleAnchor.label}`,
              }),
              this.note(
                'Se usará su lenguaje arquitectónico, materiales e iluminación respetando la geometría de cada vista elegida.',
              ),
            ),
          ),
          h(
            'div',
            { class: 'mat-row-actions' },
            button({
              label: 'Cambiar foto',
              icon: 'image',
              variant: 'ghost',
              size: 'sm',
              onClick: () => styleInput.click(),
            }),
            button({
              label: 'Quitar referencia',
              variant: 'ghost',
              size: 'sm',
              onClick: () => {
                this.styleAnchor = null;
                this.touched();
                this.render();
              },
            }),
          ),
          styleInput,
        )
      : h(
          'div',
          { class: 'mat-row-actions' },
          button({
            label: 'Subir foto de referencia / moodboard (opcional)',
            icon: 'image',
            variant: 'ghost',
            size: 'sm',
            title:
              'Sube una foto de fachada, edificio o materiales (PNG/JPG/WebP) para que Gemini aplique ese lenguaje respetando tu geometría 3D.',
            onClick: () => styleInput.click(),
          }),
          styleInput,
        );

    const studyBar = h('div', { class: 'generate-categories', attrs: { role: 'radiogroup' } });
    for (const [mode, label, hint] of [
      ['normal', 'Normal', 'Genera según las vistas marcadas'],
      [
        'solar',
        'Estudio solar (4 horas)',
        'Mueve el sol real del 3D (09:30, 13:30, 18:30 y 20:30) manteniendo el mismo edificio',
      ],
      [
        'materials',
        '3 propuestas materiales',
        'Genera 3 paletas arquitectónicas distintas (piedra+madera, hormigón+vidrio, ladrillo claro) sobre el mismo encuadre',
      ],
    ] as const) {
      const btn = button({
        label,
        title: hint,
        variant: 'ghost',
        size: 'sm',
        onClick: () => {
          this.studyMode = mode;
          this.touched();
          this.render();
        },
      });
      btn.setAttribute('aria-pressed', String(this.studyMode === mode));
      btn.classList.toggle('is-active', this.studyMode === mode);
      studyBar.append(btn);
    }

    let localizedBox: HTMLElement | null = null;
    if (this.localizedEdit) {
      const edit = this.localizedEdit;
      const targets = this.maskTargets(edit.baseRender.viewId);
      const select = h('select', { class: 'select', attrs: { 'aria-label': 'Zona a editar' } });
      targets.forEach((t, idx) => {
        select.append(h('option', { value: String(idx), textContent: t.label }));
      });
      const currentIdx = Math.max(
        0,
        targets.findIndex((t) => t.label === edit.target.label),
      );
      select.value = String(currentIdx);
      select.addEventListener('change', () => {
        const picked = targets[Number(select.value)];
        if (picked) {
          edit.target = picked;
          this.touched();
          this.render();
        }
      });
      localizedBox = h(
        'div',
        { class: 'generate-suggestion' },
        h(
          'div',
          { class: 'mat-row-actions' },
          edit.baseRender.thumbnail.startsWith('data:image/')
            ? h('img', {
                src: edit.baseRender.thumbnail,
                alt: '',
                attrs: { style: 'width:64px;height:44px;object-fit:cover;border-radius:4px;' },
              })
            : null,
          h(
            'div',
            {},
            h('strong', {
              textContent: `Edición selectiva sobre «${edit.baseRender.viewName}»`,
            }),
            this.note(
              'Elige la zona 3D a modificar: Three.js genera automáticamente su máscara exacta y la IA conserva intacto el resto del render.',
            ),
          ),
        ),
        h(
          'label',
          { class: 'field field-stack' },
          h('span', { class: 'field-label', textContent: 'Zona a editar (máscara 3D automática)' }),
          select,
        ),
        button({
          label: 'Salir de edición selectiva',
          variant: 'ghost',
          size: 'sm',
          onClick: () => {
            this.localizedEdit = null;
            this.touched();
            this.render();
          },
        }),
      );
    }

    const noProviderBanner =
      this.info && !this.info.providers.some((p) => p.available)
        ? this.note(
            'Ningún proveedor de imágenes IA está activo todavía. Añade GEMINI_API_KEY (o OPENAI_API_KEY) en el archivo .env de Extrude y vuelve a abrir la aplicación.',
            'is-warning',
          )
        : null;

    this.body.replaceChildren(
      ...(noProviderBanner ? [noProviderBanner] : []),
      this.step(
        '1',
        this.localizedEdit ? 'Edición selectiva con máscara 3D' : `Vistas de origen (hasta ${max})`,
        localizedBox,
        this.localizedEdit ? null : studyBar,
        !this.localizedEdit && this.studyMode === 'solar'
          ? this.note(
              'Estudio solar en 1 clic: usa la primera vista elegida y genera 4 renders con sombras reales de Mañana (09:30), Mediodía (13:30), Atardecer (18:30) y Hora azul (20:30).',
            )
          : !this.localizedEdit && this.studyMode === 'materials'
            ? this.note(
                '3 propuestas materiales en 1 clic: usa la primera vista elegida y genera Piedra caliza + madera, Hormigón visto + vidrio y Ladrillo claro mediterráneo.',
              )
            : null,
        this.localizedEdit ? null : viewList,
        !this.localizedEdit && this.studyMode === 'normal' ? modeBox : null,
        !this.localizedEdit && this.studyMode === 'normal' ? consistencyBox : null,
        this.localizedEdit ? null : styleBanner,
        this.note(
          this.batched
            ? 'Cada vista se envía por separado y genera su propia imagen, con su proporción.'
            : this.selected.length > 1
              ? 'Todas las vistas van juntas como referencias de UNA sola imagen; la primera fija la proporción y agrupa el resultado.'
              : 'La vista elegida fija la proporción y agrupa el resultado.',
        ),
      ),
      this.step(
        '2',
        'Prompt',
        h('div', { class: 'generate-prompt-wrap' }, textarea, counter),
        categories,
        chips,
        h(
          'label',
          { class: 'generate-check' },
          legendBox,
          h('span', {
            textContent: legendText
              ? `Añadir la leyenda de capas: «${legendText}»`
              : 'Leyenda de capas: no hay capas visibles de un tipo conocido en esta vista.',
          }),
        ),
        h(
          'label',
          { class: 'generate-check' },
          keep,
          h('span', {
            textContent: `Priorizar fidelidad al proyecto (al inicio): «${FIDELITY_SENTENCE}»`,
          }),
        ),
        h('div', { class: 'mat-row-actions' }, ...assistButtons),
        suggestionBox,
      ),
      this.step(
        '3',
        'Proveedor, modelo y resolución',
        h(
          'div',
          { class: 'generate-row' },
          h(
            'label',
            { class: 'field field-stack' },
            h('span', { class: 'field-label', textContent: 'Proveedor' }),
            providerSelect,
          ),
          h(
            'label',
            { class: 'field field-stack' },
            h('span', { class: 'field-label', textContent: 'Modelo' }),
            modelInput,
            models,
          ),
        ),
        provider && !provider.available
          ? this.note(`${provider.name}: ${provider.reason ?? 'no disponible'}`, 'is-warning')
          : null,
        provider?.simulated
          ? this.note(
              'Proveedor de prueba: devuelve una imagen sintética sin IA, para comprobar el flujo sin coste.',
              'is-warning',
            )
          : null,
        targets,
        plan ? this.note(plan.note, plan.native ? '' : 'is-warning') : null,
        this.info ? this.note(this.info.fidelityNote) : null,
      ),
    );
    this.renderFooter();
  }

  private renderFooter(): void {
    if (this.phase !== 'edit') return;
    const problem = this.problem();
    const next = button({
      label: 'Revisar envío',
      icon: 'eye',
      variant: 'primary',
      onClick: () => void this.review(),
    });
    next.disabled = problem !== null;
    this.footer.replaceChildren(
      h('span', {
        class: `generate-status${this.error ? ' is-error' : ''}`,
        textContent: this.error ?? problem ?? 'Aún no se ha enviado nada.',
        attrs: { role: 'status' },
      }),
      next,
    );
  }

  private renderReview(): void {
    const batched = this.perView && this.sources.length > 1;
    const provider = this.providerInfo();
    const plan = this.plan();
    const images = h('div', { class: 'generate-sent' });
    for (const source of this.sources) {
      images.append(
        h(
          'figure',
          {},
          h('img', { src: source.capture.thumbnail, alt: '' }),
          h('figcaption', {
            class: 'mono',
            textContent: `${source.variantLabel ? `${source.view.name} · ${source.variantLabel}` : source.view.name} · se envía a ${source.sent.width}×${source.sent.height}`,
          }),
        ),
      );
    }
    this.body.replaceChildren(
      this.step(
        icon('check', 12),
        `Se enviará a ${provider?.name ?? this.provider}`,
        h(
          'dl',
          { class: 'kv generate-kv' },
          h('dt', { textContent: 'Proveedor' }),
          h('dd', { textContent: provider?.name ?? this.provider }),
          h('dt', { textContent: 'Modelo' }),
          h('dd', { class: 'mono', textContent: this.model }),
          h('dt', { textContent: 'Resolución' }),
          h('dd', {
            class: 'mono',
            textContent: plan
              ? `${TARGET_LABEL[this.target]} · se pide ${plan.label}${plan.native ? '' : ' (no nativo)'}`
              : '—',
          }),
          h('dt', { textContent: 'Imágenes' }),
          h('dd', {
            textContent: batched
              ? `${this.sources.length} capturas · ${this.sources.length} generaciones, una por vista`
              : `${this.sources.length} captura(s) del visor · 1 generación`,
          }),
        ),
        images,
        h('strong', {
          class: 'generate-label',
          textContent: batched ? 'Prompt exacto (primera vista)' : 'Prompt exacto',
        }),
        h('pre', {
          class: 'generate-final',
          textContent: this.composedPrompt(
            this.sources[0]?.view.id,
            this.sources[0]?.variantSuffix,
          ),
        }),
        batched && this.includeLegend
          ? this.note('En cada vista, la leyenda de capas se ajusta a las capas visibles en ella.')
          : null,
        this.sources.some((s) => Boolean(s.semantic))
          ? this.note(
              'Fidelidad estricta: se adjunta automáticamente el mapa semántico de capas (colores planos por tipo) para que la IA no confunda edificios, viales, vegetación ni terreno.',
            )
          : null,
        this.styleAnchor
          ? this.note(
              `Coherencia visual: se adjunta «${this.styleAnchor.label}» como referencia de estilo y materiales.`,
            )
          : batched && this.consistentBatch
            ? this.note(
                'Coherencia multivista: la primera imagen generada se usará automáticamente como referencia de materiales y estilo para las siguientes vistas.',
              )
            : null,
        batched && this.results.length > 0
          ? this.note(
              `Ya hay ${this.results.length} de ${this.sources.length} guardadas: se generan solo las restantes.`,
            )
          : null,
        plan ? this.note(plan.note, plan.native ? '' : 'is-warning') : null,
        this.note(
          provider?.simulated
            ? 'Proveedor de prueba: no sale nada del servidor de Extrude y no tiene coste.'
            : 'Las capturas y el prompt salen del servidor de Extrude hacia el proveedor. Una pulsación = una generación (puede tener coste); no hay reintentos automáticos.',
        ),
        this.info ? this.note(this.info.fidelityNote) : null,
      ),
    );
    this.footer.replaceChildren(
      h('span', {
        class: `generate-status${this.error ? ' is-error' : ''}`,
        textContent: this.error ?? 'Revisa lo que se envía y confirma.',
        attrs: { role: this.error ? 'alert' : 'status' },
      }),
      button({
        label: 'Volver a editar',
        variant: 'ghost',
        onClick: () => {
          this.phase = 'edit';
          this.render();
        },
      }),
      button({
        label: this.error ? 'Reintentar generación' : `Enviar y generar`,
        icon: 'check',
        variant: 'primary',
        onClick: () => void this.generate(),
      }),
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
          'Puedes cerrar esta ventana: la imagen se guardará en la biblioteca al terminar. Cancelar deja de esperar y descarta el resultado, pero el proveedor puede terminar y facturarla.',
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
    const seconds = Math.round((Date.now() - this.startedAt) / 1000);
    const state =
      this.job?.state === 'running'
        ? `Generando en ${this.providerInfo()?.name ?? this.provider}`
        : this.job
          ? 'En cola en el servidor'
          : 'Enviando capturas y prompt';
    const step = this.total > 1 ? `Imagen ${this.current + 1} de ${this.total} · ` : '';
    label.textContent = `${step}${state} · ${seconds} s`;
  }

  private renderDone(): void {
    if (this.results.length > 1) {
      this.renderDoneMany();
      return;
    }
    const image = this.results[0];
    if (!image) return;
    const smaller = image.matchesRequest === false;
    this.body.replaceChildren(
      h(
        'div',
        { class: 'generate-result' },
        h('img', { src: image.thumbnail, alt: 'Resultado generado' }),
        h(
          'dl',
          { class: 'kv generate-kv' },
          h('dt', { textContent: 'Recibido' }),
          h('dd', { class: 'mono', textContent: `${image.width}×${image.height}` }),
          h('dt', { textContent: 'Pedido' }),
          h('dd', { class: 'mono', textContent: image.requested?.label ?? '—' }),
          h('dt', { textContent: 'Archivo' }),
          h('dd', { class: 'mono', textContent: image.filename }),
          ...(image.fidelity
            ? [
                h('dt', { textContent: 'Fidelidad 3D' }),
                h('dd', {
                  class: 'mono',
                  textContent:
                    image.fidelity.level === 'low'
                      ? `${image.fidelity.score}% (revisar aristas en Comparar)`
                      : `${image.fidelity.score}% (${image.fidelity.level === 'high' ? 'alta' : 'media'})`,
                }),
              ]
            : []),
        ),
        smaller
          ? this.note(
              `El proveedor devolvió ${image.width}×${image.height}, menos de lo pedido. Puedes ampliarla desde la biblioteca: quedará marcada como ampliada, no como nativa.`,
              'is-warning',
            )
          : null,
        image.simulated
          ? this.note(
              'Imagen de prueba del proveedor simulado: no la generó ninguna IA.',
              'is-warning',
            )
          : null,
        this.info ? this.note(this.info.fidelityNote) : null,
      ),
    );
    this.footer.replaceChildren(
      h('span', { class: 'generate-status', textContent: 'Guardada junto a su captura original.' }),
      button({
        label: 'Comparar con el original',
        icon: 'copy',
        variant: 'secondary',
        onClick: () => this.actions.compare(image),
      }),
      button({
        label: 'Descargar',
        icon: 'download',
        variant: 'secondary',
        onClick: () => this.actions.download(image),
      }),
      button({
        label: 'Generar otra',
        variant: 'primary',
        onClick: () => {
          this.reset();
          this.render();
        },
      }),
    );
  }

  /** Una imagen por vista: cada resultado con su vista, para comparar o descargar por separado. */
  private renderDoneMany(): void {
    const grid = h('div', { class: 'generate-sent generate-results' });
    for (const image of this.results) {
      grid.append(
        h(
          'figure',
          {},
          h('img', { src: image.thumbnail, alt: `Resultado de ${image.viewName}` }),
          h('figcaption', {
            class: 'mono',
            textContent: `${image.viewName} · ${image.width}×${image.height}${
              image.matchesRequest === false ? ' (menos de lo pedido)' : ''
            }`,
          }),
          h(
            'div',
            { class: 'mat-row-actions' },
            button({
              label: 'Comparar',
              icon: 'copy',
              variant: 'ghost',
              size: 'sm',
              onClick: () => this.actions.compare(image),
            }),
            button({
              label: 'Descargar',
              icon: 'download',
              variant: 'ghost',
              size: 'sm',
              onClick: () => this.actions.download(image),
            }),
          ),
        ),
      );
    }
    this.body.replaceChildren(
      h(
        'div',
        { class: 'generate-result' },
        grid,
        this.results.some((image) => image.simulated)
          ? this.note(
              'Imágenes de prueba del proveedor simulado: no las generó ninguna IA.',
              'is-warning',
            )
          : null,
        this.info ? this.note(this.info.fidelityNote) : null,
      ),
    );
    this.footer.replaceChildren(
      h('span', {
        class: 'generate-status',
        textContent: `${this.results.length} imágenes guardadas, cada una junto a la captura de su vista.`,
      }),
      button({
        label: 'Generar otra',
        variant: 'primary',
        onClick: () => {
          this.reset();
          this.render();
        },
      }),
    );
  }
}
