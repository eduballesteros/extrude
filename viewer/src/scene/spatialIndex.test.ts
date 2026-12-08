import {
  BoxGeometry,
  Float32BufferAttribute,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  Raycaster,
  Vector3,
} from 'three';
import { expect, it, vi } from 'vitest';
import { describeHit, firstVisibleHit } from './picking';
import { prepareSpatialIndex } from './spatialIndex';

it.each([false, true])(
  'conserva impactos, caras, atributos y drawRange (sin índices: %s)',
  (nonIndexed) => {
    const geometry = new BoxGeometry(2, 2, 2, 20, 20, 20);
    const mesh = new Mesh(nonIndexed ? geometry.toNonIndexed() : geometry, new MeshBasicMaterial());
    mesh.userData = { layer: 'Copas', kind: 'vegetation', objects: { id: ['copa-1'] } };
    mesh.geometry.setAttribute(
      '_object_id',
      new Float32BufferAttribute(new Float32Array(mesh.geometry.getAttribute('position').count), 1),
    );
    const ray = new Raycaster(new Vector3(0.13, 0.17, 5), new Vector3(0, 0, -1));
    const index = mesh.geometry.index?.array.slice();
    const before = ray.intersectObject(mesh);
    prepareSpatialIndex(mesh);
    const after = ray.intersectObject(mesh);
    expect(describeHit(after[0]!).objectId).toBe('copa-1');
    expect(after).toEqual(before);
    expect(after.map(describeHit)).toEqual(before.map(describeHit));
    expect(mesh.geometry.index?.array).toEqual(index);
    expect(mesh.geometry.drawRange).toEqual({ start: 0, count: Infinity });
    mesh.geometry.setDrawRange(3, 60);
    expect(
      ray.intersectObject(mesh).every((hit) => hit.faceIndex! >= 1 && hit.faceIndex! < 21),
    ).toBe(true);
    expect(mesh.geometry.drawRange).toEqual({ start: 3, count: 60 });
  },
);

it('conserva instanceId y respeta capas ocultas con firstVisibleHit', () => {
  const root = new Group();
  const hidden = new Group();
  const front = new Mesh(new BoxGeometry(), new MeshBasicMaterial());
  hidden.add(front);
  hidden.visible = false;
  root.add(hidden);
  const instances = new InstancedMesh(new BoxGeometry(), new MeshBasicMaterial(), 2);
  instances.setMatrixAt(0, new Matrix4().makeTranslation(3, 0, -3));
  instances.setMatrixAt(1, new Matrix4().makeTranslation(0, 0, -3));
  root.add(instances);
  root.updateMatrixWorld(true);
  const ray = new Raycaster(new Vector3(0, 0, 5), new Vector3(0, 0, -1));
  const before = firstVisibleHit(ray.intersectObject(root, true));
  prepareSpatialIndex(root);
  const hit = firstVisibleHit(ray.intersectObject(root, true));
  expect(hit).toEqual(before);
  expect(hit?.object).toBe(instances);
  expect(hit?.instanceId).toBe(1);
});

it('descarta al menos el 90 % de las consultas de vértices en una malla densa', () => {
  const mesh = new Mesh(new PlaneGeometry(100, 100, 100, 100), new MeshBasicMaterial());
  const reads = vi.spyOn(mesh, 'getVertexPosition');
  const ray = new Raycaster(new Vector3(12.13, 17.17, 5), new Vector3(0, 0, -1));
  const before = ray.intersectObject(mesh);
  const full = reads.mock.calls.length;
  reads.mockClear();
  prepareSpatialIndex(mesh);
  expect(ray.intersectObject(mesh)).toEqual(before);
  expect(reads.mock.calls.length).toBeLessThan(full / 10);
});
