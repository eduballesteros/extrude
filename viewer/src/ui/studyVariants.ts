/**
 * Variantes rápidas en 1 clic para estudios de arquitectura:
 * - Estudio solar (4 horas reales moviendo el sol del modelo 3D)
 * - 3 propuestas materiales sobre el mismo encuadre y geometría
 */

export type StudyMode = 'normal' | 'solar' | 'materials';

export interface StudyVariant {
  id: string;
  label: string;
  /** Hora solar decimal (solo para estudio solar; p. ej. 9.5 = 09:30). */
  hour?: number;
  promptSuffix: string;
}

export const SOLAR_STUDY_VARIANTS: readonly StudyVariant[] = [
  {
    id: 'morning',
    label: 'Mañana (09:30)',
    hour: 9.5,
    promptSuffix:
      'luz natural fresca de mañana (09:30), cielo despejado luminoso, sombras nítidas y alargadas coherentes con la captura 3D',
  },
  {
    id: 'noon',
    label: 'Mediodía (13:30)',
    hour: 13.5,
    promptSuffix:
      'luz natural brillante de mediodía (13:30), sol alto, sombras cortas y marcadas coherentes con la captura 3D, cielo azul limpio',
  },
  {
    id: 'sunset',
    label: 'Atardecer (18:30)',
    hour: 18.5,
    promptSuffix:
      'luz dorada cálida de atardecer (18:30), sombras largas y rasantes coherentes con la captura 3D, reflejos cálidos en vidrios',
  },
  {
    id: 'blue-hour',
    label: 'Hora azul (20:30)',
    hour: 20.5,
    promptSuffix:
      'hora azul al anochecer (20:30), cielo azul profundo, iluminación interior cálida encendida en ventanas y plantas bajas, farolas urbanas encendidas',
  },
];

export const MATERIAL_STUDY_VARIANTS: readonly StudyVariant[] = [
  {
    id: 'stone-wood',
    label: 'Piedra caliza y madera',
    promptSuffix:
      'propuesta material de fachada en piedra caliza clara con despiece limpio, detalles y celosías de madera cálida, carpinterías oscuras de aluminio y vegetación cuidada',
  },
  {
    id: 'concrete-glass',
    label: 'Hormigón visto y vidrio',
    promptSuffix:
      'propuesta material contemporánea en hormigón visto arquitectónico de tono claro, grandes paños de vidrio con reflejos naturales, perfilería negro antracita y pavimentos de granito',
  },
  {
    id: 'brick-mediterranean',
    label: 'Ladrillo claro mediterráneo',
    promptSuffix:
      'propuesta material en ladrillo caravista claro combinado con revoco blanco, terrazas con barandillas ligeras, pérgolas y vegetación mediterránea (olivos, pinos y arbustos)',
  },
];

const DEFAULT_STUDY_BASE =
  'Actúa como visualizador arquitectónico experto en renders fotorrealistas. Edificios completos y terminados con ventanas y carpinterías proporcionadas en todas las plantas, cubiertas acabadas y escala humana realista';

/** Combina el borrador del usuario (o una base arquitectónica fiel si está vacío) con la variante. */
export function applyVariantPrompt(basePrompt: string, variantSuffix: string): string {
  const clean = basePrompt.trim() || DEFAULT_STUDY_BASE;
  const sep = clean.endsWith('.') ? ' ' : '. ';
  const tail = variantSuffix.charAt(0).toUpperCase() + variantSuffix.slice(1);
  return `${clean}${sep}${tail}.`;
}
