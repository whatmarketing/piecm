// Visión: detección del folio, rectificación a ortofoto métrica y medición del pie.
import {
  homography, warp, convexHull, polygonArea, orderQuad, isConvexQuad,
  fitLine, intersectLines, dist,
} from './geometry.js';

/** Tipos de papel de referencia. widthMm = lado corto, heightMm = lado largo. */
export const PAPER_PRESETS = {
  a4: { id: 'a4', name: 'A4', widthMm: 210, heightMm: 297, note: 'Folio estándar · 21 × 29,7 cm' },
  carta: { id: 'carta', name: 'Carta', widthMm: 215.9, heightMm: 279.4, note: 'Letter · 21,6 × 27,9 cm' },
  a3: { id: 'a3', name: 'A3', widthMm: 297, heightMm: 420, note: 'Doble folio · 29,7 × 42 cm' },
};

/** Referencia sin folio: tarjeta bancaria o DNI (formato ID-1, 85,6 × 54 mm). */
export const CARD_REF = {
  id: 'card', name: 'Tarjeta o DNI', widthMm: 54, heightMm: 85.6,
  note: 'Tarjeta bancaria o DNI · 54 × 85,6 mm',
};

export const MARGIN_MM = 20;
// Ventanas de visualización (mm) relativas a la esquina superior izquierda de la referencia.
const VIEW_BESIDE_PAD_X = 140;
const VIEW_BESIDE_PAD_Y = 105;
const CARD_VIEW = { vx0: -170, vy0: -130, vw: 394, vh: 350 };

// ───────────────────────────── Detección del folio ─────────────────────────────

/** Cuadrilátero inicial (inset) cuando no hay detección automática. */
export function defaultQuad(w, h) {
  const mx = (w - 1) * 0.14;
  const my = (h - 1) * 0.14;
  return [[mx, my], [w - 1 - mx, my], [w - 1 - mx, h - 1 - my], [mx, h - 1 - my]];
}

/**
 * Detecta el folio (o la tarjeta, con opts.expectAspect) en la imagen y devuelve sus 4 esquinas
 * en píxeles de la imagen original, ordenadas en sentido horario. `srcData` (ImageData a
 * resolución completa) permite refinar las esquinas a precisión subpíxel; sin él se usan las
 * de la miniatura.
 */
export function detectPaperQuad(src, srcW, srcH, srcData = null, opts = {}) {
  const maxSide = 320;
  const k = Math.min(1, maxSide / Math.max(srcW, srcH));
  const w = Math.max(32, Math.round(srcW * k));
  const h = Math.max(32, Math.round(srcH * k));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(src, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);
  const res = detectQuadFromPixels(data, w, h, opts);
  const sxk = srcW / w;
  const syk = srcH / h;
  const toSrc = (p) => [
    Math.min(srcW - 1, Math.max(0, (p[0] + 0.5) * sxk - 0.5)),
    Math.min(srcH - 1, Math.max(0, (p[1] + 0.5) * syk - 0.5)),
  ];
  if (!res.found) return { found: false, corners: defaultQuad(srcW, srcH) };
  let corners = res.corners.map(toSrc);
  if (srcData) {
    const scale = Math.max(sxk, syk);
    const refined = refineQuad(srcData, corners, res.thr, Math.max(14, 7 * scale));
    if (refined) corners = refined;
  }
  return { found: true, corners };
}

/**
 * Refina las 4 esquinas del folio a resolución completa: recorre cada lado con un
 * muestreo perpendicular, localiza el cruce de luminancia (suelo→papel) con interpolación
 * subpíxel, ajusta una recta a cada lado y corta las rectas consecutivas.
 */
export function refineQuad(srcData, corners, thr, band) {
  const w = srcData.width, h = srcData.height, data = srcData.data;
  const lumaAt = (x, y) => {
    if (x < 0 || y < 0 || x > w - 1 || y > h - 1) return 0;
    const x0 = x | 0, y0 = y | 0;
    const x1 = x0 < w - 1 ? x0 + 1 : x0, y1 = y0 < h - 1 ? y0 + 1 : y0;
    const fx = x - x0, fy = y - y0;
    const L = (i) => 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    const i00 = (y0 * w + x0) * 4, i10 = (y0 * w + x1) * 4, i01 = (y1 * w + x0) * 4, i11 = (y1 * w + x1) * 4;
    return (L(i00) * (1 - fx) + L(i10) * fx) * (1 - fy) + (L(i01) * (1 - fx) + L(i11) * fx) * fy;
  };
  const cx = (corners[0][0] + corners[1][0] + corners[2][0] + corners[3][0]) / 4;
  const cy = (corners[0][1] + corners[1][1] + corners[2][1] + corners[3][1]) / 4;
  const step = 0.5;
  const lines = [];
  for (let i = 0; i < 4; i++) {
    const a = corners[i], b = corners[(i + 1) % 4];
    const ex = b[0] - a[0], ey = b[1] - a[1];
    const len = Math.hypot(ex, ey);
    if (len < 8) return null;
    let nx = -ey / len, ny = ex / len;
    const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
    if ((cx - mx) * nx + (cy - my) * ny < 0) { nx = -nx; ny = -ny; } // normal hacia dentro
    const count = Math.max(24, Math.min(280, Math.round((len * 0.84) / 3)));
    const pts = [];
    for (let j = 0; j < count; j++) {
      const t = count === 1 ? 0.5 : 0.08 + (j / (count - 1)) * 0.84;
      const px = a[0] + ex * t - nx * band;
      const py = a[1] + ey * t - ny * band;
      let prev = lumaAt(px, py);
      if (prev >= thr) continue; // ya es papel: el lado está más adentro que la banda
      let found = false;
      for (let s = step; s <= band * 2; s += step) {
        const l = lumaAt(px + nx * s, py + ny * s);
        if (l >= thr) {
          const f = (thr - prev) / Math.max(1e-6, l - prev);
          const e = s - step + f * step;
          pts.push([px + nx * e, py + ny * e]);
          found = true;
          break;
        }
        prev = l;
      }
      if (!found) continue;
    }
    if (pts.length < 10) return null;
    let line = fitLine(pts);
    // Descarta los puntos que se separan de la recta (esquinas redondeadas, sombras…).
    const inliers = pts.filter((p) => Math.abs((p[0] - line.cx) * line.dy - (p[1] - line.cy) * line.dx) < 1.6);
    if (inliers.length >= 10) line = fitLine(inliers);
    lines.push(line);
  }
  const out = [];
  for (let i = 0; i < 4; i++) {
    const p = intersectLines(lines[(i + 3) % 4], lines[i]);
    if (!p || !isFinite(p[0]) || !isFinite(p[1])) return null;
    out.push(p);
  }
  const ordered = orderQuad(out);
  if (!isConvexQuad(ordered)) return null;
  const maxMove = Math.max(...ordered.map((p, i) => dist(p, corners[i])));
  if (maxMove > band * 1.5) return null;
  return ordered;
}

/**
 * Núcleo puro (testeable): RGBA → { found, corners } en coordenadas de píxel.
 * Sin `opts`: busca el mayor objeto claro (folio). Con `opts.expectAspect` (> 1):
 * elige el objeto claro con forma de rectángulo macizo de esa proporción (tarjeta).
 */
