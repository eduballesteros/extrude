/**
 * Pase auxiliar de máscara binaria desde Three.js para edición selectiva de renders IA.
 *
 * Convención:
 * - BLANCO (#FFFFFF): región a modificar por la IA (un tipo de capa, una capa concreta o el cielo).
 * - NEGRO  (#000000): región a conservar intacta píxel a píxel respecto al render aprobado.
 */
import { Color, type Material, type Mesh, MeshBasicMaterial, type Scene } from 'three';
import type { LayerManager } from './layers';

export type MaskTarget =
  | { type: 'sky'; label: string }
  | { type: 'kind'; kind: string; label: string }
  | { type: 'layer'; name: string; label: string };

const KIND_LABELS: Readonly<Record<string, string>> = {
  building: 'Todos los edificios',
  facade_element: 'Ventanas y balcones',
  road: 'Viales y calles',
  vegetation: 'Vegetación y zonas verdes',
  water: 'Láminas de agua',
  site: 'Arbolado y mobiliario urbano',
  terrain: 'Terreno',
};

/** Construye la lista ordenada de zonas editables visibles en la vista. */
export function maskTargetsForView(
  layers: readonly { name: string; kind: string; visible: boolean }[],
): MaskTarget[] {
  const visible = layers.filter((l) => l.visible);
  const targets: MaskTarget[] = [{ type: 'sky', label: 'Cielo y fondo' }];
  const seenKinds = new Set<string>();
  for (const layer of visible) {
    const label = KIND_LABELS[layer.kind];
    if (label && !seenKinds.has(layer.kind)) {
      seenKinds.add(layer.kind);
      targets.push({ type: 'kind', kind: layer.kind, label });
    }
  }
  for (const layer of visible) {
    if (layer.kind === 'ignore') continue;
    const clean = layer.name
      .replace(/^[_\-\s.]+/, '')
      .replace(/[_]+/g, ' ')
      .trim();
    targets.push({
      type: 'layer',
      name: layer.name,
      label: `Capa: ${clean || layer.name}`,
    });
  }
  return targets;
}

/** Redacta la instrucción estricta de edición localizada para acompañar a `base_render` + `mask`. */
export function maskPromptInstruction(targetLabel: string, userEdit: string): string {
  const clean = userEdit.trim();
  return (
    `EDICIÓN SELECTIVA DE RENDER ARQUITECTÓNICO. Modifica ÚNICAMENTE la zona marcada en BLANCO ` +
    `en la máscara adjunta (${targetLabel}): ${clean}. ` +
    `CONSERVA INTACTO PÍXEL A PÍXEL todo lo que aparece en NEGRO en la máscara (mismos edificios, ` +
    `encuadre, perspectiva, materiales, luz, vegetación y personas del render aprobado).`
  );
}

/**
 * Renderiza una máscara binaria (blanco = objetivo, negro = resto) restaurando todos los
 * materiales y el fondo de la escena antes de devolver el resultado.
 */
export function withMaskMaterials<T>(
  scene: Scene,
  layers: LayerManager,
  target: MaskTarget,
  render: () => T,
): T {
  const savedMaterials = new Map<Mesh, Material | Material[]>();
  const white = new MeshBasicMaterial({ color: new Color('#FFFFFF'), toneMapped: false });
  const black = new MeshBasicMaterial({ color: new Color('#000000'), toneMapped: false });

  for (const info of layers.layers.values()) {
    const matches =
      (target.type === 'kind' && info.kind === target.kind) ||
      (target.type === 'layer' && info.name === target.name);
    const mat = matches ? white : black;
    for (const node of info.nodes) {
      node.traverse((obj) => {
        const mesh = obj as Mesh;
        if (!mesh.isMesh || !mesh.material) return;
        if (!savedMaterials.has(mesh)) savedMaterials.set(mesh, mesh.material);
        mesh.material = mat;
      });
    }
  }

  const savedBackground = scene.background;
  const savedEnvironment = scene.environment;
  scene.background = new Color(target.type === 'sky' ? '#FFFFFF' : '#000000');
  scene.environment = null;
  try {
    return render();
  } finally {
    scene.background = savedBackground;
    scene.environment = savedEnvironment;
    for (const [mesh, original] of savedMaterials) mesh.material = original;
    white.dispose();
    black.dispose();
  }
}
