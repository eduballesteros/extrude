import { describe, expect, it } from 'vitest';
import { sheetGrid } from '../export/sheet';
import { lerpVec3, smoothstep, walkthroughDurationS } from '../export/walkthrough';
import { edgeRecallScore, fidelityLevel } from '../library/bitmap';
import { isCaptureFresh, viewSignature } from '../library/captures';
import { maskPromptInstruction, maskTargetsForView } from '../scene/maskPass';
import { defaultState } from '../state';
import { createView } from '../views/viewState';
import { generationBatches, openingSelection } from './generateDialog';
import { applyVariantPrompt, MATERIAL_STUDY_VARIANTS, SOLAR_STUDY_VARIANTS } from './studyVariants';

const views = ['vista-1', 'vista-2', 'vista-3'];

describe('vistas de origen al abrir «Generar con IA»', () => {
  it('desde una vista concreta solo se envía esa, aunque antes se eligieran otras', () => {
    expect(openingSelection(['vista-1'], views, 'vista-2', 'edit')).toEqual(['vista-2']);
    expect(openingSelection(['vista-1', 'vista-3'], views, 'vista-1', 'edit')).toEqual(['vista-1']);
  });

  it('desde el menú de la biblioteca se conserva la selección anterior', () => {
    expect(openingSelection(['vista-1', 'vista-3'], views, undefined, 'edit')).toEqual([
      'vista-1',
      'vista-3',
    ]);
  });

  it('con una generación en revisión o en curso no se cambia lo revisado', () => {
    expect(openingSelection(['vista-1'], views, 'vista-2', 'review')).toEqual(['vista-1']);
    expect(openingSelection(['vista-1'], views, 'vista-2', 'running')).toEqual(['vista-1']);
  });

  it('descarta vistas borradas y, si no queda ninguna, usa la primera', () => {
    expect(openingSelection(['borrada'], views, undefined, 'edit')).toEqual(['vista-1']);
    expect(openingSelection([], views, 'borrada', 'edit')).toEqual(['vista-1']);
    expect(openingSelection([], [], undefined, 'edit')).toEqual([]);
  });
});

describe('solicitudes con varias vistas', () => {
  it('una imagen por vista: cada vista va sola, con el mismo prompt', () => {
    expect(generationBatches(['a', 'b', 'c', 'd'], true)).toEqual([['a'], ['b'], ['c'], ['d']]);
  });

  it('sin «una por vista» todas van juntas como referencias de una sola imagen', () => {
    expect(generationBatches(['a', 'b'], false)).toEqual([['a', 'b']]);
  });

  it('una sola vista es una sola solicitud en ambos modos', () => {
    expect(generationBatches(['a'], true)).toEqual([['a']]);
    expect(generationBatches(['a'], false)).toEqual([['a']]);
    expect(generationBatches([], true)).toEqual([]);
  });
});

describe('vigencia de capturas de origen', () => {
  it('invalida la captura cuando cambia la revisión del modelo o el estado de la vista', () => {
    const view = createView(defaultState(), 'Vista 1', { width: 1920, height: 1080 });
    const fresh = { modelRevision: 'mat-001', viewSignature: viewSignature(view) };
    expect(isCaptureFresh(fresh, 'mat-001', view)).toBe(true);
    expect(isCaptureFresh(fresh, 'mat-002', view)).toBe(false);
    const moved = {
      ...view,
      sun: { ...view.sun, elevationDeg: view.sun.elevationDeg + 15 },
    };
    expect(isCaptureFresh(fresh, 'mat-001', moved)).toBe(false);
  });
});

