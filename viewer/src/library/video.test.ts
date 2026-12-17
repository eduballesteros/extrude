import { afterEach, describe, expect, it, vi } from 'vitest';
import { estimateCost, VideoGenClient, type VideoProviderInfo } from './video';

const provider = (usdPerSecond?: number): VideoProviderInfo => ({
  id: 'gemini-omni',
  name: 'Google Gemini Omni (vídeo)',
  models: ['gemini-omni-1.2-flash'],
  simulated: false,
  available: true,
  reason: null,
  ...(usdPerSecond === undefined ? {} : { pricing: { resolution: '720p', usdPerSecond } }),
});

describe('estimateCost', () => {
  it('multiplica los segundos por el precio orientativo y redondea a céntimos', () => {
    expect(estimateCost(provider(0.07), 32)).toBe(2.24);
    expect(estimateCost(provider(0.023), 10)).toBe(0.23);
  });

  it('el simulado no cuesta nada y un servidor sin precios no inventa una cifra', () => {
    expect(estimateCost(provider(0), 40)).toBe(0);
    expect(estimateCost(provider(), 40)).toBeNull();
    expect(estimateCost(undefined, 40)).toBeNull();
  });
});

afterEach(() => vi.unstubAllGlobals());
it('el presupuesto usa la resolución elegida y el simulado siempre cuesta cero', () => {
  const p = provider(0.07);
  p.pricing!.usdPerSecondByResolution = { '360p': 0.023, '1080p': 0.104 };
  expect(estimateCost(p, 40, '360p')).toBe(0.92);
  expect(estimateCost(p, 40, '1080p')).toBe(4.16);
  expect(estimateCost(p, 40, 'missing')).toBeNull();
  expect(estimateCost({ ...p, simulated: true }, 40, '360p')).toBe(0);
});
it('envía referencias, borrador y audio una vez, con el mismo requestId', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ id: 'job', state: 'done', result: { file: '/video.mp4' } })),
    )
    .mockResolvedValueOnce(new Response(new Blob(['mp4'])));
  vi.stubGlobal('fetch', fetch);
  const request = {
    provider: 'simulated',
    model: 'test',
    prompt: '',
    startFrame: { data: 'frame' },
    durationSeconds: 4 as const,
    references: [{ data: 'ref' }],
    resolution: '360p',
    audio: 'silent' as const,
    requestId: 'request-123',
  };
  await new VideoGenClient('http://localhost:9000').generate(request);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(JSON.parse((fetch.mock.calls[0]![1] as RequestInit).body as string)).toEqual(request);
});