export function detectQuadFromPixels(data, w, h, opts = {}) {
  const n = w * h;
  const luma = new Float32Array(n);
  const hist = new Uint32Array(256);
  for (let i = 0, o = 0; i < n; i++, o += 4) {
    const y = 0.299 * data[o] + 0.587 * data[o + 1] + 0.114 * data[o + 2];
    luma[i] = y;
    hist[Math.min(255, y | 0)]++;
  }

  // Umbral de Otsu sobre luminancia (el folio es la zona clara).
  let sumAll = 0;
  for (let i = 0; i < 256; i++) sumAll += i * hist[i];
  let sumB = 0, wB = 0, bestVar = -1, thr = 127;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = n - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sumAll - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > bestVar) { bestVar = between; thr = t; }
  }
  if (thr < 60) return { found: false, corners: null, thr }; // escena demasiado oscura

  const mask = new Uint8Array(n);
  for (let i = 0; i < n; i++) mask[i] = luma[i] > thr ? 1 : 0;

  // Componentes conexas (4-vecindad).
  const label = new Int32Array(n).fill(-1);
  const stack = new Int32Array(n);
  const comps = [];
  const perim = 2 * (w + h);
  let next = 0;
  for (let s = 0; s < n; s++) {
    if (!mask[s] || label[s] !== -1) continue;
    let sp = 0;
    stack[sp++] = s;
    label[s] = next;
    let area = 0, border = 0;
    let minX = w, maxX = 0, minY = h, maxY = 0;
    while (sp) {
      const p = stack[--sp];
      area++;
      const x = p % w;
      const y = (p / w) | 0;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) border++;
      if (x > 0 && mask[p - 1] && label[p - 1] < 0) { label[p - 1] = next; stack[sp++] = p - 1; }
      if (x < w - 1 && mask[p + 1] && label[p + 1] < 0) { label[p + 1] = next; stack[sp++] = p + 1; }
      if (y > 0 && mask[p - w] && label[p - w] < 0) { label[p - w] = next; stack[sp++] = p - w; }
      if (y < h - 1 && mask[p + w] && label[p + w] < 0) { label[p + w] = next; stack[sp++] = p + w; }
    }
    comps.push({ id: next, area, border, minX, maxX, minY, maxY });
    next++;
  }

  const diag = Math.hypot(w, h);
  const collect = (id) => {
    const pts = [];
    for (let p = 0; p < n; p++) if (label[p] === id) pts.push([p % w, (p / w) | 0]);
    return pts;
  };

  if (opts.expectAspect) {
    // Tarjeta: rectángulo macizo cuya proporción se parece a la esperada (lado largo / corto).
    const want = opts.expectAspect;
    let bestQuad = null, bestScore = -Infinity;
    // Una tarjeta ocupa fácilmente menos del 1 % del encuadre a 80–100 cm: umbral de área bajo.
    for (const c of comps) {
      if (c.area < 0.004 * n || c.area > 0.5 * n) continue;
      if (c.border > perim * 0.35) continue;
      const bw = c.maxX - c.minX + 1, bh = c.maxY - c.minY + 1;
      const bbAspect = Math.max(bw, bh) / Math.min(bw, bh);
      if (bbAspect > want * 1.8 || bbAspect < want * 0.5) continue;
      const pts = collect(c.id);
      const hull = convexHull(pts);
      if (hull.length < 4) continue;
      const hullArea = polygonArea(hull);
      if (hullArea < 0.004 * n) continue;
      const quad = quadFromHull(hull, hullArea, diag);
      if (!quad) continue;
      const q = orderQuad(quad);
      if (!isConvexQuad(q)) continue;
      const fill = c.area / polygonArea(q);
      if (fill < 0.8) continue;
      const sa = dist(q[0], q[1]) + dist(q[2], q[3]);
      const sb = dist(q[1], q[2]) + dist(q[3], q[0]);
      const aspect = Math.max(sa, sb) / Math.min(sa, sb);
      // Tolerancia estrecha: una hoja A4 (1,41) queda fuera y no se confunde con una tarjeta (1,585).
      const dev = Math.abs(Math.log(aspect / want));
      if (dev > 0.1) continue;
      const score = fill - dev * 1.2 + Math.min(c.area / n, 0.04);
      if (score > bestScore) { bestScore = score; bestQuad = q; }
    }
    if (!bestQuad) return { found: false, corners: null, thr };
    return { found: true, corners: bestQuad, thr };
  }

  // Mejor componente: grande, sin ser el fondo entero.
  let best = null;
  for (const c of comps) {
    if (c.area < 0.012 * n || c.area > 0.72 * n) continue;
    if (c.border > perim * 0.35) continue;
    if (!best || c.area > best.area) best = c;
  }
  if (!best) return { found: false, corners: null, thr };

  const pts = collect(best.id);
  const hull = convexHull(pts);
  if (hull.length < 4) return { found: false, corners: null, thr };
  const hullArea = polygonArea(hull);
  if (hullArea < 0.02 * n) return { found: false, corners: null, thr };

  const quad = quadFromHull(hull, hullArea, diag);
  if (!quad) return { found: false, corners: null, thr };
  return { found: true, corners: orderQuad(quad), thr };
}

// ───────────────────────────── Detección de tarjeta / DNI ─────────────────────────────

function gradientPercentile(hist, total, frac) {
  let acc = 0;
  const target = total * frac;
  for (let t = hist.length - 1; t >= 0; t--) {
    acc += hist[t];
    if (acc >= target) return t;
  }
  return 0;
}

/** Fracción de cada lado del cuadrilátero que tiene un píxel de borde a ≤1 px. */
function sideSupport(quad, on, w, h) {
  const fracs = [];
  for (let i = 0; i < 4; i++) {
    const a = quad[i], b = quad[(i + 1) % 4];
    const len = dist(a, b);
    const steps = Math.max(8, Math.round(len / 1.2));
    let hit = 0;
    for (let s = 0; s <= steps; s++) {
      const t = 0.04 + (s / steps) * 0.92;
      const x = Math.round(a[0] + (b[0] - a[0]) * t);
      const y = Math.round(a[1] + (b[1] - a[1]) * t);
      let ok = false;
      for (let dy = -1; dy <= 1 && !ok; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          if (on[yy * w + xx]) { ok = true; break; }
        }
      }
      if (ok) hit++;
    }
    fracs.push(hit / (steps + 1));
  }
  const mean = (fracs[0] + fracs[1] + fracs[2] + fracs[3]) / 4;
  return { mean, min: Math.min(...fracs), fracs };
}

/** Valida un cuadrilátero candidato como tarjeta y lo puntúa. */
function scoreCardQuad(q, on, w, h, want, hullArea, n) {
  if (!isConvexQuad(q)) return null;
  const sides = [0, 1, 2, 3].map((i) => dist(q[i], q[(i + 1) % 4]));
  if (Math.min(...sides) < 16) return null;
  const a = (sides[0] + sides[2]) / 2, b = (sides[1] + sides[3]) / 2;
  const aspect = Math.max(a, b) / Math.min(a, b);
  const dev = Math.abs(Math.log(aspect / want));
  // Tolerancia estrecha: un folio A4 (1,414) queda fuera de una tarjeta ID-1 (1,585).
  if (dev > 0.105) return null;
  for (let i = 0; i < 4; i++) {
    const o = sides[(i + 2) % 4];
    if (Math.abs(sides[i] - o) / (sides[i] + o) > 0.3) return null;
  }
  // Ángulos interiores entre ~55° y ~125°.
  for (let i = 0; i < 4; i++) {
    const p0 = q[(i + 3) % 4], p1 = q[i], p2 = q[(i + 1) % 4];
    const v1x = p0[0] - p1[0], v1y = p0[1] - p1[1], v2x = p2[0] - p1[0], v2y = p2[1] - p1[1];
    const c = (v1x * v2x + v1y * v2y) / (Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y) || 1);
    if (Math.abs(c) > 0.6) return null;
  }
  const sup = sideSupport(q, on, w, h);
  if (sup.mean < 0.6 || sup.min < 0.35) return null;
  const score = sup.mean + 0.5 * sup.min - dev * 1.8 + Math.min(0.2, hullArea / (0.05 * n));
  return { quad: q, score, support: sup, dev, aspect };
}

