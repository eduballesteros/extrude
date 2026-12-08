import {
  Box3,
  type BufferGeometry,
  type Intersection,
  Matrix4,
  Mesh,
  type Object3D,
  Ray,
  type Raycaster,
  Vector3,
} from 'three';

const TRIANGLES_PER_LEAF = 32;
interface Node {
  box: Box3;
  start: number;
  count: number;
  left?: Node;
  right?: Node;
}
const trees = new WeakMap<BufferGeometry, Node>();
// Se conserva el método para invocarlo con el Mesh original mediante call.
// eslint-disable-next-line @typescript-eslint/unbound-method
const nativeRaycast = Mesh.prototype.raycast;

/** BVH de rangos contiguos: conserva índices, atributos, grupos y orden de las caras. */
export function prepareSpatialIndex(root: Object3D): void {
  root.traverse((object) => {
    const mesh = object as Mesh;
    if (!mesh.isMesh || trees.has(mesh.geometry)) return;
    const geometry = mesh.geometry;
    const position = geometry.getAttribute('position');
    if (!position || geometry.morphAttributes.position?.length) return;
    const index = geometry.index;
    const count = index?.count ?? position.count;
    const point = new Vector3();
    const build = (start: number, count: number): Node => {
      const box = new Box3();
      if (count <= TRIANGLES_PER_LEAF * 3) {
        for (let i = start; i < start + count; i++) {
          point.fromBufferAttribute(position, index ? index.getX(i) : i);
          box.expandByPoint(point);
        }
        return { box, start, count };
      }
      const half = Math.floor(count / 6) * 3;
      const left = build(start, half);
      const right = build(start + half, count - half);
      return { box: box.union(left.box).union(right.box), start, count, left, right };
    };
    trees.set(geometry, build(0, Math.floor(count / 3) * 3));
    geometry.addEventListener('dispose', () => trees.delete(geometry));
  });
}

/** También acelera el Mesh auxiliar que usa InstancedMesh al consultar cada copia. */
Mesh.prototype.raycast = function (
  this: Mesh<BufferGeometry>,
  raycaster: Raycaster,
  hits: Intersection[],
): void {
  const tree = trees.get(this.geometry);
  if (!tree) {
    nativeRaycast.call(this, raycaster, hits);
    return;
  }
  const ray = new Ray()
    .copy(raycaster.ray)
    .applyMatrix4(new Matrix4().copy(this.matrixWorld).invert());
  const range = { ...this.geometry.drawRange };
  const end = range.start + range.count;
  const visit = (node: Node): void => {
    if (node.start >= end || node.start + node.count <= range.start || !ray.intersectsBox(node.box))
      return;
    if (node.left && node.right) {
      visit(node.left);
      visit(node.right);
    } else {
      const start = Math.max(range.start, node.start);
      this.geometry.setDrawRange(start, Math.min(end, node.start + node.count) - start);
      nativeRaycast.call(this, raycaster, hits);
    }
  };
  try {
    visit(tree);
  } finally {
    this.geometry.setDrawRange(range.start, range.count);
  }
};
