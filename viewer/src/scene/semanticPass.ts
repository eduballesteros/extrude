/**
 * Pase auxiliar de segmentación semántica por tipo de capa desde Three.js.
 *
 * Renderiza la misma vista con colores planos de alto contraste (sin luz ni sombras) para que
 * Gemini u otros generadores distingan inequívocamente píxel a píxel qué es edificio, calle,
 * vegetación, agua, terreno, fachada o mobiliario urbano.
 */
import { Color, type Material, type Mesh, MeshBasicMaterial, type Scene } from 'three';
import type { LayerManager } from './layers';

export interface SemanticCategory {
  hex: string;
  label: string;
  description: string;
}

export const SEMANTIC_PALETTE: Readonly<Record<string, SemanticCategory>> = {
  building: { hex: '#E53935', label: 'rojo', description: 'edificios' },
  facade_element: {
    hex: '#00ACC1',
    label: 'cian',
    description: 'ventanas, carpinterías y balcones modelados',
  },
  road: { hex: '#424242', label: 'gris oscuro', description: 'viales y calles (no muros)' },
  vegetation: { hex: '#43A047', label: 'verde', description: 'parques y zonas verdes' },
  water: { hex: '#1E88E5', label: 'azul', description: 'láminas de agua' },
  site: { hex: '#8E24AA', label: 'morado', description: 'arbolado y mobiliario urbano' },
  terrain: { hex: '#D7CCC8', label: 'arena', description: 'terreno natural' },
};

const PALETTE_ORDER = Object.keys(SEMANTIC_PALETTE);
const NEUTRAL_COLOR = '#B0BEC5';

/** Leyenda exacta de colores planos del mapa semántico para las capas visibles de la vista. */
export function semanticColorLegend(
  layers: readonly { kind: string; visible: boolean }[],
): string | null {
  const present = new Set(layers.filter((l) => l.visible).map((l) => l.kind));
  const parts: string[] = [];
  for (const kind of PALETTE_ORDER) {
    if (!present.has(kind)) continue;
    const entry = SEMANTIC_PALETTE[kind]!;
    parts.push(`${entry.label} = ${entry.description}`);
  }
  if (parts.length === 0) return null;
  return (
    'Mapa semántico adjunto (colores planos solo como guía estructural píxel a píxel, ' +
    `no copiar estos colores al render): ${parts.join('; ')}; blanco = cielo/fondo.`
  );
}

/**
 * Aplica temporalmente materiales planos por tipo de capa sobre `scene`, ejecuta `render` y
 * restaura todos los materiales y el fondo antes de devolver el resultado (sin fugas de GPU).
 */
export function withSemanticMaterials<T>(scene: Scene, layers: LayerManager, render: () => T): T {
  const savedMaterials = new Map<Mesh, Material | Material[]>();
  const created: MeshBasicMaterial[] = [];
  const byKind = new Map<string, MeshBasicMaterial>();
  const materialFor = (kind: string): MeshBasicMaterial => {
    let mat = byKind.get(kind);
    if (!mat) {
      const hex = SEMANTIC_PALETTE[kind]?.hex ?? NEUTRAL_COLOR;
      mat = new MeshBasicMaterial({ color: new Color(hex), toneMapped: false });
      byKind.set(kind, mat);
      created.push(mat);
    }
    return mat;
  };

  for (const info of layers.layers.values()) {
    const mat = materialFor(info.kind);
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
  scene.background = new Color('#FFFFFF');
  scene.environment = null;
  try {
    return render();
  } finally {
    scene.background = savedBackground;
    scene.environment = savedEnvironment;
    for (const [mesh, original] of savedMaterials) mesh.material = original;
    for (const mat of created) mat.dispose();
  }
}