/**
 * Núcleo puro (testeable): busca una tarjeta/DNI (rectángulo de proporción `wantAspect`)
 * por bordes rectos, sea cual sea su color o el del suelo. Combina dos pistas:
 *  1) mapa de bordes (Sobel sobre luminancia y sobre valor máximo de canal) a dos umbrales
 *     → componentes conexas → envolvente convexa → cuadrilátero → soporte de borde por lado;
 *  2) la componente clara (Otsu) como candidato extra para tarjetas blancas de borde suave.
 * Devuelve { found, corners (px de la imagen de trabajo), score, support, dev, thr }.
 */
export function detectCardFromPixels(data, w, h, wantAspect = CARD_REF.heightMm / CARD_REF.widthMm) {
  const n = w * h;
  const L = new Float32Array(n), V = new Float32Array(n);
  for (let i = 0, o = 0; i < n; i++, o += 4) {
    const r = data[o], g = data[o + 1], b = data[o + 2];
    L[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    V[i] = r > g ? (r > b ? r : b) : (g > b ? g : b);
  }
  const mag = new Float32Array(n);
  const hist = new Uint32Array(256);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gxl = L[i - w + 1] + 2 * L[i + 1] + L[i + w + 1] - L[i - w - 1] - 2 * L[i - 1] - L[i + w - 1];
      const gyl = L[i + w - 1] + 2 * L[i + w] + L[i + w + 1] - L[i - w - 1] - 2 * L[i - w] - L[i - w + 1];
      const gxv = V[i - w + 1] + 2 * V[i + 1] + V[i + w + 1] - V[i - w - 1] - 2 * V[i - 1] - V[i + w - 1];
      const gyv = V[i + w - 1] + 2 * V[i + w] + V[i + w + 1] - V[i - w - 1] - 2 * V[i - w] - V[i - w + 1];
      const ml = gxl * gxl + gyl * gyl, mv = gxv * gxv + gyv * gyv;
      const m = Math.sqrt(ml > mv ? ml : mv);
      mag[i] = m;
      hist[m >= 2040 ? 255 : (m / 8) | 0]++;
    }
  }
  // Umbral adaptativo: p999 de la magnitud de gradiente (≈0,15 % de píxeles por encima).
  const p999 = gradientPercentile(hist, n, 0.0015) * 8 + 4;
  const thrs = [];
  for (const t of [Math.max(22, p999 * 0.35), Math.max(30, p999 * 0.85)]) {
    const v = Math.min(260, Math.round(t));
    if (!thrs.includes(v)) thrs.push(v);
  }

  let best = null;
  let onLow = null;
  const diag = Math.hypot(w, h);
  const stack = new Int32Array(n);
  const label = new Int32Array(n);

  for (const thr of thrs) {
    const on = new Uint8Array(n);
    for (let i = 0; i < n; i++) if (mag[i] > thr) on[i] = 1;
    if (!onLow) onLow = on;
    label.fill(-1);
    let next = 0;
    for (let s = 0; s < n; s++) {
      if (!on[s] || label[s] !== -1) continue;
      let sp = 0;
      stack[sp++] = s;
      label[s] = next;
      const pts = [];
      let border = 0, minX = w, maxX = 0, minY = h, maxY = 0;
      while (sp) {
        const p = stack[--sp];
        const x = p % w, y = (p / w) | 0;
        pts.push([x, y]);
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (x === 0 || y === 0 || x === w - 1 || y === h - 1) border++;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          const row = yy * w;
          for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            const xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            const q = row + xx;
            if (on[q] && label[q] === -1) { label[q] = next; stack[sp++] = q; }
          }
        }
      }
      next++;
      const area = pts.length;
      if (area < 26 || area > 0.5 * n || border > 4) continue;
      if (Math.max(maxX - minX, maxY - minY) < 16) continue;
      const hull = convexHull(pts);
      if (hull.length < 4) continue;
      const hullArea = polygonArea(hull);
      if (hullArea < 0.0005 * n || hullArea > 0.6 * n) continue;
      const quad = quadFromHull(hull, hullArea, diag);
      if (!quad) continue;
      const cand = scoreCardQuad(orderQuad(quad), on, w, h, wantAspect, hullArea, n);
      if (cand && (!best || cand.score > best.score)) best = { ...cand, thr };
    }
  }

  // Candidato extra: la componente clara de Otsu (tarjeta blanca con bordes suaves o poco contraste).
  if (onLow) {
    const bright = detectQuadFromPixels(data, w, h, { expectAspect: wantAspect });
    if (bright.found) {
      const q = orderQuad(bright.corners);
      const cand = scoreCardQuad(q, onLow, w, h, wantAspect, polygonArea(q), n);
      if (cand) {
        const adjusted = { ...cand, score: cand.score + 0.04, thr: bright.thr };
        if (!best || adjusted.score > best.score) best = adjusted;
      }
    }
  }

  if (!best) return { found: false, corners: null, score: 0, support: null, dev: null, thr: thrs[0] };
  return { found: true, corners: best.quad, score: best.score, support: best.support, dev: best.dev, thr: best.thr };
}

/**
 * Refina por gradiente las 4 esquinas de una tarjeta a resolución completa: para cada lado
 * muestrea perfiles normales, busca el pico de |gradiente| con interpolación parabólica,
 * ajusta una recta robusta y corta líneas consecutivas. Funciona con cualquier color.
 */
