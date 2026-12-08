import { describe, expect, it } from 'vitest';
import type { SupportLayer } from '../project/review';
import { supportHint } from './projectReview';

function support(overrides: Partial<SupportLayer> = {}): SupportLayer {
  return {
    layer: 'VEGETACION',
    kind: 'tree',
    baseMode: 'auto',
    objects: 10,
    checked: 10,
    floating: 0,
    buried: 0,
    partialGap: 0,
    intersecting: 0,
    partiallyBuried: 0,
    extrapolated: 0,
    foundations: 0,
    highFoundations: 0,
    maxFoundationM: 0,
    provisionalHeights: 0,
    canRepair: false,
    recommended: false,
    note: 'Se apoya en el terreno.',
    ...overrides,
  };
}

describe('supportHint', () => {
  it('explica por qué no se puede marcar una capa que ya se apoya sola', () => {
    const hint = supportHint(support({ extrapolated: 18, partialGap: 2 }));
    expect(hint).toContain('Ya usa el apoyo automático');
    expect(hint).toContain('18 objetos salen del terreno');
    expect(hint).toContain('amplía la topografía');
    expect(hint).toContain('2 con contacto parcial');
  });

  it('usa el singular con un solo objeto fuera del terreno', () => {
    expect(supportHint(support({ extrapolated: 1 }))).toContain('1 objeto sale del terreno');
  });

  it('propone el apoyo cuando se puede reparar', () => {
    const hint = supportHint(support({ baseMode: 'fixed', canRepair: true, recommended: true }));
    expect(hint).toContain('Propuesta');
  });

  it('sin terreno válido muestra la nota del servidor', () => {
    const note = 'No hay terreno utilizable en el proyecto: no se puede apoyar ni comprobar.';
    expect(supportHint(support({ baseMode: 'fixed', floating: 3, note }))).toBe(note);
  });
});
