/** Vídeos persistentes por proyecto, separados de LibraryImage. */
import { VIDEOS, IMAGES_BY_PROJECT, transact } from '../views/storage';
import type { LibraryImage } from './images';

export interface LibraryVideo {
  id: string;
  project: string;
  createdAt: string;
  filename: string;
  kind: 'ai' | 'flight' | 'walkthrough';
  simulated: boolean;
  mime: string;
  bytes: number;
  description: string;
}
type StoredVideo = LibraryVideo & { blob: Blob };
export interface VideoStorage {
  list(project: string): Promise<StoredVideo[]>;
  put(video: StoredVideo): Promise<void>;
  remove(id: string): Promise<void>;
}
export const videoStorage: VideoStorage = {
  list: (project) =>
    transact(
      VIDEOS,
      'readonly',
      (store) => store.index(IMAGES_BY_PROJECT).getAll(project) as IDBRequest<StoredVideo[]>,
    ),
  put: async (video) => {
    await transact(VIDEOS, 'readwrite', (store) => store.put(video));
  },
  remove: async (id) => {
    await transact(VIDEOS, 'readwrite', (store) => store.delete(id));
  },
};
export function memoryVideoStorage(): VideoStorage {
  const records = new Map<string, StoredVideo>();
  return {
    list: (project) => Promise.resolve([...records.values()].filter((v) => v.project === project)),
    put: (video) => {
      records.set(video.id, video);
      return Promise.resolve();
    },
    remove: (id) => {
      records.delete(id);
      return Promise.resolve();
    },
  };
}
export class VideoLibrary {
  videos: StoredVideo[] = [];
  volatile = false;
  private project: string | null = null;
  private token = 0;
  private fallback = memoryVideoStorage();
  private listeners = new Set<() => void>();
  constructor(
    private storage: VideoStorage = videoStorage,
    private onProblem: (message: string) => void = () => {},
  ) {}
  on(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private changed(): void {
    for (const listener of this.listeners) listener();
  }
  async open(project: string | null): Promise<void> {
    if (this.project === project) return;
    this.project = project;
    const token = ++this.token;
    this.videos = [];
    this.changed();
    if (!project) return;
    try {
      const records = await this.storage.list(project);
      if (token !== this.token) return;
      this.videos = [...records, ...this.videos.filter((v) => !records.some((r) => r.id === v.id))];
      this.changed();
    } catch {
      if (token === this.token) this.problem();
    }
  }
  private problem(): void {
    this.volatile = true;
    this.storage = this.fallback;
    this.onProblem('No se pudieron guardar vídeos en el navegador. Descárgalos para conservarlos.');
  }
  async add(meta: Omit<LibraryVideo, 'createdAt' | 'bytes' | 'mime'>, blob: Blob): Promise<void> {
    const video = {
      ...meta,
      blob,
      mime: blob.type,
      bytes: blob.size,
      createdAt: new Date().toISOString(),
    };
    try {
      await this.storage.put(video);
    } catch {
      this.problem();
      await this.storage.put(video);
    }
    if (meta.project !== this.project) return;
    this.videos = [...this.videos.filter((v) => v.id !== video.id), video];
    this.changed();
  }
  async remove(id: string): Promise<void> {
    await this.storage.remove(id);
    this.videos = this.videos.filter((v) => v.id !== id);
    this.changed();
  }
  async removeAll(): Promise<void> {
    for (const video of [...this.videos]) await this.remove(video.id);
  }
}
/** Último render real por vista; en su ausencia, última captura. Respeta el orden elegido. */
export function walkthroughFrames(
  images: readonly LibraryImage[],
  viewIds: readonly string[],
): LibraryImage[] {
  return viewIds.flatMap((id) => {
    const candidates = images
      .filter((i) => i.viewId === id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const chosen =
      candidates.find((i) => i.kind === 'ai' && !i.simulated) ??
      candidates.find((i) => i.kind === 'capture');
    return chosen ? [chosen] : [];
  });
}
