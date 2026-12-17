/**
 * Cliente de generación de vídeo arquitectónico (`/api/videos/*` — Google Gemini Omni).
 * Mismo patrón que `ImageGenClient`: claves solo en el servidor, idempotencia por `requestId`
 * y sin reintentos automáticos en llamadas facturables.
 */

export type VideoDuration = 4 | 6 | 8 | 10;
export type VideoAspect = '16:9' | '9:16';
export type VideoMode = 'animate' | 'transition' | 'flight';

export interface VideoTrajectory {
  id: string;
  label: string;
}

export interface VideoPricing {
  /** Resolución que pide el servidor (`prueba` en el simulado). */
  resolution: string;
  /** Precio orientativo por segundo de vídeo en USD (0 si no factura). */
  usdPerSecond: number;
  usdPerSecondByResolution?: Record<string, number>;
}

export interface VideoProviderInfo {
  id: string;
  name: string;
  models: string[];
  simulated: boolean;
  available: boolean;
  reason: string | null;
  pricing?: VideoPricing;
}

export interface VideoProviders {
  providers: VideoProviderInfo[];
  limits: {
    maxPromptChars: number;
    maxFrames: number;
    maxFrameBytes: number;
    maxVideoBytes: number;
  };
  durations: VideoDuration[];
  defaultDuration: VideoDuration;
  aspectRatios: VideoAspect[];
  trajectories?: VideoTrajectory[];
  fidelityNote: string;
}

/** Coste orientativo (USD) de `seconds` de vídeo con un proveedor; null si no se conoce. */
export function estimateCost(
  provider: VideoProviderInfo | undefined,
  seconds: number,
  resolution?: string,
): number | null {
  const rate = provider?.simulated
    ? 0
    : resolution
      ? provider?.pricing?.usdPerSecondByResolution?.[resolution]
      : provider?.pricing?.usdPerSecond;
  return typeof rate === 'number' ? Math.round(rate * seconds * 100) / 100 : null;
}

export interface VideoResult {
  mime: string;
  width: number | null;
  height: number | null;
  durationSeconds: number;
  bytes: number;
  model: string;
  file: string;
  simulated: boolean;
  /** Vuelo: false si los tramos no se pudieron unir (entonces `file` es el primero). */
  joined?: boolean;
  segmentFiles?: string[];
}

export interface VideoJob {
  id: string;
  state: 'pending' | 'running' | 'done' | 'failed' | 'cancelled';
  provider: string;
  model: string;
  requested: {
    mode: VideoMode;
    durationSeconds: number;
    aspectRatio: string;
    note: string | null;
    frames: number;
    trajectory?: string;
    segments?: number;
    totalSeconds?: number;
    resolution?: string;
    audio?: 'ambient' | 'silent';
    references?: number;
  };
  status: string;
  progress?: { segment: number; segments: number; completed: number };
  result?: VideoResult;
  /** Vuelo fallido: tramos ya generados (y pagados) que se pueden descargar. */
  segmentFiles?: string[];
  error?: string;
  fix?: string;
  kind?: string;
}

export interface VideoRequest {
  provider: string;
  model: string;
  prompt: string;
  /** Animar (solo inicial) o transición (inicial + final). */
  startFrame?: { data: string };
  endFrame?: { data: string };
  /** Vuelo de dron: de 2 a 6 fotogramas clave, en orden (un tramo por pareja). */
  frames?: { data: string }[];
  /** Duración de cada tramo en un vuelo. */
  durationSeconds: VideoDuration;
  aspectRatio?: VideoAspect;
  trajectory?: string;
  references?: { data: string }[];
  resolution?: string;
  audio?: 'ambient' | 'silent';
  requestId: string;
}

export class VideoGenError extends Error {
  constructor(
    message: string,
    readonly fix = '',
    readonly kind = 'error',
    readonly definitive = true,
    /** Tramos de un vuelo que sí se generaron (y se facturaron) antes del fallo. */
    readonly segmentFiles: string[] = [],
  ) {
    super(message);
  }
}

export class VideoGenCancelled extends VideoGenError {
  constructor() {
    super(
      'Generación de vídeo cancelada.',
      'El proveedor puede haber terminado (y facturado) el clip: no se ha guardado.',
      'cancelled',
    );
  }
}

const POLL_MS = 2000;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

export class VideoGenClient {
  constructor(private readonly server: string) {}

  private url(path: string): string {
    return new URL(path, this.server).toString();
  }

  private async call<T>(path: string, body?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await fetch(
        this.url(path),
        body === undefined
          ? {}
          : {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
            },
      );
    } catch {
      throw new VideoGenError(
        'No se pudo contactar con el servidor de Extrude.',
        'Comprueba la conexión y reintenta: no se duplicará la solicitud.',
        'network',
        false,
      );
    }
    const payload = (await response.json().catch(() => ({}))) as T & {
      error?: string;
      fix?: string;
      kind?: string;
    };
    if (!response.ok) {
      throw new VideoGenError(
        payload.error ?? `Error ${response.status}`,
        payload.fix ?? '',
        payload.kind ?? 'error',
      );
    }
    return payload;
  }

  providers(): Promise<VideoProviders> {
    return this.call<VideoProviders>('/api/videos/providers');
  }

  /** Descarga un archivo del servidor (p. ej. un tramo de un vuelo). */
  async file(path: string): Promise<Blob> {
    let response: Response;
    try {
      response = await fetch(this.url(path));
    } catch {
      throw new VideoGenError(
        'No se pudo descargar el archivo del servidor.',
        'Reintenta.',
        'network',
        false,
      );
    }
    if (!response.ok) {
      throw new VideoGenError('El archivo ya no está en el servidor.', 'Vuelve a generarlo.');
    }
    return response.blob();
  }

  async generate(
    request: VideoRequest,
    options: { signal?: AbortSignal; onJob?: (job: VideoJob) => void } = {},
  ): Promise<{ job: VideoJob; blob: Blob }> {
    const { signal, onJob } = options;
    let job = await this.call<VideoJob>('/api/videos/generate', request);
    onJob?.(job);
    while (job.state === 'pending' || job.state === 'running') {
      if (signal?.aborted) {
        await this.call(`/api/videos/jobs/${job.id}/cancel`, {}).catch(() => undefined);
        throw new VideoGenCancelled();
      }
      await sleep(POLL_MS, signal);
      if (signal?.aborted) continue;
      try {
        job = await this.call<VideoJob>(job.status);
      } catch (error) {
        if (error instanceof VideoGenError && !error.definitive) continue;
        throw error;
      }
      onJob?.(job);
    }
    if (job.state === 'cancelled') throw new VideoGenCancelled();
    if (job.state === 'failed' || !job.result) {
      throw new VideoGenError(
        job.error ?? 'La generación de vídeo falló.',
        job.fix ?? '',
        job.kind ?? 'failed',
        true,
        job.segmentFiles ?? [],
      );
    }
    let response: Response;
    try {
      response = await fetch(this.url(job.result.file));
    } catch {
      throw new VideoGenError(
        'El vídeo se generó, pero no se pudo descargar del servidor.',
        'Reintenta: se recuperará el mismo archivo sin volver a generarlo.',
        'network',
        false,
      );
    }
    if (!response.ok) {
      throw new VideoGenError('El vídeo ya no está en el servidor.', 'Vuelve a generarlo.');
    }
    return { job, blob: await response.blob() };
  }
}