describe('indicador automático de fidelidad geométrica', () => {
  it('detecta alineación alta cuando las aristas 3D coinciden dentro de la tolerancia', () => {
    const w = 12;
    const h = 12;
    const orig = new Uint8Array(w * h);
    const res = new Uint8Array(w * h);
    for (let x = 2; x <= 9; x++) {
      orig[4 * w + x] = 1;
      res[5 * w + x] = 1; // desplazada 1 px (dentro de tolerancia ±3 px)
    }
    // Aristas extra en el render IA (ventanas/texturas) no penalizan la fidelidad 3D
    res[9 * w + 3] = 1;
    res[9 * w + 4] = 1;
    const m = edgeRecallScore(orig, res, w, h, 3);
    expect(m.score).toBe(100);
    expect(m.level).toBe('high');
  });

  it('marca revisar cuando faltan las aristas estructurales del modelo 3D', () => {
    const w = 20;
    const h = 20;
    const orig = new Uint8Array(w * h);
    const res = new Uint8Array(w * h);
    for (let x = 2; x <= 12; x++) orig[3 * w + x] = 1;
    // El render no tiene nada cerca de y = 3
    for (let x = 2; x <= 12; x++) res[15 * w + x] = 1;
    const m = edgeRecallScore(orig, res, w, h, 3);
    expect(m.score).toBe(0);
    expect(m.level).toBe('low');
    expect(fidelityLevel(60)).toBe('medium');
  });
});

describe('estudios de variantes en 1 clic y lámina A3', () => {
  it('define 4 horas solares y 3 propuestas materiales con combinación limpia de prompt', () => {
    expect(SOLAR_STUDY_VARIANTS).toHaveLength(4);
    expect(MATERIAL_STUDY_VARIANTS).toHaveLength(3);
    expect(applyVariantPrompt('', SOLAR_STUDY_VARIANTS[2]!.promptSuffix)).toContain(
      'Atardecer'.toLowerCase(),
    );
    expect(applyVariantPrompt('Barrio mediterráneo', 'luz de tarde')).toBe(
      'Barrio mediterráneo. Luz de tarde.',
    );
  });

  it('calcula rejillas válidas y sin solapes para 1, 2 y 4 paneles en lámina A3', () => {
    for (const n of [1, 2, 3, 4]) {
      const cells = sheetGrid(n);
      expect(cells).toHaveLength(n);
      for (const c of cells) {
        expect(c.width).toBeGreaterThan(500);
        expect(c.height).toBeGreaterThan(400);
        expect(c.captionY).toBeGreaterThan(c.y + c.height);
      }
    }
    const pair = sheetGrid(2);
    expect(pair[1]!.x).toBeGreaterThan(pair[0]!.x + pair[0]!.width);
  });

  it('interpola suavemente el recorrido 3D y estima su duración', () => {
    expect(smoothstep(0)).toBe(0);
    expect(smoothstep(0.5)).toBe(0.5);
    expect(smoothstep(1)).toBe(1);
    expect(lerpVec3([0, 10, 0], [10, 20, -10], 0.5)).toEqual([5, 15, -5]);
    expect(walkthroughDurationS(3, 2, 3.0, 2.0)).toBe(10.8);
    expect(walkthroughDurationS(0, 0)).toBe(0);
  });

  it('construye objetivos de máscara 3D (cielo, tipos y capas) e instrucción estricta', () => {
    const targets = maskTargetsForView([
      { name: '_EDIF_NORTE', kind: 'building', visible: true },
      { name: 'VIALES', kind: 'road', visible: true },
      { name: 'OCULTA', kind: 'water', visible: false },
    ]);
    expect(targets[0]).toEqual({ type: 'sky', label: 'Cielo y fondo' });
    expect(targets.some((t) => t.type === 'kind' && t.kind === 'building')).toBe(true);
    expect(targets.some((t) => t.type === 'layer' && t.name === '_EDIF_NORTE')).toBe(true);
    expect(targets.some((t) => t.type === 'layer' && t.name === 'OCULTA')).toBe(false);
    const prompt = maskPromptInstruction('Todos los edificios', 'piedra caliza clara');
    expect(prompt).toContain('BLANCO');
    expect(prompt).toContain('NEGRO');
    expect(prompt).toContain('piedra caliza clara');
  });
});