export function refineQuadGradient(srcData, corners, band) {
  const w = srcData.width, h = srcData.height, data = srcData.data;
  const valAt = (x, y) => {
    if (x < 0 || y < 0 || x > w - 1 || y > h - 1) return NaN;
    const x0 = x | 0, y0 = y | 0;
    const x1 = x0 < w - 1 ? x0 + 1 : x0, y1 = y0 < h - 1 ? y0 + 1 : y0;
    const fx = x - x0, fy = y - y0;
    const v = (i) => {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
      return 0.5 * (0.299 * r + 0.587 * g + 0.114 * b) + 0.5 * mx;
    };
    const i00 = (y0 * w + x0) * 4, i10 = (y0 * w + x1) * 4, i01 = (y1 * w + x0) * 4, i11 = (y1 * w + x1) * 4;
    return (v(i00) * (1 - fx) + v(i10) * fx) * (1 - fy) + (v(i01) * (1 - fx) + v(i11) * fx) * fy;
  };
  const cx = (corners[0][0] + corners[1][0] + corners[2][0] + corners[3][0]) / 4;
  const cy = (corners[0][1] + corners[1][1] + corners[2][1] + corners[3][1]) / 4;
  const step = 0.5;
  const ns = Math.round((2 * band) / step) + 1;
  const prof = new Float32Array(ns);
  const lines = [];
  for (let i = 0; i < 4; i++) {
    const a = corners[i], b = corners[(i + 1) % 4];
    const ex = b[0] - a[0], ey = b[1] - a[1];
    const len = Math.hypot(ex, ey);
    if (len < 10) return null;
    let nx = -ey / len, ny = ex / len;
    const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
    if ((cx - mx) * nx + (cy - my) * ny < 0) { nx = -nx; ny = -ny; } // normal hacia dentro
    const count = Math.max(24, Math.min(300, Math.round((len * 0.84) / 2.5)));
    const pts = [];
    for (let j = 0; j < count; j++) {
      const t = 0.08 + (j / (count - 1)) * 0.84;
      const px = a[0] + ex * t, py = a[1] + ey * t;
      let ok = true;
      for (let k = 0; k < ns; k++) {
        const v = valAt(px + nx * (-band + k * step), py + ny * (-band + k * step));
        if (!isFinite(v)) { ok = false; break; }
        prof[k] = v;
      }
      if (!ok) continue;
      let bestK = -1, bestG = 0;
      for (let k = 1; k < ns - 1; k++) {
        const g = Math.abs(prof[k + 1] - prof[k - 1]);
        if (g > bestG) { bestG = g; bestK = k; }
      }
      if (bestK < 1) continue;
      const gAt = (k) => (k > 0 && k < ns - 1 ? Math.abs(prof[k + 1] - prof[k - 1]) : 0);
      const g0 = gAt(bestK - 1), g1 = gAt(bestK), g2 = gAt(bestK + 1);
      const den = g0 - 2 * g1 + g2;
      const off = Math.abs(den) > 1e-6 ? (0.5 * (g0 - g2)) / den : 0;
      const s = -band + (bestK + Math.max(-0.5, Math.min(0.5, off))) * step;
      pts.push([px + nx * s, py + ny * s, g1]);
    }
    if (pts.length < 8) { lines.push(fitLine([a, b])); continue; }
    const sorted = pts.map((p) => p[2]).sort((x, y) => x - y);
    const thr = Math.max(6, sorted[Math.floor(sorted.length * 0.55)] * 0.5);
    const good = pts.filter((p) => p[2] >= thr);
    if (good.length < 8) { lines.push(fitLine([a, b])); continue; }
    let line = fitLine(good);
    for (let it = 0; it < 2; it++) {
      const inl = good.filter((p) => Math.abs((p[0] - line.cx) * line.dy - (p[1] - line.cy) * line.dx) < 1.1);
      if (inl.length < 8) break;
      line = fitLine(inl);
    }
    lines.push(line);
  }
  const out = [];
  for (let i = 0; i < 4; i++) {
    const p = intersectLines(lines[(i + 3) % 4], lines[i]);
    if (!p || !isFinite(p[0]) || !isFinite(p[1])) return null;
    out.push(p);
  }
  const ordered = orderQuad(out);
  if (!isConvexQuad(ordered)) return null;
  const maxMove = Math.max(...ordered.map((p, i) => dist(p, corners[i])));
  if (maxMove > band * 2.2) return null;
  return ordered;
}

/**
 * Detecta una tarjeta/DNI en la imagen (esquinas en px de la imagen original) y las refina
 * a resolución completa por gradiente. `confidence` = 'alta' si el refinado es fiable.
 */
export function detectCardQuad(src, srcW, srcH, srcData = null, opts = {}) {
  const maxSide = opts.maxSide || 720;
  const k = Math.min(1, maxSide / Math.max(srcW, srcH));
  const w = Math.max(56, Math.round(srcW * k));
  const h = Math.max(56, Math.round(srcH * k));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);
  const res = detectCardFromPixels(data, w, h, CARD_REF.heightMm / CARD_REF.widthMm);
  if (!res.found) return { found: false, corners: defaultQuad(srcW, srcH), confidence: 'none', support: 0 };
  const sxk = srcW / w, syk = srcH / h;
  const toSrc = (p) => [
    Math.min(srcW - 1, Math.max(0, (p[0] + 0.5) * sxk - 0.5)),
    Math.min(srcH - 1, Math.max(0, (p[1] + 0.5) * syk - 0.5)),
  ];
  let corners = res.corners.map(toSrc);
  let refined = false;
  if (srcData && !opts.noRefine) {
    const scale = Math.max(sxk, syk);
    const band = Math.max(8, Math.ceil(4 * scale) + 4);
    let r = refineQuadGradient(srcData, corners, band);
    if (r) {
      const r2 = refineQuadGradient(srcData, r, 3);
      if (r2) r = r2;
      const a0 = polygonArea(corners), a1 = polygonArea(r);
      const inside = r.every((p) => p[0] >= 0 && p[1] >= 0 && p[0] <= srcW - 1 && p[1] <= srcH - 1);
      if (inside && isConvexQuad(r) && a1 > a0 * 0.85 && a1 < a0 * 1.18) { corners = r; refined = true; }
    }
  }
  const confidence = refined && res.support && res.support.mean >= 0.82 && res.support.min >= 0.6 && res.dev <= 0.08 ? 'alta' : 'media';
  return { found: true, corners, confidence, support: res.support ? res.support.mean : 0 };
}

function quadFromHull(hull, hullArea, diag) {
  const m = hull.length;
  if (m < 4) return null;

  // 1) Simplificación de Douglas–Peucker del polígono cerrado.
  let a = 0, b = 0, far = -1;
  for (let i = 0; i < m; i++) {
    for (let j = i + 1; j < m; j++) {
      const d = dist(hull[i], hull[j]);
      if (d > far) { far = d; a = i; b = j; }
    }
  }
  const chain = (from, to) => {
    const out = [];
    for (let idx = from; ; idx = (idx + 1) % m) {
      out.push(hull[idx]);
      if (idx === to) break;
    }
    return out;
  };
  const eps = 0.02 * diag;
  const i1 = dpIndices(chain(a, b), eps);
  const i2 = dpIndices(chain(b, a), eps);
  const n1 = chain(a, b).length;
  const n2 = chain(b, a).length;
  const verts = [];
  for (let k = 0; k < i1.length - 1; k++) verts.push((a + i1[k]) % m);
  for (let k = 0; k < i2.length - 1; k++) verts.push((b + i2[k]) % m);

  if (verts.length === 4 && new Set(verts).size === 4) {
    // 2) Refinado: ajustar cada lado con todos los puntos del hull de su arco.
    const lines = [];
    for (let k = 0; k < 4; k++) {
      const from = verts[k];
      const to = verts[(k + 1) % 4];
      const arc = [];
      for (let idx = from; ; idx = (idx + 1) % m) {
        arc.push(hull[idx]);
        if (idx === to) break;
      }
      if (arc.length < 3) arc.push(...arc); // lado de 1 vértice: no debería pasar
      lines.push(fitLine(arc));
    }
    const corners = [];
    let ok = true;
    for (let k = 0; k < 4; k++) {
      const p = intersectLines(lines[(k + 3) % 4], lines[k]);
      if (!p || !isFinite(p[0]) || !isFinite(p[1])) { ok = false; break; }
      corners.push(p);
    }
    if (ok) {
      const ordered = orderQuad(corners);
      const area = polygonArea(ordered);
      if (isConvexQuad(ordered) && area > hullArea * 0.75 && area < hullArea * 1.35) return ordered;
    }
  }

  // 3) Fallback: extremos en las cuatro diagonales.
  const dirs = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
  const ext = dirs.map(([dx, dy]) => {
    let bi = 0, bv = -Infinity;
    for (let i = 0; i < m; i++) {
      const v = hull[i][0] * dx + hull[i][1] * dy;
      if (v > bv) { bv = v; bi = i; }
    }
    return hull[bi];
  });
  if (new Set(ext.map((p) => p.join(','))).size !== 4) return null;
  const ordered = orderQuad(ext);
  if (!isConvexQuad(ordered)) return null;
  if (polygonArea(ordered) < hullArea * 0.72) return null;
  return ordered;
}

