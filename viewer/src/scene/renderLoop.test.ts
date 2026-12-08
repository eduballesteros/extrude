import { PerspectiveCamera, Vector3 } from 'three';
import { expect, it, vi } from 'vitest';
import { App } from '../app';
import { defaultState } from '../state';
import { RenderDemand } from './renderDemand';

/** Escena sin WebGL: se cuenta el trabajo real que pide el bucle de App. */
function harness() {
  const camera = new PerspectiveCamera();
  const demand = new RenderDemand();
  const host = {
    lastFrame: 0,
    model: {},
    state: defaultState(),
    animation: { playing: false, hoursPerSecond: 1 },
    nav: { camera, update: vi.fn(), orbit: { target: new Vector3() }, distance: 100 },
    demand,
    shadowsDirty: true,
    lighting: { update: vi.fn(() => false), fitShadows: vi.fn() },
    lights: { update: vi.fn() },
    container: { clientWidth: 800, clientHeight: 600 },
    measure: { update: vi.fn() },
    renderer: { render: vi.fn(), shadowMap: { needsUpdate: false } },
    scene: {},
    drawLoupe: vi.fn(),
    stats: { update: vi.fn() },
    emit: vi.fn(() => demand.invalidate()),
    setHours: vi.fn(() => demand.invalidate()),
  };
  const frame = (now: number) =>
    (App.prototype as unknown as { frame: (this: typeof host, now: number) => void }).frame.call(
      host,
      now,
    );
  return { host, frame };
}

it('no dibuja ni recalcula sombras en reposo; cámara, estado y cielo despiertan el visor', () => {
  const { host, frame } = harness();
  frame(10);
  for (let i = 1; i <= 120; i++) frame(10 + i * 16);
  expect(host.renderer.render).toHaveBeenCalledTimes(1);
  expect(host.lighting.fitShadows).toHaveBeenCalledTimes(1);
  host.nav.camera.position.x = 2;
  frame(2000);
  expect(host.renderer.render).toHaveBeenCalledTimes(2);
  host.demand.invalidate();
  frame(2016);
  expect(host.renderer.render).toHaveBeenCalledTimes(3);
  host.lighting.update.mockReturnValueOnce(true);
  frame(2032);
  expect(host.renderer.render).toHaveBeenCalledTimes(4);
  frame(2048);
  expect(host.renderer.render).toHaveBeenCalledTimes(4);
});

it('el sol animado sigue dibujándose mientras reproduce y descansa al pausar', () => {
  const { host, frame } = harness();
  host.state.sun.mode = 'datetime';
  host.animation.playing = true;
  frame(10);
  frame(26);
  expect(host.renderer.render).toHaveBeenCalledTimes(2);
  expect(host.setHours).toHaveBeenCalledTimes(2);
  host.animation.playing = false;
  frame(42);
  expect(host.renderer.render).toHaveBeenCalledTimes(2);
});
