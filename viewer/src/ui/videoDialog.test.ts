import { afterEach, expect, it, vi } from 'vitest';
import type { LibraryImage } from '../library/images';
import { ImageLibrary, memoryStorage } from '../library/images';
import {
  VideoGenError,
  type VideoGenClient,
  type VideoProviders,
  type VideoRequest,
} from '../library/video';
import type { LibraryActions } from './imageLibrary';
import { VideoDialog } from './videoDialog';

class Element {
  children: (Element | string)[] = [];
  checked = false;
  disabled = false;
  hidden = false;
  value = '';
  textContent = '';
  events = new Map<string, () => void>();
  classList = { toggle: vi.fn() };
  constructor(
    readonly tag: string,
    props: Record<string, unknown> = {},
    ...children: unknown[]
  ) {
    Object.assign(this, props);
    this.append(...children);
  }
  append(...children: unknown[]) {
    this.children.push(
      ...(children.filter((c) => c != null && c !== false) as (Element | string)[]),
    );
  }
  replaceChildren(...children: unknown[]) {
    this.children = [];
    this.append(...children);
  }
  addEventListener(event: string, listener: () => void) {
    this.events.set(event, listener);
  }
  setAttribute() {}
  querySelector() {
    return null;
  }
  all(): Element[] {
    return [this, ...this.children.flatMap((c) => (typeof c === 'string' ? [] : c.all()))];
  }
  text(): string {
    return (
      this.textContent + this.children.map((c) => (typeof c === 'string' ? c : c.text())).join(' ')
    );
  }
  change(checked: boolean) {
    this.checked = checked;
    this.events.get('change')?.();
  }
}
vi.mock('./dom', () => ({
  h: (tag: string, props: Record<string, unknown>, ...children: unknown[]) =>
    new Element(tag, props, ...children),
  icon: () => new Element('icon'),
  button: (props: { label?: string; onClick?: () => void }) => {
    const node = new Element('button', { textContent: props.label });
    if (props.onClick) node.addEventListener('click', props.onClick);
    return node;
  },
}));
vi.mock('./imageLibrary', () => ({ importPhotosButton: () => new Element('button') }));
vi.mock('../library/bitmap', () => ({
  referenceImage: (blob: Blob) => Promise.resolve({ blob }),
  videoFrame: (blob: Blob) => Promise.resolve(blob),
  blobToBase64: () => Promise.resolve('base64-image'),
}));
vi.mock('../export/walkthrough', () => ({
  recordWalkthrough: () =>
    Promise.resolve({
      blob: new Blob(['walk'], { type: 'video/mp4' }),
      mime: 'video/mp4',
      width: 1280,
      height: 720,
      durationSeconds: 4,
    }),
  walkthroughDurationS: () => 4,
}));
afterEach(() => vi.unstubAllGlobals());

const info: VideoProviders = {
  providers: [
    {
      id: 'simulated',
      name: 'Prueba',
      models: ['test'],
      simulated: true,
      available: true,
      reason: null,
    },
  ],
  limits: { maxPromptChars: 2000, maxFrames: 6, maxFrameBytes: 12000000, maxVideoBytes: 120000000 },
  durations: [4, 6],
  defaultDuration: 6,
  aspectRatios: ['16:9'],
  fidelityNote: 'Revisa la arquitectura',
};
interface State {
  useReferences: boolean;
  referenceIds: string[];
  draft: boolean;
  audio: 'silent' | 'ambient';
  keyframes: string[];
  selectedViews: string[];
  startId: string;
  phase: string;
  info: VideoProviders;
  provider: string;
  model: string;
  tab: string;
  fidelityOptions(): HTMLElement;
  renderDroneEdit(tabs: HTMLElement): void;
  runAi(): Promise<void>;
  runDrone(): Promise<void>;
  runWalkthrough(): Promise<void>;
}
async function setup() {
  vi.stubGlobal('document', { addEventListener: vi.fn(), body: { append: vi.fn() } });
  const library = new ImageLibrary(memoryStorage());
  await library.open('project');
  const image = (id: string, kind: LibraryImage['kind'] = 'capture', viewId = id) =>
    ({
      id,
      kind,
      viewId,
      viewName: id,
      project: 'project',
      createdAt: id,
      width: 64,
      height: 36,
      filename: id,
      thumbnail: '',
    }) as LibraryImage;
  library.images = [
    image('a'),
    image('b', 'ai'),
    image('c'),
    image('d'),
    image('e'),
    image('photo', 'photo'),
  ];
  const blob = new Blob(['mp4'], { type: 'video/mp4' });
  const generate = vi.fn<(request: VideoRequest) => Promise<unknown>>().mockResolvedValue({
    job: { id: 'job', model: 'test', result: { simulated: true, durationSeconds: 4 } },
    blob,
  });
  const file = vi.fn().mockResolvedValue(blob);
  const client = { providers: () => Promise.resolve(info), generate, file };
  const actions = {
    viewer: { visible: false },
    ctx: {
      captures: { library, project: 'project', blob: () => Promise.resolve(blob) },
      views: {
        views: [
          { id: 'a', name: 'A' },
          { id: 'b', name: 'B' },
        ],
      },
      app: { notify: vi.fn() },
    },
  };
  const dialog = new VideoDialog(
    actions as unknown as LibraryActions,
    client as unknown as VideoGenClient,
  );
  const state = dialog as unknown as State;
  state.info = info;
  state.provider = 'simulated';
  state.model = 'test';
  state.startId = 'a';
  return { dialog, state, library, generate };
}

