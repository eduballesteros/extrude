/** Operaciones de imagen en el navegador: dimensiones reales, miniaturas y reescalado. */

const THUMBNAIL_WIDTH = 320;
/** Lado mayor de la imagen que se envía como referencia a un proveedor de IA. */
export const REFERENCE_MAX_SIDE = 2048;

export class ImageDecodeError extends Error {}

async function decode(blob: Blob): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(blob);
  } catch {
    throw new ImageDecodeError('El archivo no es una imagen que el navegador pueda abrir.');
  }
}

function canvasOf(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function toBlob(canvas: HTMLCanvasElement, mime: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) =>
        blob
          ? resolve(blob)
          : reject(
              new Error(
                `El navegador no pudo crear una imagen de ${canvas.width}×${canvas.height} (memoria insuficiente). Prueba una resolución menor.`,
              ),
            ),
      mime,
      quality,
    ),
  );
}

export interface ImageFacts {
  width: number;
  height: number;
  thumbnail: string;
}

/** Dimensiones reales y miniatura JPEG de una imagen. */
export async function inspectImage(blob: Blob): Promise<ImageFacts> {
  const bitmap = await decode(blob);
  try {
    const width = Math.min(THUMBNAIL_WIDTH, bitmap.width);
    const height = Math.max(1, Math.round((width * bitmap.height) / bitmap.width));
    const canvas = canvasOf(width, height);
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0, width, height);
    return {
      width: bitmap.width,
      height: bitmap.height,
      thumbnail: canvas.toDataURL('image/jpeg', 0.8),
    };
  } finally {
    bitmap.close();
  }
}

/** Reescala a `width × height` con el mejor filtro del navegador (PNG). */
export async function resizeImage(blob: Blob, width: number, height: number): Promise<Blob> {
  const bitmap = await decode(blob);
  try {
    const canvas = canvasOf(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('No se pudo crear el lienzo para reescalar.');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, width, height);
    return await toBlob(canvas, 'image/png');
  } finally {
    bitmap.close();
  }
}

/** Tamaño al reducir una imagen para que su lado mayor no pase de `maxSide` (sin ampliar). */
export function fitSide(
  width: number,
  height: number,
  maxSide = REFERENCE_MAX_SIDE,
): { width: number; height: number } {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** Imagen de referencia para un proveedor: la captura, reducida si pasa de 2048 px de lado. */
export async function referenceImage(
  blob: Blob,
  width: number,
  height: number,
): Promise<{ blob: Blob; width: number; height: number }> {
  const size = fitSide(width, height);
  if (size.width === width && size.height === height) return { blob, width, height };
  return { blob: await resizeImage(blob, size.width, size.height), ...size };
}

/** Lado mayor de un fotograma de vídeo: de sobra para 1080p y ligero para enviar 6 a la vez. */
export const VIDEO_FRAME_MAX_SIDE = 1920;

/** Fotograma para un vídeo IA: JPEG de calidad alta con el lado mayor ≤ 1920 px. */
export async function videoFrame(blob: Blob): Promise<Blob> {
  const bitmap = await decode(blob);
  try {
    const { width, height } = fitSide(bitmap.width, bitmap.height, VIDEO_FRAME_MAX_SIDE);
    const canvas = canvasOf(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('El navegador no pudo preparar el fotograma.');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, width, height);
    return await toBlob(canvas, 'image/jpeg', 0.92);
  } finally {
    bitmap.close();
  }
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * Extrae las aristas y siluetas principales de una captura 3D (filtro Sobel 3×3) y devuelve un
 * PNG transparente con las líneas en cian para superponerlo sobre un render IA y comprobar al
 * instante la fidelidad geométrica.
 */
export async function edgeOverlayDataUrl(blob: Blob, maxSide = 1280): Promise<string> {
  const bitmap = await decode(blob);
  try {
    const { width, height } = fitSide(bitmap.width, bitmap.height, maxSide);
    const canvas = canvasOf(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';
    ctx.drawImage(bitmap, 0, 0, width, height);
    const src = ctx.getImageData(0, 0, width, height).data;
    const gray = new Float32Array(width * height);
    for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
      gray[i] = 0.299 * src[p]! + 0.587 * src[p + 1]! + 0.114 * src[p + 2]!;
    }
    const out = ctx.createImageData(width, height);
    const dst = out.data;
    const threshold = 28;
    for (let y = 1; y < height - 1; y++) {
      const row = y * width;
      for (let x = 1; x < width - 1; x++) {
        const tl = gray[row - width + x - 1]!;
        const tc = gray[row - width + x]!;
        const tr = gray[row - width + x + 1]!;
        const ml = gray[row + x - 1]!;
        const mr = gray[row + x + 1]!;
        const bl = gray[row + width + x - 1]!;
        const bc = gray[row + width + x]!;
        const br = gray[row + width + x + 1]!;
        const gx = -tl + tr - 2 * ml + 2 * mr - bl + br;
        const gy = -tl - 2 * tc - tr + bl + 2 * bc + br;
        const mag = Math.hypot(gx, gy);
        if (mag > threshold) {
          const idx = (row + x) * 4;
          dst[idx] = 0;
          dst[idx + 1] = 229;
          dst[idx + 2] = 255;
          dst[idx + 3] = Math.min(255, Math.round((mag - threshold) * 2.2));
        }
      }
    }
    ctx.putImageData(out, 0, 0);
    return canvas.toDataURL('image/png');
  } finally {
    bitmap.close();
  }
}

export interface FidelityMetrics {
  /** Porcentaje (0–100) de aristas estructurales del 3D presentes en el render IA (±3 px). */
  score: number;
  level: 'high' | 'medium' | 'low';
}

/** Clasifica una puntuación 0–100 en alta, media o revisar. */
export function fidelityLevel(score: number): 'high' | 'medium' | 'low' {
  if (score >= 72) return 'high';
  if (score >= 50) return 'medium';
  return 'low';
}

/**
 * Calcula qué proporción de aristas estructurales del 3D (`origEdges`) tiene una arista
 * correspondiente en el render IA (`resEdges`) dentro de una tolerancia de `radius` píxeles.
 * Función pura sobre mapas binarios (1 = arista, 0 = fondo) para pruebas unitarias deterministas.
 */
export function edgeRecallScore(
  origEdges: Uint8Array,
  resEdges: Uint8Array,
  width: number,
  height: number,
  radius = 3,
): FidelityMetrics {
  let total = 0;
  let matched = 0;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (!origEdges[row + x]) continue;
      total++;
      let found = false;
      const y0 = Math.max(0, y - radius);
      const y1 = Math.min(height - 1, y + radius);
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(width - 1, x + radius);
      for (let yy = y0; yy <= y1 && !found; yy++) {
        const r = yy * width;
        for (let xx = x0; xx <= x1; xx++) {
          if (resEdges[r + xx]) {
            found = true;
            break;
          }
        }
      }
      if (found) matched++;
    }
  }
  const score = total === 0 ? 100 : Math.round((matched / total) * 100);
  return { score, level: fidelityLevel(score) };
}