/** Índices conservados por Douglas–Peucker (incluye extremos). */
function dpIndices(pts, eps) {
  const n = pts.length;
  if (n < 3) return pts.map((_, i) => i);
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [i, j] = stack.pop();
    if (j - i < 2) continue;
    const ax = pts[i][0], ay = pts[i][1], bx = pts[j][0], by = pts[j][1];
    const ex = bx - ax, ey = by - ay;
    const len = Math.hypot(ex, ey) || 1e-9;
    let best = -1, bi = -1;
    for (let k = i + 1; k < j; k++) {
      const d = Math.abs((pts[k][0] - ax) * ey - (pts[k][1] - ay) * ex) / len;
      if (d > best) { best = d; bi = k; }
    }
    if (best > eps) {
      keep[bi] = 1;
      stack.push([i, bi], [bi, j]);
    }
  }
  const out = [];
  for (let k = 0; k < n; k++) if (keep[k]) out.push(k);
  return out;
}

// ───────────────────────────── Rectificación métrica ─────────────────────────────

/**
 * Calcula la homografía ortofoto→imagen y la geometría de la ortofoto (px/mm = S).
 * `opts.mode`:
 *   - 'on' (defecto, folio): ortofoto del folio + margen; apta para segmentar el pie encima.
 *   - 'beside' (folio al lado): ventana ampliada alrededor del folio; puntos manuales.
 *   - 'card' (tarjeta/DNI): ventana ampliada alrededor de la tarjeta; puntos manuales.
 * La referencia ocupa (0..W, 0..H) en mm; la ortofoto cubre `vx0..vx0+vw`, `vy0..vy0+vh`.
 */
export function computeCalibration(corners, paper, opts = {}) {
  const c = orderQuad(corners);
  const horiz = dist(c[0], c[1]) + dist(c[3], c[2]);
  const vert = dist(c[0], c[3]) + dist(c[1], c[2]);
  const W = paper.widthMm;
  const H = paper.heightMm;
  const mode = opts.mode === 'beside' || opts.mode === 'card' ? opts.mode : 'on';
  // `rotate`: true fuerza la referencia tumbada (lado largo horizontal en la foto),
  // false la fuerza vertical, undefined lo deduce (fiable con cámara casi paralela al suelo).
  const rotated = opts.rotate === undefined ? horiz > vert : !!opts.rotate;
  let view, S;
  if (mode === 'card') {
    view = CARD_VIEW;
    S = 4;
  } else if (mode === 'beside') {
    view = { vx0: -VIEW_BESIDE_PAD_X, vy0: -VIEW_BESIDE_PAD_Y, vw: W + 2 * VIEW_BESIDE_PAD_X, vh: H + 2 * VIEW_BESIDE_PAD_Y };
    S = Math.max(W, H) > 350 ? 2.5 : 3;
  } else {
    view = { vx0: -MARGIN_MM, vy0: -MARGIN_MM, vw: W + 2 * MARGIN_MM, vh: H + 2 * MARGIN_MM };
    S = Math.max(W, H) > 350 ? 3 : 4;
  }
  if (opts.S) S = opts.S;
  const X = (mm) => (mm - view.vx0) * S;
  const Y = (mm) => (mm - view.vy0) * S;
  const outW = Math.round(view.vw * S);
  const outH = Math.round(view.vh * S);
  const x0 = X(0), y0 = Y(0), x1 = X(W), y1 = Y(H);
  const rectPts = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  // Si el lado largo de la referencia está en horizontal en la foto, giramos la ortofoto.
  const imgPts = rotated ? [c[0], c[3], c[2], c[1]] : c;
  const Hm = homography(rectPts, imgPts);
  return {
    H: Hm, outW, outH, S, M: MARGIN_MM, paperW: W, paperH: H,
    x0, y0, x1, y1,
    vx0: view.vx0, vy0: view.vy0, vw: view.vw, vh: view.vh,
    paperQuad: c,
    rotated,
    autoRotated: opts.rotate === undefined,
    mode,
    refW: W, refH: H,
  };
}

/** Cuadrilátero inicial centrado con la proporción de la referencia (para tarjeta o folio). */
export function defaultQuadFor(ref, w, h) {
  const aspect = ref.widthMm / ref.heightMm;
  const availW = w * 0.8, availH = h * 0.8;
  let qh = availH, qw = qh * aspect;
  if (qw > availW) { qw = availW; qh = qw / aspect; }
  const cx = (w - 1) / 2, cy = (h - 1) / 2;
  return [[cx - qw / 2, cy - qh / 2], [cx + qw / 2, cy - qh / 2], [cx + qw / 2, cy + qh / 2], [cx - qw / 2, cy + qh / 2]];
}

/** Genera la ortofoto (RGBA) a partir de la imagen original. */
export function rectify(srcImageData, cal) {
  return warp(srcImageData, cal.H, cal.outW, cal.outH);
}

// ───────────────────────────── Segmentación y medición ─────────────────────────────

/**
 * Segmenta el pie dentro del folio y mide su eje mayor.
 * rect: ortofoto { data, width, height }; cal: salida de computeCalibration.
 * Devuelve { ok, heel, toe, lengthCm, areaCm2, touchingEdge, aspect, confidence }
 * con heel/toe en píxeles de la ortofoto.
 */
