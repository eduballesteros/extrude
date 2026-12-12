/**
 * Exportación de lámina de presentación arquitectónica (A3 horizontal, 300 DPI: 3508 × 2480 px).
 *
 * Maqueta automáticamente 1 a 4 imágenes (comparativa 3D vs. Render o rejilla de 4 vistas /
 * estudio solar / propuestas materiales) con cabecera de proyecto, pies técnicos y descarga PNG.
 */
import { download } from './download';

export const SHEET_A3_WIDTH = 3508;
export const SHEET_A3_HEIGHT = 2480;

export interface SheetCell {
  x: number;
  y: number;
  width: number;
  height: number;
  captionY: number;
}

export interface SheetItem {
  blob: Blob;
  title: string;
  meta: string;
}

/** Calcula los rectángulos de 1 a 4 paneles sobre una lámina A3 horizontal. */
export function sheetGrid(
  count: number,
  sheetW = SHEET_A3_WIDTH,
  sheetH = SHEET_A3_HEIGHT,
): SheetCell[] {
  const n = Math.max(1, Math.min(4, Math.floor(count)));
  const marginX = Math.round(sheetW * 0.045);
  const headerH = Math.round(sheetH * 0.11);
  const footerH = Math.round(sheetH * 0.055);
  const gapX = Math.round(sheetW * 0.025);
  const gapY = Math.round(sheetH * 0.035);
  const captionH = Math.round(sheetH * 0.042);

  const areaW = sheetW - marginX * 2;
  const areaH = sheetH - headerH - footerH;

  const cols = n === 1 ? 1 : 2;
  const rows = n <= 2 ? 1 : 2;
  const cellW = Math.floor((areaW - gapX * (cols - 1)) / cols);
  const cellTotalH = Math.floor((areaH - gapY * (rows - 1)) / rows);
  const imgH = cellTotalH - captionH;

  const cells: SheetCell[] = [];
  for (let i = 0; i < n; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = marginX + col * (cellW + gapX);
    const y = headerH + row * (cellTotalH + gapY);
    cells.push({
      x,
      y,
      width: cellW,
      height: imgH,
      captionY: y + imgH + Math.round(captionH * 0.62),
    });
  }
  return cells;
}

/** Dibuja `bitmap` centrado conservando su proporción exacta (contain) dentro de `cell`. */
function drawContain(ctx: CanvasRenderingContext2D, bitmap: ImageBitmap, cell: SheetCell): void {
  const scale = Math.min(cell.width / bitmap.width, cell.height / bitmap.height);
  const w = Math.round(bitmap.width * scale);
  const h = Math.round(bitmap.height * scale);
  const ox = cell.x + Math.round((cell.width - w) / 2);
  const oy = cell.y + Math.round((cell.height - h) / 2);
  ctx.fillStyle = '#F0EFEA';
  ctx.fillRect(cell.x, cell.y, cell.width, cell.height);
  ctx.drawImage(bitmap, ox, oy, w, h);
  ctx.strokeStyle = '#D6D4CC';
  ctx.lineWidth = 2;
  ctx.strokeRect(cell.x, cell.y, cell.width, cell.height);
}

function safeSlug(text: string): string {
  return (
    text
      .replace(/\.[^.]+$/, '')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'proyecto'
  );
}

/** Compone y descarga la lámina A3 en PNG con hasta 4 imágenes. */
export async function exportPresentationSheet(
  projectName: string,
  subtitle: string,
  items: readonly SheetItem[],
): Promise<string> {
  const chosen = items.slice(0, 4);
  if (chosen.length === 0) throw new Error('No hay imágenes disponibles para montar la lámina.');

  const canvas = document.createElement('canvas');
  canvas.width = SHEET_A3_WIDTH;
  canvas.height = SHEET_A3_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No se pudo crear el lienzo para la lámina.');

  // Papel blanco cálido de estudio
  ctx.fillStyle = '#FAFAF8';
  ctx.fillRect(0, 0, SHEET_A3_WIDTH, SHEET_A3_HEIGHT);

  const marginX = Math.round(SHEET_A3_WIDTH * 0.045);
  const titleText = projectName.replace(/\.[^.]+$/, '');
  const today = new Date().toLocaleDateString('es-ES', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
  });

  // Cabecera
  ctx.fillStyle = '#18181B';
  ctx.font = '600 64px system-ui, -apple-system, Segoe UI, sans-serif';
  ctx.fillText(titleText, marginX, 130);

  ctx.fillStyle = '#52525B';
  ctx.font = '400 32px system-ui, -apple-system, Segoe UI, sans-serif';
  ctx.fillText(subtitle, marginX, 185);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#71717A';
  ctx.font = '400 28px ui-monospace, SFMono-Regular, Consolas, monospace';
  ctx.fillText(today, SHEET_A3_WIDTH - marginX, 130);
  ctx.textAlign = 'left';

  ctx.strokeStyle = '#D4D4D8';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(marginX, 220);
  ctx.lineTo(SHEET_A3_WIDTH - marginX, 220);
  ctx.stroke();

  // Paneles
  const cells = sheetGrid(chosen.length);
  const bitmaps = await Promise.all(chosen.map((item) => createImageBitmap(item.blob)));
  try {
    for (let i = 0; i < chosen.length; i++) {
      const cell = cells[i]!;
      const item = chosen[i]!;
      drawContain(ctx, bitmaps[i]!, cell);
      ctx.fillStyle = '#18181B';
      ctx.font = '600 30px system-ui, -apple-system, Segoe UI, sans-serif';
      ctx.fillText(item.title, cell.x, cell.captionY);
      ctx.textAlign = 'right';
      ctx.fillStyle = '#71717A';
      ctx.font = '400 24px ui-monospace, SFMono-Regular, Consolas, monospace';
      ctx.fillText(item.meta, cell.x + cell.width, cell.captionY);
      ctx.textAlign = 'left';
    }
  } finally {
    for (const bmp of bitmaps) bmp.close();
  }

  // Pie de lámina
  ctx.fillStyle = '#A1A1AA';
  ctx.font = '400 24px ui-monospace, SFMono-Regular, Consolas, monospace';
  ctx.fillText('Extrude · Lámina de presentación (A3)', marginX, SHEET_A3_HEIGHT - 48);

  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('No se pudo codificar la lámina PNG.'))),
      'image/png',
    ),
  );
  const stamp = new Date().toISOString().slice(0, 10);
  const filename = `${safeSlug(projectName)}_lamina_${stamp}.png`;
  download(blob, filename);
  return filename;
}
