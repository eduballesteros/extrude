import { describe, expect, it } from 'vitest';
import { semanticColorLegend } from '../scene/semanticPass';
import { FIDELITY_SENTENCE, finalPrompt } from './generateDialog';
import { layerLegend, sceneContextSummary } from './layerLegend';

const layer = (name: string, kind: string, visible = true) => ({ name, kind, visible });

describe('leyenda de capas para la IA', () => {
  it('describe cada tipo visible, para cualquier proyecto y nombre de capa', () => {
    const legend = layerLegend([
      layer('_UNIFAMILIARES', 'building'),
      layer('RED_VIARIA', 'road'),
      layer('_LAGUNA', 'water'),
      layer('ZONAS_VERDES', 'vegetation'),
      layer('curvas', 'terrain'),
    ])!;
    expect(legend).toMatch(/^Leyenda de la imagen de referencia: los volúmenes son edificios/);
    expect(legend).toContain('(capas UNIFAMILIARES)');
    expect(legend).toContain('son viales');
    expect(legend).toContain('no muros ni edificios (capas RED VIARIA)');
    expect(legend).toContain('un estanque (capas LAGUNA)');
    expect(legend).toContain('parques y zonas verdes');
    expect(legend).toContain('terreno natural');
    expect(legend.endsWith('.')).toBe(true);
  });

  it('omite capas ocultas, de tipo desconocido o ignoradas', () => {
    const legend = layerLegend([
      layer('EDIFICIOS', 'building'),
      layer('VIALES', 'road', false),
      layer('MOBILIARIO', 'unknown'),
      layer('TEXTOS', 'ignore'),
    ])!;
    expect(legend).toContain('edificios');
    expect(legend).not.toContain('viales');
    expect(legend).not.toMatch(/MOBILIARIO|TEXTOS/);
    expect(layerLegend([layer('VIALES', 'road', false)])).toBeNull();
    expect(layerLegend([])).toBeNull();
  });

  it('incluye elementos de fachada y de entorno creados con IA', () => {
    const legend = layerLegend([layer('VENTANAS', 'facade_element'), layer('ENTORNO', 'site')])!;
    expect(legend).toContain('elementos de fachada');
    expect(legend).toContain('elementos de entorno');
  });

  it('resume hechos reales del modelo 3D (cámara, plantas/alturas y sol)', () => {
    const summary = sceneContextSummary({
      cameraType: 'perspective',
      cameraHeightM: 1.7,
      sunMode: 'datetime',
      sunIsoDate: '2026-06-21T17:30:00',
      buildingFloors: [3, 5, 4],
      buildingHeightsM: [9.5, 16.2, 12.0],
    })!;
    expect(summary).toContain('altura de peatón');
    expect(summary).toContain('de 3 a 5 plantas (10–16 m)');
    expect(summary).toContain('17:30');
  });

  it('genera la leyenda de colores del mapa semántico solo para capas visibles', () => {
    const sem = semanticColorLegend([
      { kind: 'building', visible: true },
      { kind: 'road', visible: true },
      { kind: 'water', visible: false },
    ])!;
    expect(sem).toContain('rojo = edificios');
    expect(sem).toContain('gris oscuro = viales');
    expect(sem).not.toContain('azul');
    expect(semanticColorLegend([{ kind: 'unknown', visible: true }])).toBeNull();
  });

  it('cita como mucho cuatro capas por tipo', () => {
    const many = ['A', 'B', 'C', 'D', 'E', 'F'].map((n) => layer(`EDIF_${n}`, 'building'));
    expect(layerLegend(many)).toContain('(capas EDIF A, EDIF B, EDIF C, EDIF D y 2 más)');
  });
});

describe('prompt que se envía', () => {
  it('prioriza la frase de fidelidad y el contexto/leyenda antes del texto artístico', () => {
    expect(finalPrompt('Render', true, 'Leyenda: x.', 'Datos: y.')).toBe(
      `${FIDELITY_SENTENCE}\n\nDatos: y.\n\nLeyenda: x.\n\nRender`,
    );
    expect(finalPrompt('Render', false, 'Leyenda: x.')).toBe('Leyenda: x.\n\nRender');
    expect(finalPrompt('Render', true)).toBe(`${FIDELITY_SENTENCE}\n\nRender`);
  });

  it('sin texto del usuario no se añade nada', () => {
    expect(finalPrompt('  ', true, 'Leyenda: x.')).toBe('');
  });
});
