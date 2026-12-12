import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadNavMode } from './navigation';

function storage(value: string | null): Pick<Storage, 'getItem'> {
  return { getItem: () => value };
}

describe('loadNavMode', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('usa AutoCAD por defecto y recuerda la órbita clásica', () => {
    vi.stubGlobal('localStorage', storage(null));
    expect(loadNavMode()).toBe('autocad');
    vi.stubGlobal('localStorage', storage('orbit'));
    expect(loadNavMode()).toBe('orbit');
    vi.stubGlobal('localStorage', storage('otra cosa'));
    expect(loadNavMode()).toBe('autocad');
  });

  it('sin almacenamiento disponible sigue funcionando', () => {
    vi.stubGlobal('localStorage', undefined);
    expect(loadNavMode()).toBe('autocad');
  });
});