export function measureFoot(rect, cal) {
  if (cal.mode && cal.mode !== 'on') return { ok: false };
  const { data, width } = rect;
  const S = cal.S;
  const inset = Math.round(2 * S);
  const rx0 = cal.x0 + inset;
  const ry0 = cal.y0 + inset;
  const rx1 = cal.x1 - inset;
  const ry1 = cal.y1 - inset;
  const rw = rx1 - rx0;
  const rh = ry1 - ry0;
  if (rw < 16 || rh < 16) return { ok: false };

  // Color de referencia del papel: 4 parches en las esquinas del área útil.
  const p = Math.round(9 * S);
  const patchPts = [];
  for (let y = 0; y < p; y++) {
    for (let x = 0; x < p; x++) {
      patchPts.push([rx0 + x, ry0 + y], [rx1 - 1 - x, ry0 + y], [rx0 + x, ry1 - 1 - y], [rx1 - 1 - x, ry1 - 1 - y]);
    }
  }
  const nP = patchPts.length;
  const ys = new Float32Array(nP), cbs = new Float32Array(nP), crs = new Float32Array(nP);
  for (let i = 0; i < nP; i++) {
    const [x, y] = patchPts[i];
    const o = (y * width + x) * 4;
    const r = data[o], g = data[o + 1], b = data[o + 2];
    ys[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    cbs[i] = -0.168736 * r - 0.331264 * g + 0.5 * b;
    crs[i] = 0.5 * r - 0.418688 * g - 0.081312 * b;
  }
  ys.sort();
  cbs.sort();
  crs.sort();
  const mid = nP >> 1;
  const Yp = ys[mid], Cbp = cbs[mid], Crp = crs[mid];
  if (Yp < 70) return { ok: false }; // papel demasiado oscuro / no es papel

  // Máscara bruta: crominancia distinta del papel o mucho más oscuro que él.
  const m0 = new Uint8Array(rw * rh);
  let k = 0;
  for (let y = 0; y < rh; y++) {
    let o = ((ry0 + y) * width + rx0) * 4;
    for (let x = 0; x < rw; x++, o += 4, k++) {
      const r = data[o], g = data[o + 1], b = data[o + 2];
      const Y = 0.299 * r + 0.587 * g + 0.114 * b;
      const cb = -0.168736 * r - 0.331264 * g + 0.5 * b;
      const cr = 0.5 * r - 0.418688 * g - 0.081312 * b;
      const dcb = cb - Cbp, dcr = cr - Crp;
      const cd2 = dcb * dcb + dcr * dcr;
      const ratio = Y / Yp;
      if (cd2 > 100 || ratio < 0.6 || (cd2 > 42.25 && ratio < 0.86)) m0[k] = 1;
    }
  }

  // Cierre morfológico (radio 2 px) para unir ruido y cerrar huecos finos.
  const m1 = closeMask(m0, rw, rh, 2);

  // Componente conexa mayor.
  const label = new Int32Array(rw * rh);
  const stack = new Int32Array(rw * rh);
  const minArea = 30 * S * S; // 30 cm²
  let bestId = 0, bestArea = 0, next = 0;
  for (let s = 0; s < rw * rh; s++) {
    if (!m1[s] || label[s]) continue;
    next++;
    let sp = 0;
    stack[sp++] = s;
    label[s] = next;
    let area = 0;
    while (sp) {
      const q = stack[--sp];
      area++;
      const x = q % rw;
      const y = (q / rw) | 0;
      if (x > 0 && m1[q - 1] && !label[q - 1]) { label[q - 1] = next; stack[sp++] = q - 1; }
      if (x < rw - 1 && m1[q + 1] && !label[q + 1]) { label[q + 1] = next; stack[sp++] = q + 1; }
      if (y > 0 && m1[q - rw] && !label[q - rw]) { label[q - rw] = next; stack[sp++] = q - rw; }
      if (y < rh - 1 && m1[q + rw] && !label[q + rw]) { label[q + rw] = next; stack[sp++] = q + rw; }
    }
    if (area >= minArea && area < rw * rh * 0.65 && area > bestArea) { bestArea = area; bestId = next; }
  }
  if (!bestId) return { ok: false };

  // Máscara de la componente + detección de borde + relleno de huecos.
  const m2 = new Uint8Array(rw * rh);
  let touchingEdge = false;
  for (let q = 0; q < rw * rh; q++) {
    if (label[q] !== bestId) continue;
    m2[q] = 1;
    const x = q % rw;
    const y = (q / rw) | 0;
    if (x === 0 || y === 0 || x === rw - 1 || y === rh - 1) touchingEdge = true;
  }
  const outside = new Uint8Array(rw * rh);
  let sp = 0;
  const pushOutside = (q) => { if (!m2[q] && !outside[q]) { outside[q] = 1; stack[sp++] = q; } };
  for (let x = 0; x < rw; x++) { pushOutside(x); pushOutside((rh - 1) * rw + x); }
  for (let y = 0; y < rh; y++) { pushOutside(y * rw); pushOutside(y * rw + rw - 1); }
  while (sp) {
    const q = stack[--sp];
    const x = q % rw;
    const y = (q / rw) | 0;
    if (x > 0) pushOutside(q - 1);
    if (x < rw - 1) pushOutside(q + 1);
    if (y > 0) pushOutside(q - rw);
    if (y < rh - 1) pushOutside(q + rw);
  }
  const mask = new Uint8Array(rw * rh);
  for (let q = 0; q < rw * rh; q++) {
    if (m2[q] || !outside[q]) mask[q] = 1;
  }
  return measureMask(mask, rw, rh, S, rx0, ry0, touchingEdge);
}

/**
 * Mide el eje mayor de una máscara binaria (pie o plantilla) dentro de una región de la
 * ortofoto. rx0/ry0 son el origen de la región en px de la ortofoto.
 */
function measureMask(mask, rw, rh, S, rx0, ry0, touchingEdge) {
  let areaPx = 0;
  for (let q = 0; q < rw * rh; q++) if (mask[q]) areaPx++;

  // Puntos de contorno.
  const bx = [], by = [];
  for (let y = 0; y < rh; y++) {
    for (let x = 0, q = y * rw; x < rw; x++, q++) {
      if (!mask[q]) continue;
      if (x === 0 || y === 0 || x === rw - 1 || y === rh - 1 ||
          !mask[q - 1] || !mask[q + 1] || !mask[q - rw] || !mask[q + rw]) {
        bx.push(x);
        by.push(y);
      }
    }
  }
  const nb = bx.length;
  if (nb < 20) return { ok: false };

  // Eje principal por PCA sobre el contorno.
  let mx = 0, my = 0;
  for (let i = 0; i < nb; i++) { mx += bx[i]; my += by[i]; }
  mx /= nb; my /= nb;
  let cxx = 0, cyy = 0, cxy = 0;
  for (let i = 0; i < nb; i++) {
    const dx = bx[i] - mx, dy = by[i] - my;
    cxx += dx * dx; cyy += dy * dy; cxy += dx * dy;
  }
  const th0 = 0.5 * Math.atan2(2 * cxy, cxx - cyy);

  // Longitud = diámetro (máxima extensión) buscando ±14° alrededor del eje PCA.
  let bestTh = th0, bestSpan = -1;
  const steps = 57;
  for (let s = 0; s < steps; s++) {
    const th = th0 + (-14 + s * 0.5) * Math.PI / 180;
    const ux = Math.cos(th), uy = Math.sin(th);
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < nb; i++) {
      const t = bx[i] * ux + by[i] * uy;
      if (t < lo) lo = t;
      if (t > hi) hi = t;
    }
    if (hi - lo > bestSpan) { bestSpan = hi - lo; bestTh = th; }
  }
  const ux = Math.cos(bestTh), uy = Math.sin(bestTh);
  const vx = -uy, vy = ux;
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < nb; i++) {
    const t = bx[i] * ux + by[i] * uy;
    if (t < lo) lo = t;
    if (t > hi) hi = t;
  }
  const band = 0.6 * S; // 0,6 mm
  const collectEnd = (atMax) => {
    let sx = 0, sy = 0, sw = 0;
    for (let i = 0; i < nb; i++) {
      const t = bx[i] * ux + by[i] * uy;
      if (atMax ? t >= hi - band : t <= lo + band) {
        const w = 1 + (atMax ? t - (hi - band) : (lo + band) - t) / band;
        sx += bx[i] * w; sy += by[i] * w; sw += w;
      }
    }
    return [sx / sw, sy / sw];
  };
  const endA = collectEnd(true);
  const endB = collectEnd(false);

  // ¿Qué extremo es la punta? El antepié es más ancho que el talón.
  const span = hi - lo;
  const widthAt = (t0) => {
    let vlo = Infinity, vhi = -Infinity;
    for (let i = 0; i < nb; i++) {
      const t = bx[i] * ux + by[i] * uy;
      if (Math.abs(t - t0) > span * 0.03) continue;
      const v = bx[i] * vx + by[i] * vy;
      if (v < vlo) vlo = v;
      if (v > vhi) vhi = v;
    }
    return vhi > vlo ? vhi - vlo : 0;
  };
  const wHi = widthAt(hi - span * 0.15);
  const wLo = widthAt(lo + span * 0.15);
  const toeEnd = wHi >= wLo ? endA : endB;
  const heelEnd = wHi >= wLo ? endB : endA;

  const lengthCm = span / S / 10;
  const areaCm2 = areaPx / (S * S) / 100;
  const avgWidthCm = (areaCm2 * 100) / (lengthCm * 10) / 10;
  const aspect = lengthCm / avgWidthCm;
  const confidence = (!touchingEdge && areaCm2 >= 40 && areaCm2 <= 420 && aspect >= 1.6 && aspect <= 4.6) ? 'alta' : 'media';

  return {
    ok: true,
    toe: { x: rx0 + toeEnd[0], y: ry0 + toeEnd[1] },
    heel: { x: rx0 + heelEnd[0], y: ry0 + heelEnd[1] },
    lengthCm,
    areaCm2,
    touchingEdge,
    aspect,
    confidence,
  };
}

