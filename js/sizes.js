// Guía de tallas de referencia.
// ────────────────────────────────────────────────────────────────────────────
// SUSTITUYE ESTA TABLA POR TU GUÍA: cada fila es [talla, longitud de pie en cm].
// Si tu guía da rangos (p. ej. "42: 26,5–27"), usa el punto medio de cada rango.
// ────────────────────────────────────────────────────────────────────────────
// Por defecto: sistema europeo (punto París). Talla N = (longitud_pie_cm + 1,5) × 1,5,
// donde 1,5 cm es la holgura estándar de la horma y cada talla mide 2/3 cm.
export const SIZE_GUIDE = {
  system: 'EU',
  label: 'Talla EU · España',
  rows: [
    { size: 35, cm: 21.8 },
    { size: 36, cm: 22.5 },
    { size: 37, cm: 23.2 },
    { size: 38, cm: 23.8 },
    { size: 39, cm: 24.5 },
    { size: 40, cm: 25.2 },
    { size: 41, cm: 25.8 },
    { size: 42, cm: 26.5 },
    { size: 43, cm: 27.2 },
    { size: 44, cm: 27.8 },
    { size: 45, cm: 28.5 },
    { size: 46, cm: 29.2 },
    { size: 47, cm: 29.8 },
    { size: 48, cm: 30.5 },
    { size: 49, cm: 31.2 },
    { size: 50, cm: 31.8 },
  ],
};

/** Filas con su rango de longitud de pie: los cortes caen en los puntos medios. */
export function guideRanges(guide = SIZE_GUIDE) {
  const rows = guide.rows;
  return rows.map((row, i) => {
    const prev = rows[i - 1];
    const next = rows[i + 1];
    return {
      ...row,
      min: prev ? (prev.cm + row.cm) / 2 : row.cm - (next ? (next.cm - row.cm) / 2 : 0.5),
      max: next ? (row.cm + next.cm) / 2 : row.cm + (prev ? (row.cm - prev.cm) / 2 : 0.5),
    };
  });
}

/** Devuelve la fila de la guía que corresponde a `cm` (o la más cercana). */
export function sizeForLength(cm, guide = SIZE_GUIDE) {
  const ranges = guideRanges(guide);
  for (let i = 0; i < ranges.length; i++) {
    if (cm < ranges[i].max || i === ranges.length - 1) {
      if (i === 0 && cm < ranges[0].min + 2) return ranges[0];
      if (i === ranges.length - 1 && cm > ranges[i].max + 2) return ranges[i];
      return ranges[i];
    }
  }
  return ranges[ranges.length - 1];
}

/** Formato español: coma decimal. */
export function formatCm(cm, digits = 1) {
  return cm.toFixed(digits).replace('.', ',');
}

/** "26,2 – 26,8" */
export function formatRange(row) {
  return `${formatCm(row.min)} – ${formatCm(row.max)}`;
}
