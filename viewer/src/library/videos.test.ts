import { describe, expect, it, vi } from 'vitest';
import { ImageLibrary, memoryStorage } from './images';
import type { LibraryImage } from './images';
import { VideoLibrary, memoryVideoStorage, walkthroughFrames } from './videos';

const meta = (id = 'one', project = 'project') => ({
  id,
  project,
  filename: 'video.mp4',
  kind: 'ai' as const,
  simulated: true,
  description: 'Prueba',
});
const blob = new Blob(['mp4'], { type: 'video/mp4' });

describe('biblioteca de vídeos', () => {
  it('conserva blobs, aísla proyectos y no duplica el mismo trabajo', async () => {
    const storage = memoryVideoStorage();
    const library = new VideoLibrary(storage);
    const changed = vi.fn();
    library.on(changed);
    await library.open('project');
    await library.add(meta(), blob);
    await library.add(meta(), blob);
    expect(library.videos).toHaveLength(1);
    expect(library.videos[0]!.blob).toBe(blob);
    expect(library.videos[0]!.bytes).toBe(3);
    expect(changed).toHaveBeenCalled();
    await library.open('other');
    expect(library.videos).toEqual([]);
    await library.add(meta('two', 'project'), blob);
    expect(library.videos).toEqual([]);
    const reloaded = new VideoLibrary(storage);
    await reloaded.open('project');
    expect(reloaded.videos.map((v) => v.id)).toEqual(['one', 'two']);
    await reloaded.remove('one');
    await reloaded.removeAll();
    expect(await storage.list('project')).toEqual([]);
  });
  it('avisa del fallo de persistencia y permite descargar y borrar en memoria', async () => {
    const notify = vi.fn();
    const library = new VideoLibrary(
      { ...memoryVideoStorage(), put: () => Promise.reject(new Error('quota')) },
      notify,
    );
    await library.open('project');
    await library.add(meta(), blob);
    expect(library.volatile).toBe(true);
    expect(notify).toHaveBeenCalled();
    expect(library.videos[0]!.blob).toBe(blob);
    await library.remove('one');
    expect(library.videos).toEqual([]);
  });
  it('vaciar imágenes también vacía vídeos sin mezclar sus tipos', async () => {
    const images = new ImageLibrary(memoryStorage());
    await images.open('project');
    await images.videos.add(meta(), blob);
    expect(images.images).toEqual([]);
    await images.removeAll();
    expect(images.videos.videos).toEqual([]);
  });
  it('una carga antigua no cambia el proyecto activo', async () => {
    let resolve!: (value: []) => void;
    const storage = {
      ...memoryVideoStorage(),
      list: vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise<[]>((r) => {
              resolve = r;
            }),
        )
        .mockResolvedValue([]),
    };
    const library = new VideoLibrary(storage);
    const old = library.open('old');
    await library.open('project');
    await library.add(meta(), blob);
    resolve([]);
    await old;
    expect(library.videos[0]!.id).toBe('one');
  });
});

it('elige el último render real o la última captura respetando el orden elegido', () => {
  const image = (
    id: string,
    viewId: string,
    kind: LibraryImage['kind'],
    date: string,
    simulated = false,
  ) => ({ id, viewId, kind, createdAt: date, simulated }) as LibraryImage;
  const images = [
    image('old', 'a', 'ai', '2026-01'),
    image('new', 'a', 'ai', '2026-02'),
    image('sim', 'a', 'ai', '2026-04', true),
    image('capture', 'a', 'capture', '2026-05'),
    image('b-old', 'b', 'capture', '2026-01'),
    image('b-new', 'b', 'capture', '2026-02'),
    image('photo', 'c', 'photo', '2026-03'),
  ];
  expect(walkthroughFrames(images, ['b', 'a', 'c', 'missing']).map((i) => i.id)).toEqual([
    'b-new',
    'new',
  ]);
});