it('las referencias empiezan apagadas, solo admiten renders/capturas y limitan la selección a cuatro', async () => {
  const { state } = await setup();
  expect(state.useReferences).toBe(false);
  let options = state.fidelityOptions() as unknown as Element;
  const toggle = options
    .all()
    .find((n) => n.tag === 'label' && n.text().includes('Añadir referencias'))!;
  toggle
    .all()
    .find((n) => n.tag === 'input')!
    .change(true);
  options = state.fidelityOptions() as unknown as Element;
  expect(options.text()).not.toContain('photo');
  expect(options.text()).toContain('Google no confirma');
  const inputs = options
    .all()
    .filter((n) => n.tag === 'input')
    .slice(2);
  for (const input of inputs.slice(0, 4)) input.change(true);
  options = state.fidelityOptions() as unknown as Element;
  expect(state.referenceIds).toHaveLength(4);
  expect(
    options
      .all()
      .filter((n) => n.tag === 'input')
      .at(-1)!.disabled,
  ).toBe(true);
});

it('envía opciones elegidas y conserva el vídeo aunque se cierre el diálogo', async () => {
  const { dialog, state, library, generate } = await setup();
  state.useReferences = true;
  state.referenceIds = ['b'];
  state.draft = true;
  state.audio = 'silent';
  await state.runAi();
  expect(generate.mock.calls[0]![0]).toMatchObject({
    resolution: '360p',
    audio: 'silent',
    references: [{ data: 'base64-image' }],
  });
  expect(state.phase).toBe('done');
  dialog.close();
  expect(library.videos.videos).toHaveLength(1);
  expect(library.videos.videos[0]).toMatchObject({ id: 'job', kind: 'ai', simulated: true });
});

it('rellena los fotogramas híbridos con el orden elegido de vistas', async () => {
  const { dialog, state } = await setup();
  state.selectedViews = ['b', 'a'];
  state.tab = 'drone';
  state.renderDroneEdit(new Element('div') as unknown as HTMLElement);
  const root = dialog.element as unknown as Element;
  root
    .all()
    .find((n) => n.tag === 'button' && n.textContent === 'Usar vistas del recorrido')!
    .events.get('click')!();
  expect(state.keyframes).toEqual(['b', 'a']);
});

it('guarda todos los tramos cuando el vuelo no se puede unir, sin duplicar el primero', async () => {
  const { state, library, generate } = await setup();
  state.keyframes = ['a', 'b'];
  state.tab = 'drone';
  generate.mockResolvedValue({
    job: {
      id: 'flight',
      model: 'test',
      result: { joined: false, simulated: true, segmentFiles: ['/one', '/two'] },
    },
    blob: new Blob(['mp4'], { type: 'video/mp4' }),
  });
  await state.runDrone();
  expect(library.videos.videos.map((v) => v.id)).toEqual(['/one', '/two']);
  expect(library.videos.videos.every((v) => v.kind === 'flight')).toBe(true);
});

it('guarda los tramos pagados de un vuelo fallido sin repetir la generación', async () => {
  const { state, library, generate } = await setup();
  state.keyframes = ['a', 'b'];
  state.tab = 'drone';
  generate.mockRejectedValue(
    new VideoGenError('Falló el segundo tramo', 'Descarga el primero', 'provider', true, [
      '/first',
    ]),
  );
  await state.runDrone();
  expect(library.videos.videos.map((v) => v.id)).toEqual(['/first']);
  expect(generate).toHaveBeenCalledOnce();
});

it('guarda el recorrido local con extensión MP4 cuando el grabador lo admite', async () => {
  const { state, library } = await setup();
  state.selectedViews = ['a', 'b'];
  state.tab = 'walkthrough';
  await state.runWalkthrough();
  expect(library.videos.videos).toHaveLength(1);
  expect(library.videos.videos[0]!.kind).toBe('walkthrough');
  expect(library.videos.videos[0]!.filename).toMatch(/\.mp4$/);
});
