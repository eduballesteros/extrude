/**
 * Cliente de generación de vídeo arquitectónico (`/api/videos/*` — Google Veo).
 * Mismo patrón que `ImageGenClient`: claves solo en el servidor, idempotencia por `requestId`
 * y sin reintentos automáticos en llamadas facturables.
 */

export type VideoDuration = 4 | 6 | 8;
export type VideoAspect = '16:9' | '9:16';

export interface VideoProviderInfo {
  id: string;
  name: string;
  models: string[];
  simulated: boolean;
  available: boolean;
  reason: string | null;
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
  transitionDuration: VideoDuration;
  aspectRatios: VideoAspect[];
  fidelityNote: string;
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
}

export interface VideoJob {
  id: string;
  state: 'pending' | 'running' | 'done' | 'failed' | 'cancelled';
  provider: string;
  model: string;
  requested: {
    mode: 'animate' | 'transition';
    durationSeconds: number;
    aspectRatio: string;
    note: string | null;
    frames: number;
  };
  status: string;
  result?: VideoResult;
  error?: string;
  fix?: string;
  kind?: string;
}

export interface VideoRequest {
  provider: string;
  model: string;
  prompt: string;
  startFrame: { data: string };
  endFrame?: { data: string };
  durationSeconds: VideoDuration;
  aspectRatio?: VideoAspect;
  requestId: string;
}

export class VideoGenError extends Error {
  constructor(
    message: string,
    readonly fix = '',
    readonly kind = 'error',
    readonly definitive = true,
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
