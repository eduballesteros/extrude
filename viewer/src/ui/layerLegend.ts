/**
 * Leyenda de capas para el prompt de «Generar con IA»: explica al generador qué es cada cosa de
 * la captura según el TIPO de cada capa (edificio, vial, agua, vegetación, terreno), que el
 * pipeline guarda en el GLB. Vale para cualquier proyecto: no depende de nombres concretos.
 * Los nombres de capa solo se citan como pista, nunca para decidir el tipo.
 */
export interface LegendLayer {
  name: string;
  kind: string;
  visible: boolean;
}

/** Cómo describir cada tipo en la imagen de referencia (orden de la frase). */
const KIND_TEXT: readonly [kind: string, text: string][] = [
  ['building', 'los volúmenes son edificios'],
  [
    'facade_element',
    'los elementos de fachada (ventanas, carpinterías y balcones) ya modelados deben respetarse en su posición y proporción exactas',
  ],
  [
    'road',
    'las superficies planas a ras de suelo son viales (calles, aceras, carriles o caminos pavimentados), no muros ni edificios',
  ],
  ['water', 'las superficies de agua son láminas de agua, como un lago, un río o un estanque'],
  [
    'vegetation',
    'las zonas de vegetación son parques y zonas verdes con césped, arbustos y árboles',
  ],
  ['site', 'los elementos de entorno son arbolado y mobiliario urbano ya situados en el proyecto'],
  ['terrain', 'la superficie ondulada es el terreno natural del solar'],
];

const MAX_NAMES = 4;

/** Nombre de capa legible: sin prefijos de guion bajo ni separadores repetidos. */
function cleanName(name: string): string {
  return name
    .replace(/^[_\-\s.]+/, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** La frase de leyenda, o null si no hay capas visibles de un tipo conocido. */
export function layerLegend(layers: readonly LegendLayer[]): string | null {
  const parts: string[] = [];
  for (const [kind, text] of KIND_TEXT) {
    const names = layers
      .filter((layer) => layer.visible && layer.kind === kind)
      .map((layer) => cleanName(layer.name))
      .filter((name) => name.length > 0);
    if (names.length === 0) continue;
    const shown = names.slice(0, MAX_NAMES).join(', ');
    const more = names.length > MAX_NAMES ? ` y ${names.length - MAX_NAMES} más` : '';
    parts.push(`${text} (capas ${shown}${more})`);
  }
  if (parts.length === 0) return null;
  return `Leyenda de la imagen de referencia: ${parts.join('; ')}.`;
}

export interface SceneContextInput {
  cameraType: 'perspective' | 'orthographic';
  cameraHeightM: number;
  sunMode: 'datetime' | 'manual';
  sunIsoDate?: string;
  sunElevationDeg?: number;
  buildingFloors?: readonly number[];
  buildingHeightsM?: readonly number[];
}

/**
 * Resume hechos reales del modelo 3D y la vista (punto de vista, plantas/alturas y luz solar)
 * para que la IA respete la escala, la cámara y las sombras de la captura sin inventarlas.
 */
export function sceneContextSummary(input: SceneContextInput): string | null {
  const facts: string[] = [];
  if (input.cameraType === 'orthographic') {
    facts.push('cámara ortográfica (sin fuga, conservar exactamente)');
  } else if (Number.isFinite(input.cameraHeightM)) {
    if (input.cameraHeightM <= 3.5) {
      facts.push('punto de vista a altura de peatón (conservar exactamente este encuadre)');
    } else if (input.cameraHeightM <= 18) {
      facts.push('punto de vista elevado a media altura (conservar exactamente este encuadre)');
    } else {
      facts.push('punto de vista aéreo del conjunto (conservar exactamente este encuadre)');
    }
  }

  const floors = (input.buildingFloors ?? []).filter((n) => Number.isFinite(n) && n > 0);
  const heights = (input.buildingHeightsM ?? []).filter((n) => Number.isFinite(n) && n > 0);
  if (floors.length > 0) {
    const minF = Math.min(...floors);
    const maxF = Math.max(...floors);
    const floorText = minF === maxF ? `${minF} plantas` : `de ${minF} a ${maxF} plantas`;
    if (heights.length > 0) {
      const minH = Math.round(Math.min(...heights));
      const maxH = Math.round(Math.max(...heights));
      const heightText = minH === maxH ? `~${minH} m` : `${minH}–${maxH} m`;
      facts.push(`edificios visibles ${floorText} (${heightText})`);
    } else {
      facts.push(`edificios visibles ${floorText}`);
    }
  } else if (heights.length > 0) {
    const minH = Math.round(Math.min(...heights));
    const maxH = Math.round(Math.max(...heights));
    facts.push(
      minH === maxH
        ? `edificios visibles de ~${minH} m de altura`
        : `edificios visibles de ${minH} a ${maxH} m de altura`,
    );
  }

  if (input.sunMode === 'datetime' && input.sunIsoDate) {
    const match = /T(\d{2}:\d{2})/.exec(input.sunIsoDate);
    if (match) {
      facts.push(
        `iluminación solar de la captura a las ${match[1]} (mantener dirección de sombras)`,
      );
    }
  } else if (
    input.sunMode === 'manual' &&
    input.sunElevationDeg !== undefined &&
    Number.isFinite(input.sunElevationDeg)
  ) {
    const elev = Math.round(input.sunElevationDeg);
    const tone =
      elev < 20
        ? 'sol bajo con sombras largas'
        : elev < 50
          ? 'sol a media altura'
          : 'sol alto con sombras cortas';
    facts.push(
      `iluminación solar de la captura: ${tone} (${elev}°, mantener dirección de sombras)`,
    );
  }

  if (facts.length === 0) return null;
  return `Datos reales del proyecto 3D: ${facts.join('; ')}.`;
}
