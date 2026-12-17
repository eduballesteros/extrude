import { afterEach, expect, it, vi } from 'vitest';
import type { App } from '../app';
import type { Captures } from '../library/captures';
import { defaultState } from '../state';
import { createView } from '../views/viewState';
import { captureFrame, pickMime, recordWalkthrough } from './walkthrough';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('prefiere MP4 y cae a WebM según los codecs disponibles', () => {
  vi.stubGlobal('MediaRecorder', { isTypeSupported: (mime: string) => mime === 'video/mp4' });
  expect(pickMime()).toBe('video/mp4');
  vi.stubGlobal('MediaRecorder', {
    isTypeSupported: (mime: string) => mime === 'video/webm;codecs=vp8',
  });
  expect(pickMime()).toBe('video/webm;codecs=vp8');
});

it('reanuda, solicita un fotograma y pausa antes de calcular el siguiente', async () => {
  vi.useFakeTimers();
  const events: string[] = [];
  const recorder = {
    state: 'paused',
    resume: () => {
      events.push('resume');
      recorder.state = 'recording';
    },
    pause: () => {
      events.push('pause');
      recorder.state = 'paused';
    },
  };
  const track = { requestFrame: () => events.push('frame') };
  const pending = captureFrame(
    recorder as unknown as MediaRecorder,
    track as unknown as CanvasCaptureMediaStreamTrack,
    40,
  );
  expect(events).toEqual(['resume', 'frame']);
  await vi.runAllTimersAsync();
  await pending;
  expect(events).toEqual(['resume', 'frame', 'pause']);
});

function setup() {
  vi.useFakeTimers();
  let draws = 0;
  let captured = 0;
  const stop = vi.fn();
  const track = {
    requestFrame: () => {
      expect(draws).toBe(captured + 1);
      captured++;
    },
    stop,
  };
  const stream = { getVideoTracks: () => [track], getTracks: () => [track] };
  const captureStream = vi.fn(() => stream);
  const ctx = {
    save: vi.fn(),
    restore: vi.fn(),
    drawImage: () => {
      draws++;
    },
  };
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx, captureStream }) });
  class Recorder {
    static isTypeSupported(mime: string) {
      return mime === 'video/mp4';
    }
    state = 'inactive';
    ondataavailable?: (event: { data: Blob }) => void;
    onstop?: () => void;
    start() {
      this.state = 'recording';
    }
    pause() {
      this.state = 'paused';
    }
    resume() {
      this.state = 'recording';
    }
    stop() {
      this.state = 'inactive';
      this.ondataavailable?.({ data: new Blob(['mp4']) });
      this.onstop?.();
    }
  }
  vi.stubGlobal('MediaRecorder', Recorder);
  const previous = defaultState();
  const restore = vi.fn();
  const app = {
    snapshot: () => previous,
    hideHelpers: () => restore,
    prepareFrame: vi.fn(),
    renderer: { render: vi.fn(), domElement: { width: 1280, height: 720 } },
    scene: {},
    nav: { camera: {} },
    setState: vi.fn(),
  };
  const views = [
    createView(previous, 'A', { width: 1280, height: 720 }),
    createView(previous, 'B', { width: 1280, height: 720 }),
  ];
  const captures = { library: { images: [] } };
  return { app, previous, restore, views, captures, captureStream, stop, count: () => captured };
}

it('dibuja y captura todos los fotogramas, devuelve MP4 y libera recursos', async () => {
  const s = setup();
  const pending = recordWalkthrough(
    s.app as unknown as App,
    s.views,
    s.captures as unknown as Captures,
    {
      fps: 10,
      segmentSeconds: 1.2,
    },
  );
  await vi.runAllTimersAsync();
  const result = await pending;
  expect(s.captureStream).toHaveBeenCalledWith(0);
  expect(s.count()).toBe(20);
  expect(result.mime).toBe('video/mp4');
  expect(result.durationSeconds).toBe(2);
  expect(s.restore).toHaveBeenCalledOnce();
  expect(s.stop).toHaveBeenCalledOnce();
  expect(s.app.setState).toHaveBeenLastCalledWith(s.previous, false);
});

it('al cancelar restaura el visor y detiene las pistas', async () => {
  const s = setup();
  const pending = recordWalkthrough(
    s.app as unknown as App,
    s.views,
    s.captures as unknown as Captures,
    {
      signal: AbortSignal.abort(),
    },
  );
  await expect(pending).rejects.toThrow('cancelada');
  expect(s.restore).toHaveBeenCalledOnce();
  expect(s.stop).toHaveBeenCalledOnce();
});
