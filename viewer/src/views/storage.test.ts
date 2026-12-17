import { afterEach, expect, it, vi } from 'vitest';
import { openDatabase } from './storage';
afterEach(() => vi.unstubAllGlobals());

it.each([1, 2])('migra desde v%s sin recrear almacenes existentes', async (version) => {
  const names = new Set(version === 1 ? ['views'] : ['views', 'images']);
  const index = vi.fn();
  const create = vi.fn((name: string) => {
    names.add(name);
    return { createIndex: index };
  });
  const db = {
    objectStoreNames: { contains: (name: string) => names.has(name) },
    createObjectStore: create,
  };
  const request = { result: db, onupgradeneeded: () => {}, onsuccess: () => {} };
  const open = vi.fn(() => request);
  vi.stubGlobal('indexedDB', { open });
  const pending = openDatabase();
  request.onupgradeneeded();
  request.onsuccess();
  expect(await pending).toBe(db);
  expect(open).toHaveBeenCalledWith('extrude-viewer', 3);
  expect(create.mock.calls.map((call) => call[0])).toEqual(
    version === 1 ? ['videos', 'images'] : ['videos'],
  );
  expect(index).toHaveBeenCalledWith('project', 'project');
});
