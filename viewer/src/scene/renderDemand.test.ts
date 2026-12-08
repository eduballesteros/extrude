import { PerspectiveCamera } from 'three';
import { expect, it } from 'vitest';
import { RenderDemand } from './renderDemand';

it('dibuja al cargar, mover cámara, cambiar proyección o invalidar, y descansa después', () => {
  const demand = new RenderDemand();
  const camera = new PerspectiveCamera();
  expect(demand.consume(camera)).toBe(true);
  expect(demand.consume(camera)).toBe(false);
  camera.position.x = 2;
  expect(demand.consume(camera)).toBe(true);
  expect(demand.consume(camera)).toBe(false);
  camera.fov = 70;
  camera.updateProjectionMatrix();
  expect(demand.consume(camera)).toBe(true);
  expect(demand.consume(camera)).toBe(false);
  demand.invalidate();
  demand.invalidate();
  expect(demand.consume(camera)).toBe(true);
  expect(demand.consume(camera)).toBe(false);
});