/** Resuelve un sistema 3×3 (array fila mayor) por eliminación gaussiana con pivote. */
function solve3(M, v) {
  const a = M.slice(), b = v.slice();
  for (let c = 0; c < 3; c++) {
    let p = c;
    for (let r = c + 1; r < 3; r++) if (Math.abs(a[r * 3 + c]) > Math.abs(a[p * 3 + c])) p = r;
    if (Math.abs(a[p * 3 + c]) < 1e-12) return null;
    if (p !== c) {
      for (let k = 0; k < 3; k++) { const t = a[c * 3 + k]; a[c * 3 + k] = a[p * 3 + k]; a[p * 3 + k] = t; }
      const t = b[c]; b[c] = b[p]; b[p] = t;
    }
    for (let r = c + 1; r < 3; r++) {
      const f = a[r * 3 + c] / a[c * 3 + c];
      for (let k = c; k < 3; k++) a[r * 3 + k] -= f * a[c * 3 + k];
      b[r] -= f * b[c];
    }
  }
  const x = [0, 0, 0];
  for (let r = 2; r >= 0; r--) {
    let s = b[r];
    for (let k = r + 1; k < 3; k++) s -= a[r * 3 + k] * x[k];
    x[r] = s / a[r * 3 + r];
  }
  return x;
}

/**
 * Modelo de color del suelo en una región: planos Y(x,y), Cb(x,y), Cr(x,y) ajustados por
 * mínimos cuadrados (con una pasada de descarte de atípicos). Absorbe iluminación y viñeteo.
 */
function fitFloorColor(data, width, rx0, ry0, rw, rh) {
  const nx = Math.max(2, Math.floor(rw / 3));
  const ny = Math.max(2, Math.floor(rh / 3));
  const m = nx * ny;
  const Xn = new Float32Array(m), Yn = new Float32Array(m);
  const Yc = new Float32Array(m), Cb = new Float32Array(m), Cr = new Float32Array(m);
  let k = 0;
  for (let j = 0; j < ny; j++) {
    const y = ry0 + Math.round((j + 0.5) * rh / ny);
    const yn = ((j + 0.5) / ny) * 2 - 1;
    for (let i = 0; i < nx; i++, k++) {
      const x = rx0 + Math.round((i + 0.5) * rw / nx);
      const o = (y * width + x) * 4;
      const r = data[o], g = data[o + 1], b = data[o + 2];
      Xn[k] = ((i + 0.5) / nx) * 2 - 1;
      Yn[k] = yn;
      Yc[k] = 0.299 * r + 0.587 * g + 0.114 * b;
      Cb[k] = -0.168736 * r - 0.331264 * g + 0.5 * b;
      Cr[k] = 0.5 * r - 0.418688 * g - 0.081312 * b;
    }
  }
  const med = (arr) => { const s = Float32Array.from(arr).sort(); return s[s.length >> 1]; };
  const Y0 = med(Yc), Cb0 = med(Cb), Cr0 = med(Cr);
  const fit = (pred) => {
    const M = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    const vY = [0, 0, 0], vB = [0, 0, 0], vR = [0, 0, 0];
    let cnt = 0;
    for (let t = 0; t < m; t++) {
      if (!pred(t)) continue;
      const bx = [1, Xn[t], Yn[t]];
      for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 3; c++) M[r * 3 + c] += bx[r] * bx[c];
        vY[r] += bx[r] * Yc[t]; vB[r] += bx[r] * Cb[t]; vR[r] += bx[r] * Cr[t];
      }
      cnt++;
    }
    if (cnt < m * 0.3) return null;
    const pY = solve3(M, vY), pB = solve3(M, vB), pR = solve3(M, vR);
    if (!pY || !pB || !pR) return null;
    return { pY, pB, pR };
  };
  let model = fit((t) => {
    const dcb = Cb[t] - Cb0, dcr = Cr[t] - Cr0;
    return Math.abs(Yc[t] / Math.max(1, Y0) - 1) < 0.16 && dcb * dcb + dcr * dcr < 80;
  });
  if (!model) return null;
  const inlier = (t) => {
    const x = Xn[t], y = Yn[t];
    const eY = Yc[t] - (model.pY[0] + model.pY[1] * x + model.pY[2] * y);
    const eB = Cb[t] - (model.pB[0] + model.pB[1] * x + model.pB[2] * y);
    const eR = Cr[t] - (model.pR[0] + model.pR[1] * x + model.pR[2] * y);
    return Math.abs(eY) < Math.max(9, 0.1 * Y0) && eB * eB + eR * eR < 36;
  };
  const model2 = fit(inlier);
  if (model2) model = model2;
  return model;
}

/**
 * Segmenta una región de suelo de la ortofoto (sin la referencia) y mide el pie que contiene.
 * Devuelve el mismo formato que measureFoot (más `score`) o null si no hay un pie claro.
 */
