/**
 * Recorrido 3D → Render en el navegador (0 € de API, fidelidad geométrica 100%).
 *
 * Interpola suavemente cámara y sol entre las vistas guardadas en WebGL y, en cada parada,
 * disuelve suavemente al render fotorrealista aprobado de esa vista (si existe), grabando el
 * vídeo directamente con `MediaRecorder` en formato WebM.
 */
import type { App } from '../app';
import type { Captures } from '../library/captures';
import { walkthroughFrames } from '../library/videos';
import type { Vec3 } from '../state';
import type { SceneView } from '../views/viewState';
import { viewToState } from '../views/viewState';

export function smoothstep(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return x * x * (3 - 2 * x);
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function lerpVec3(a: Vec3, b: Vec3, t: number): Vec3 {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}

export interface WalkthroughOptions {
  /** Segundos de vuelo de cámara entre dos vistas consecutivas. */
  segmentSeconds?: number;
  /** Segundos de pausa mostrando el render IA (si existe) en cada parada. */
  holdRenderSeconds?: number;
  /** Fotogramas por segundo. */
  fps?: number;
  /** Incluir transición suave al último render IA de cada vista. */
  showRenders?: boolean;
  signal?: AbortSignal;
  onProgress?: (fraction: number, label: string) => void;
}

/** Duración total estimada del recorrido en segundos (función pura para la UI y tests). */
export function walkthroughDurationS(
  viewCount: number,
  renderStops: number,
  segmentSeconds = 3.0,
  holdRenderSeconds = 2.2,
): number {
  if (viewCount <= 0) return 0;
  const flights = Math.max(0, viewCount - 1) * segmentSeconds;
  const holds = renderStops * holdRenderSeconds;
  return Math.round((flights + holds + 0.8) * 10) / 10;
}

function drawCover(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  sw: number,
  sh: number,
  dw: number,
  dh: number,
  alpha = 1,
): void {
  const scale = Math.max(dw / Math.max(1, sw), dh / Math.max(1, sh));
  const w = sw * scale;
  const h = sh * scale;
  const ox = (dw - w) / 2;
  const oy = (dh - h) / 2;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.drawImage(source, ox, oy, w, h);
  ctx.restore();
}

export function pickMime(): string {
  if (typeof MediaRecorder === 'undefined') {
    throw new Error('Tu navegador no admite grabación de vídeo (MediaRecorder).');
  }
  for (const mime of [
    'video/mp4;codecs=avc1.42E01E',
    'video/mp4',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ]) {
    if (MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return 'video/webm';
}

/** Captura explícita después de dibujar; pausa el reloj del grabador durante el render. */
export async function captureFrame(
  recorder: MediaRecorder,
  track: CanvasCaptureMediaStreamTrack,
  frameMs: number,
): Promise<void> {
  if (recorder.state === 'paused') recorder.resume();
  track.requestFrame();
  await new Promise<void>((resolve) => setTimeout(resolve, frameMs));
  if (recorder.state === 'recording') recorder.pause();
}

/**
 * Graba un recorrido fluido entre `selectedViews` y devuelve el `Blob` de vídeo WebM.
 * Restaura siempre el estado previo del visor al terminar o al cancelar.
 */
export async function recordWalkthrough(
  app: App,
  selectedViews: readonly SceneView[],
  captures: Captures,
  options: WalkthroughOptions = {},
): Promise<{ blob: Blob; mime: string; width: number; height: number; durationSeconds: number }> {
  if (selectedViews.length < 2) {
    throw new Error('Elige al menos 2 vistas guardadas para grabar un recorrido.');
  }
  const mime = pickMime();
  const fps = options.fps ?? 24;
  const segmentS = options.segmentSeconds ?? 3.0;
  const holdS = options.holdRenderSeconds ?? 2.2;
  const showRenders = options.showRenders ?? true;
  const frameMs = 1000 / fps;

  // Cargar los últimos renders IA de cada vista seleccionada (si los hay)
  const renders = new Map<string, ImageBitmap>();
  if (showRenders) {
    for (const view of selectedViews) {
      const ai = walkthroughFrames(captures.library.images, [view.id]).find(
        (img) => img.kind === 'ai',
      );
      if (!ai) continue;
      const blob = await captures.library.blob(ai.id);
      if (!blob) continue;
      try {
        renders.set(view.id, await createImageBitmap(blob));
      } catch {
        // Ignorar si algún blob no puede decodificarse
      }
    }
  }

  const width = 1280;
  const height = 720;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No se pudo crear el lienzo de grabación.');

  const stream = canvas.captureStream(0);
  const track = stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack;
  if (!track || typeof track.requestFrame !== 'function') {
    for (const item of stream.getTracks()) item.stop();
    for (const bmp of renders.values()) bmp.close();
    throw new Error(
      'El navegador no admite captura manual de fotogramas. Usa un navegador con requestFrame.',
    );
  }
  const recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 6_000_000 });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data.size > 0) chunks.push(ev.data);
  };
  const stopped = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () => resolve(new Blob(chunks, { type: mime }));
    recorder.onerror = () => reject(new Error('Error al grabar el vídeo del recorrido.'));
  });

  const previous = app.snapshot();
  const restoreHelpers = app.hideHelpers();
  const totalFrames = Math.round(
    walkthroughDurationS(selectedViews.length, renders.size, segmentS, holdS) * fps,
  );
  let doneFrames = 0;

  const drawWebGLFrame = (): void => {
    app.prepareFrame();
    app.renderer.render(app.scene, app.nav.camera);
    const glCanvas = app.renderer.domElement;
    drawCover(ctx, glCanvas, glCanvas.width, glCanvas.height, width, height, 1);
  };

  recorder.start();
  recorder.pause();
  try {
    for (let i = 0; i < selectedViews.length; i++) {
      const current = selectedViews[i]!;
      const curState = viewToState(current);
      app.setState(curState, false);

      // Si hay render IA de esta vista, pausa con disolvencia 3D → Render → 3D
      const renderBmp = renders.get(current.id);
      if (renderBmp) {
        const holdFrames = Math.max(8, Math.round(holdS * fps));
        const fadeFrames = Math.max(4, Math.round(0.45 * fps));
        for (let f = 0; f < holdFrames; f++) {
          if (options.signal?.aborted) throw new Error('Grabación cancelada.');
          drawWebGLFrame();
          let alpha = 1;
          if (f < fadeFrames) alpha = smoothstep(f / fadeFrames);
          else if (i < selectedViews.length - 1 && f > holdFrames - fadeFrames) {
            alpha = smoothstep((holdFrames - f) / fadeFrames);
          }
          drawCover(ctx, renderBmp, renderBmp.width, renderBmp.height, width, height, alpha);
          doneFrames++;
          options.onProgress?.(Math.min(1, doneFrames / totalFrames), `Parada: ${current.name}`);
          await captureFrame(recorder, track, frameMs);
        }
      } else {
        const briefFrames = Math.round(0.4 * fps);
        for (let f = 0; f < briefFrames; f++) {
          if (options.signal?.aborted) throw new Error('Grabación cancelada.');
          drawWebGLFrame();
          doneFrames++;
          await captureFrame(recorder, track, frameMs);
        }
      }

      // Vuelo de cámara hacia la siguiente vista
      const next = selectedViews[i + 1];
      if (!next) break;
      const nextState = viewToState(next);
      const flightFrames = Math.max(12, Math.round(segmentS * fps));
      for (let f = 1; f <= flightFrames; f++) {
        if (options.signal?.aborted) throw new Error('Grabación cancelada.');
        const t = smoothstep(f / flightFrames);
        app.setState(
          {
            ...curState,
            camera: {
              ...curState.camera,
              position: lerpVec3(curState.camera.position, nextState.camera.position, t),
              target: lerpVec3(curState.camera.target, nextState.camera.target, t),
              fovDeg: lerp(curState.camera.fovDeg, nextState.camera.fovDeg, t),
              orthoSize: lerp(curState.camera.orthoSize, nextState.camera.orthoSize, t),
            },
            sun: {
              ...curState.sun,
              azimuthDeg: lerp(curState.sun.azimuthDeg, nextState.sun.azimuthDeg, t),
              elevationDeg: lerp(curState.sun.elevationDeg, nextState.sun.elevationDeg, t),
            },
          },
          false,
        );
        drawWebGLFrame();
        doneFrames++;
        options.onProgress?.(
          Math.min(1, doneFrames / totalFrames),
          `Vuelo: ${current.name} → ${next.name}`,
        );
        await captureFrame(recorder, track, frameMs);
      }
    }
    recorder.stop();
    const blob = await stopped;
    return {
      blob,
      mime,
      width,
      height,
      durationSeconds: Math.round((doneFrames / fps) * 10) / 10,
    };
  } catch (error) {
    if (recorder.state !== 'inactive') recorder.stop();
    throw error;
  } finally {
    for (const item of stream.getTracks()) item.stop();
    restoreHelpers();
    app.setState(previous, false);
    for (const bmp of renders.values()) bmp.close();
  }
}