function sobelBinary(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  threshold: number,
): Uint8Array {
  const gray = new Float32Array(width * height);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    gray[i] = 0.299 * rgba[p]! + 0.587 * rgba[p + 1]! + 0.114 * rgba[p + 2]!;
  }
  const edges = new Uint8Array(width * height);
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const tl = gray[row - width + x - 1]!;
      const tc = gray[row - width + x]!;
      const tr = gray[row - width + x + 1]!;
      const ml = gray[row + x - 1]!;
      const mr = gray[row + x + 1]!;
      const bl = gray[row + width + x - 1]!;
      const bc = gray[row + width + x]!;
      const br = gray[row + width + x + 1]!;
      const gx = -tl + tr - 2 * ml + 2 * mr - bl + br;
      const gy = -tl - 2 * tc - tr + bl + 2 * bc + br;
      if (Math.hypot(gx, gy) > threshold) edges[row + x] = 1;
    }
  }
  return edges;
}

/**
 * Mide automáticamente la fidelidad geométrica de un render IA frente a su captura 3D original
 * comparando aristas estructurales (coste 0, <100 ms en navegador).
 */
export async function computeFidelityScore(
  originalBlob: Blob,
  resultBlob: Blob,
  maxSide = 512,
): Promise<FidelityMetrics | null> {
  const [orig, res] = await Promise.all([decode(originalBlob), decode(resultBlob)]);
  try {
    const { width, height } = fitSide(orig.width, orig.height, maxSide);
    const c1 = canvasOf(width, height);
    const c2 = canvasOf(width, height);
    const ctx1 = c1.getContext('2d');
    const ctx2 = c2.getContext('2d');
    if (!ctx1 || !ctx2) return null;
    ctx1.drawImage(orig, 0, 0, width, height);
    ctx2.drawImage(res, 0, 0, width, height);
    const e1 = sobelBinary(ctx1.getImageData(0, 0, width, height).data, width, height, 34);
    const e2 = sobelBinary(ctx2.getImageData(0, 0, width, height).data, width, height, 24);
    return edgeRecallScore(e1, e2, width, height, 3);
  } finally {
    orig.close();
    res.close();
  }
}