function segmentFloorRegion(rect, rx0, ry0, rw, rh, S) {
  const { data, width } = rect;
  if (rw < 48 || rh < 48) return null;
  const model = fitFloorColor(data, width, rx0, ry0, rw, rh);
  if (!model) return null;

  // Máscara bruta: crominancia distinta del suelo o luminancia muy distinta.
  const m0 = new Uint8Array(rw * rh);
  for (let y = 0; y < rh; y++) {
    const yn = ((y + 0.5) / rh) * 2 - 1;
    let o = ((ry0 + y) * width + rx0) * 4;
    const k = y * rw;
    for (let x = 0; x < rw; x++, o += 4) {
      const xn = ((x + 0.5) / rw) * 2 - 1;
      const yp = model.pY[0] + model.pY[1] * xn + model.pY[2] * yn;
      const cbp = model.pB[0] + model.pB[1] * xn + model.pB[2] * yn;
      const crp = model.pR[0] + model.pR[1] * xn + model.pR[2] * yn;
      const r = data[o], g = data[o + 1], b = data[o + 2];
      const Y = 0.299 * r + 0.587 * g + 0.114 * b;
      const cb = -0.168736 * r - 0.331264 * g + 0.5 * b;
      const cr = 0.5 * r - 0.418688 * g - 0.081312 * b;
      const ratio = Y / Math.max(1, yp);
      // Una sombra del suelo multiplica todos los canales por un factor: la crominancia
      // esperada se escala con la luminancia y así la sombra no se confunde con el pie.
      const sh = ratio < 1 ? Math.max(0.35, ratio) : 1;
      const dcb = cb - cbp * sh, dcr = cr - crp * sh;
      const cd2 = dcb * dcb + dcr * dcr;
      if (cd2 > 90 || ratio < 0.42 || ratio > 1.3 || (cd2 > 45 && (ratio < 0.8 || ratio > 1.22))) m0[k + x] = 1;
    }
  }
  const m1 = closeMask(m0, rw, rh, Math.max(2, Math.round(0.4 * S)));

  // Componente mayor sin tocar el borde de la región (un pie cortado no se puede medir solo).
  const label = new Int32Array(rw * rh);
  const stack = new Int32Array(rw * rh);
  const minArea = 30 * S * S;
  let bestId = 0, bestArea = 0, next = 0, bestTouch = false;
  for (let s = 0; s < rw * rh; s++) {
    if (!m1[s] || label[s]) continue;
    next++;
    let sp = 0;
    stack[sp++] = s;
    label[s] = next;
    let area = 0, touch = false;
    while (sp) {
      const q = stack[--sp];
      area++;
      const x = q % rw, y = (q / rw) | 0;
      if (x === 0 || y === 0 || x === rw - 1 || y === rh - 1) touch = true;
      if (x > 0 && m1[q - 1] && !label[q - 1]) { label[q - 1] = next; stack[sp++] = q - 1; }
      if (x < rw - 1 && m1[q + 1] && !label[q + 1]) { label[q + 1] = next; stack[sp++] = q + 1; }
      if (y > 0 && m1[q - rw] && !label[q - rw]) { label[q - rw] = next; stack[sp++] = q - rw; }
      if (y < rh - 1 && m1[q + rw] && !label[q + rw]) { label[q + rw] = next; stack[sp++] = q + rw; }
    }
    if (area >= minArea && area < rw * rh * 0.72 && area > bestArea) { bestArea = area; bestId = next; bestTouch = touch; }
  }
  if (!bestId) return null;

  const m2 = new Uint8Array(rw * rh);
  for (let q = 0; q < rw * rh; q++) if (label[q] === bestId) m2[q] = 1;
  const outside = new Uint8Array(rw * rh);
  let sp = 0;
  const push = (q) => { if (!m2[q] && !outside[q]) { outside[q] = 1; stack[sp++] = q; } };
  for (let x = 0; x < rw; x++) { push(x); push((rh - 1) * rw + x); }
  for (let y = 0; y < rh; y++) { push(y * rw); push(y * rw + rw - 1); }
  while (sp) {
    const q = stack[--sp];
    const x = q % rw, y = (q / rw) | 0;
    if (x > 0) push(q - 1);
    if (x < rw - 1) push(q + 1);
    if (y > 0) push(q - rw);
    if (y < rh - 1) push(q + rw);
  }
  const mask = new Uint8Array(rw * rh);
  for (let q = 0; q < rw * rh; q++) if (m2[q] || !outside[q]) mask[q] = 1;

  const res = measureMask(mask, rw, rh, S, rx0, ry0, bestTouch);
  if (!res.ok || res.touchingEdge) return null;
  // Un pie (o plantilla) mide entre 15 y 36 cm, con 4,5–17 cm de ancho medio.
  if (res.lengthCm < 15 || res.lengthCm > 36) return null;
  const widthCm = res.areaCm2 / res.lengthCm;
  if (widthCm < 4.5 || widthCm > 17 || res.aspect < 1.7 || res.aspect > 6.5) return null;
  if (res.areaCm2 < 35 || res.areaCm2 > 520) return null;
  const score = 1 - Math.abs(res.aspect - 2.8) * 0.05 + Math.min(0.2, bestArea / (rw * rh));
  return { ...res, confidence: 'media', score };
}

/**
 * Mide el pie (o una plantilla) apoyado en el SUELO junto a la referencia (tarjeta o folio),
 * a partir de la ortofoto ampliada. Prueba el lado derecho (convención) y el izquierdo.
 * Best-effort: si algo no cuadra devuelve { ok: false } y la interfaz usa los puntos manuales.
 */
export function measureFloorFoot(rect, cal) {
  if (cal.mode !== 'card' && cal.mode !== 'beside') return { ok: false };
  const { S, vx0, vw, vh, refW, outW } = cal;
  const ry0 = Math.round(2 * S);
  const rh = Math.round((vh - 4) * S);
  const gap = 2.5; // mm de margen respecto a la referencia
  const spans = [
    [(refW + gap - vx0) * S, (vw - 2) * S], // derecha de la referencia
    [2 * S, (-gap - vx0) * S],              // izquierda de la referencia
  ];
  let best = null;
  for (const [a, b] of spans) {
    const rx0 = Math.max(0, Math.round(a));
    const rx1 = Math.min(outW, Math.round(b));
    if (rx1 - rx0 < 40 * S) continue;
    const r = segmentFloorRegion(rect, rx0, ry0, rx1 - rx0, rh, S);
    if (r && (!best || r.score > best.score)) best = r;
  }
  if (!best) return { ok: false };
  return best;
}

/** Marcadores por defecto (modo manual), separados 24 cm. En tarjeta: a su derecha. */
export function defaultMarkers(cal) {
  const half = 120 * cal.S; // 12 cm = 120 mm a cada lado → 24 cm entre puntos
  if (cal.mode === 'card') {
    // Junto a la tarjeta y en paralelo a su lado largo (convención: pie a la derecha).
    const cx = (cal.refW + 12 + 52 - cal.vx0) * cal.S;
    const cy = (cal.refH / 2 - cal.vy0) * cal.S;
    return {
      heel: { x: cx, y: Math.min(cal.outH - 4, cy + half) },
      toe: { x: cx, y: Math.max(4, cy - half) },
      manual: true,
    };
  }
  const cx = cal.outW / 2;
  const cy = cal.outH / 2;
  return {
    heel: { x: cx, y: Math.min(cal.outH - 4, cy + half) },
    toe: { x: cx, y: Math.max(4, cy - half) },
    manual: true,
  };
}

/** Distancia entre dos puntos de la ortofoto en cm. */
export function distanceCm(a, b, S) {
  return dist([a.x, a.y], [b.x, b.y]) / S / 10;
}

/** Cierre morfológico separable (dilatación y erosión de radio r). */
function closeMask(src, w, h, r) {
  const dil = boxOp(src, w, h, r, true);
  return boxOp(dil, w, h, r, false);
}

function boxOp(src, w, h, r, dilate) {
  const tmp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);
  const win = 2 * r + 1;
  // En los bordes se replica el píxel extremo: así una forma que toca el borde
  // del área útil sigue tocándolo tras el cierre morfológico.
  const cl = (i, n) => (i < 0 ? 0 : i >= n ? n - 1 : i);
  // Horizontal
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let count = 0;
    for (let x = -r; x <= r; x++) count += src[row + cl(x, w)];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = dilate ? (count > 0 ? 1 : 0) : (count === win ? 1 : 0);
      count += src[row + cl(x + r + 1, w)] - src[row + cl(x - r, w)];
    }
  }
  // Vertical
  for (let x = 0; x < w; x++) {
    let count = 0;
    for (let y = -r; y <= r; y++) count += tmp[cl(y, h) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = dilate ? (count > 0 ? 1 : 0) : (count === win ? 1 : 0);
      count += tmp[cl(y + r + 1, h) * w + x] - tmp[cl(y - r, h) * w + x];
    }
  }
  return out;
}
