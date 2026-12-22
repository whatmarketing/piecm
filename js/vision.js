// Visión: detección del folio, rectificación a ortofoto métrica y medición del pie.
import {
  homography, applyH, warp, convexHull, polygonArea, orderQuad, isConvexQuad,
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

/**
 * Mapa de bordes de color: suaviza [1 2 1]/4 en x e y, aplica Sobel por canal RGB y se queda
 * con el canal de mayor gradiente (detecta igual tarjetas claras, oscuras o de color).
 * `dir`: 0 borde vertical, 1 diagonal "\", 2 horizontal, 3 diagonal "/" (para no-máximos).
 */
export function cardEdgeMap(data, w, h) {
  const n = w * h;
  const mag = new Float32Array(n);
  const dir = new Uint8Array(n);
  const ang = new Uint8Array(n); // normal del gradiente en [0, π) cuantizada a 0..255
  const mk = () => [new Float32Array(w), new Float32Array(w), new Float32Array(w)];
  const rowU = mk(), rowM = mk(), rowD = mk();
  const hblur = (y, out) => {
    const yy = y < 0 ? 0 : y >= h ? h - 1 : y;
    const base = yy * w * 4;
    const R = out[0], G = out[1], B = out[2];
    for (let x = 0; x < w; x++) {
      const xm = x > 0 ? x - 1 : 0, xp = x < w - 1 ? x + 1 : w - 1;
      const a = base + xm * 4, b = base + x * 4, c = base + xp * 4;
      R[x] = (data[a] + 2 * data[b] + data[c]) * 0.25;
      G[x] = (data[a + 1] + 2 * data[b + 1] + data[c + 1]) * 0.25;
      B[x] = (data[a + 2] + 2 * data[b + 2] + data[c + 2]) * 0.25;
    }
  };
  hblur(0, rowU); hblur(0, rowM);
  for (let y = 0; y < h; y++) {
    hblur(y + 1, rowD);
    const UR = rowU[0], UG = rowU[1], UB = rowU[2];
    const MR = rowM[0], MG = rowM[1], MB = rowM[2];
    const DR = rowD[0], DG = rowD[1], DB = rowD[2];
    const yi = y * w;
    for (let x = 1; x < w - 1; x++) {
      const xm = x - 1, xp = x + 1;
      let gx = UR[xp] + 2 * MR[xp] + DR[xp] - UR[xm] - 2 * MR[xm] - DR[xm];
      let gy = DR[xm] + 2 * DR[x] + DR[xp] - UR[xm] - 2 * UR[x] - UR[xp];
      let best = gx * gx + gy * gy, gxb = gx, gyb = gy;
      gx = UG[xp] + 2 * MG[xp] + DG[xp] - UG[xm] - 2 * MG[xm] - DG[xm];
      gy = DG[xm] + 2 * DG[x] + DG[xp] - UG[xm] - 2 * UG[x] - UG[xp];
      if (gx * gx + gy * gy > best) { best = gx * gx + gy * gy; gxb = gx; gyb = gy; }
      gx = UB[xp] + 2 * MB[xp] + DB[xp] - UB[xm] - 2 * MB[xm] - DB[xm];
      gy = DB[xm] + 2 * DB[x] + DB[xp] - UB[xm] - 2 * UB[x] - UB[xp];
      if (gx * gx + gy * gy > best) { best = gx * gx + gy * gy; gxb = gx; gyb = gy; }
      const i = yi + x;
      mag[i] = Math.sqrt(best);
      const ax = gxb < 0 ? -gxb : gxb, ay = gyb < 0 ? -gyb : gyb;
      dir[i] = ay < ax * 0.4142 ? 0 : ax < ay * 0.4142 ? 2 : (gxb * gyb > 0 ? 1 : 3);
      // Normal del gradiente (mod π) con atan2 aproximado: error < 0,5° y sin Math.atan2.
      {
        const sx = gxb >= 0 ? gxb : -gxb, sy = gxb >= 0 ? gyb : -gyb;
        const asx = sx < 0 ? -sx : sx, asy = sy < 0 ? -sy : sy;
        let t, at;
        if (asx >= asy) {
          t = asy > 0 ? sy / (sx || 1) : 0;
          const t2 = t * t;
          at = t * (0.999866 + t2 * (-0.3302995 + t2 * (0.180141 + t2 * (-0.085133 + t2 * 0.0208351))));
        } else {
          t = asx / (asy || 1);
          const t2 = t * t;
          at = t * (0.999866 + t2 * (-0.3302995 + t2 * (0.180141 + t2 * (-0.085133 + t2 * 0.0208351))));
          at = sy > 0 ? 1.5707963 - at : at - 1.5707963;
        }
        if (at < 0) at += 3.14159265;
        if (at >= 3.14159265) at -= 3.14159265;
        ang[i] = Math.round(at * 81.17) & 255; // at/π * 255 ≈ at * 81,17
      }
    }
    // deslizar las filas suavizadas (arriba ← medio ← abajo)
    for (let c = 0; c < 3; c++) {
      const t = rowU[c]; rowU[c] = rowM[c]; rowM[c] = rowD[c]; rowD[c] = t;
    }
  }
  return { mag, dir, ang };
}

/** Percentil `frac` (0..1) contando desde el valor más bajo del histograma. */
function gradientPercentile(hist, total, frac) {
  let acc = 0;
  const target = total * frac;
  for (let t = 0; t < hist.length; t++) {
    acc += hist[t];
    if (acc >= target) return t;
  }
  return hist.length - 1;
}

/** Supresión de no-máximos en la dirección del gradiente: deja bordes de 1 px. */
function thinEdges(mag, dir, w, h, thr) {
  const on = new Uint8Array(w * h);
  const idx = [];
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const i = row + x, m = mag[i];
      if (m <= thr) continue;
      const d = dir[i];
      let a, b;
      if (d === 0) { a = i - 1; b = i + 1; }
      else if (d === 2) { a = i - w; b = i + w; }
      else if (d === 1) { a = i - w - 1; b = i + w + 1; }
      else { a = i - w + 1; b = i + w - 1; }
      if (m >= mag[a] && m >= mag[b] && (m > mag[a] || m > mag[b])) { on[i] = 1; idx.push(i); }
    }
  }
  return { on, idx };
}

/** Ángulo (0..π/2) entre las direcciones de dos rectas. */
function lineAngleBetween(a, b) {
  let c = Math.abs(a.dx * b.dx + a.dy * b.dy);
  if (c > 1) c = 1;
  return Math.acos(c);
}

/**
 * Segmentos rectos con Hough ORIENTADO: cada píxel de borde vota solo por las rectas cuya
 * normal coincide con la dirección de su gradiente (±2°), no por las 180 direcciones. El
 * ruido apenas crea votos y cada lado de la tarjeta —aunque el suelo tenga juntas, texturas
 * o líneas que lo crucen— sale como una recta propia. El pico se refina por PCA.
 */
function houghSegments(onIdx, ang, w, h, opts) {
  const { nt, minVotes, maxLines, minLen } = opts;
  const halfDeg = opts.halfDeg || 4;
  const halfWin = Math.max(3, Math.round((halfDeg * nt) / 180));
  const q3 = Math.max(1, Math.round(halfWin / 2));
  const cx = w / 2, cy = h / 2;
  const R = Math.ceil(Math.hypot(w, h) / 2) + 2;
  const nr = 2 * R + 1;
  const acc = new Uint16Array(nt * nr);
  const cosT = new Float32Array(nt), sinT = new Float32Array(nt);
  for (let t = 0; t < nt; t++) {
    const a = (t * Math.PI) / nt;
    cosT[t] = Math.cos(a);
    sinT[t] = Math.sin(a);
  }
  const angs = new Float32Array(onIdx.length);
  const kStep = Math.PI / 255;
  for (let k = 0; k < onIdx.length; k++) {
    const p = onIdx[k];
    const x = p % w, y = (p / w) | 0;
    // Normal sin signo en [0, π) calculada sobre el mapa suavizado (cardEdgeMap): el borde
    // de una tarjeta puede tener dos flancos con gradientes opuestos (bisel, sombra) y
    // ambos deben sumar al mismo pico. El cruce de 0/π se trata con ρ invertido abajo.
    const a = ang[p] * kStep;
    angs[k] = a;
    const t0 = Math.round((a / Math.PI) * nt) % nt;
    const xx = x - cx, yy = y - cy;
    // Ventana angular ±4° (triangular): la normal por píxel varía unos grados a lo largo
    // de un lado por ruido, desenfoque y discretización; así los votos se concentran.
    for (let dt = -halfWin; dt <= halfWin; dt++) {
      const ad = dt < 0 ? -dt : dt;
      const t = (t0 + dt + nt) % nt;
      const r = Math.round(xx * cosT[t] + yy * sinT[t]) + R;
      if (r >= 0 && r < nr) acc[t * nr + r] += ad === 0 ? 3 : ad <= q3 ? 2 : 1;
    }
  }
  // Picos locales. Al cruzar θ=0/π, la misma recta se escribe (nt-1, 2R − r).
  const N2 = 2 * R;
  const peaks = [];
  for (let t = 0; t < nt; t++) {
    const base = t * nr;
    const tm = t === 0 ? nt - 1 : t - 1;
    const tp = t === nt - 1 ? 0 : t + 1;
    const baseM = tm * nr, baseP = tp * nr;
    for (let r = 1; r < nr - 1; r++) {
      const v = acc[base + r];
      if (v < minVotes) continue;
      const rM = t === 0 ? N2 - r : r;
      const rP = t === nt - 1 ? N2 - r : r;
      if (v < acc[base + r - 1] || v < acc[base + r + 1] || v < acc[baseM + rM] || v < acc[baseP + rP]) continue;
      peaks.push([v, t, r]);
    }
  }
  peaks.sort((a, b) => b[0] - a[0]);
  const segs = [];
  const chosen = [];
  const cosTol = halfDeg <= 6 ? 0.94 : 0.86; // ±20° (ventana estrecha) o ±30° (ancha)
  // Las líneas muy largas (juntas de baldosa, tablas, bordes de muebles) son legítimas pero
  // no pueden acaparar el cupo: como mucho `maxLong` de ellas, para dejar sitio a los lados
  // cortos de la tarjeta (que en votos pierden frente a una junta de 900 px).
  const longLen = opts.longLen || 0.3 * Math.max(w, h);
  const maxLong = opts.maxLong === undefined ? 14 : opts.maxLong;
  let longCount = 0;
  for (let pi = 0; pi < peaks.length && segs.length < maxLines && chosen.length < maxLines * 3; pi++) {
    const [v, t, r] = peaks[pi];
    // Misma recta que una ya elegida: mismas θ y ρ, o bien al otro lado de 0/π con ρ
    // invertido (θ+180° con −ρ es la misma recta).
    let dup = false;
    for (const c of chosen) {
      const dt = Math.abs(c[0] - t);
      if (dt <= 4) {
        if (Math.abs(c[1] - r) <= 4) { dup = true; break; }
      } else if (nt - dt <= 4) {
        if (Math.abs(c[1] + r - N2) <= 4) { dup = true; break; }
      }
    }
    if (dup) continue;
    chosen.push([t, r]);
    const th = (t * Math.PI) / nt;
    const ct = Math.cos(th), st = Math.sin(th);
    const d0 = r - R + cx * ct + cy * st;
    const pts = [];
    for (let k = 0; k < onIdx.length; k++) {
      const p = onIdx[k];
      const x = p % w, y = (p / w) | 0;
      const d = x * ct + y * st - d0;
      if (d < -1.8 || d > 1.8) continue;
      const dot = Math.abs(Math.cos(angs[k]) * ct + Math.sin(angs[k]) * st);
      if (dot < cosTol) continue;
      pts.push([x, y]);
    }
    if (pts.length < 8) continue;
    const line = fitLine(pts);
    let mn = Infinity, mx = -Infinity;
    for (const p of pts) {
      const s = (p[0] - line.cx) * line.dx + (p[1] - line.cy) * line.dy;
      if (s < mn) mn = s;
      if (s > mx) mx = s;
    }
    const len = mx - mn;
    if (!isFinite(len) || len < minLen) continue;
    if (len > longLen && longCount >= maxLong) continue;
    let dup2 = false;
    for (const s of segs) {
      const dot = Math.abs(s.dx * line.dx + s.dy * line.dy);
      const dperp = Math.abs((line.cx - s.cx) * s.dy - (line.cy - s.cy) * s.dx);
      // misma recta (hasta ~1,5° y 1,6 px): un solo segmento; dos líneas paralelas
      // separadas 2–4 px (p. ej. texto del DNI junto al borde) son distintas.
      if (dot > 0.9996 && dperp < 1.6) {
        if (v > s.votes) { s.cx = line.cx; s.cy = line.cy; s.dx = line.dx; s.dy = line.dy; s.votes = v; }
        dup2 = true;
        break;
      }
    }
    if (dup2) continue;
    if (len > longLen) longCount++;
    segs.push({
      cx: line.cx, cy: line.cy, dx: line.dx, dy: line.dy,
      ax: line.cx + line.dx * mn, ay: line.cy + line.dy * mn,
      bx: line.cx + line.dx * mx, by: line.cy + line.dy * mx,
      len, votes: v,
    });
  }
  return segs;
}

/** Color RGB bilineal en coordenadas de píxel (el centro de (i,j) es (i,j)). */
function sampleRGB(data, w, h, x, y) {
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = x - x0, fy = y - y0;
  const xa = x0 < 0 ? 0 : x0 > w - 1 ? w - 1 : x0;
  const xb = x0 + 1 < 0 ? 0 : x0 + 1 > w - 1 ? w - 1 : x0 + 1;
  const ya = y0 < 0 ? 0 : y0 > h - 1 ? h - 1 : y0;
  const yb = y0 + 1 < 0 ? 0 : y0 + 1 > h - 1 ? h - 1 : y0 + 1;
  const i00 = (ya * w + xa) * 4, i10 = (ya * w + xb) * 4, i01 = (yb * w + xa) * 4, i11 = (yb * w + xb) * 4;
  const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
  return [
    data[i00] * w00 + data[i10] * w10 + data[i01] * w01 + data[i11] * w11,
    data[i00 + 1] * w00 + data[i10 + 1] * w10 + data[i01 + 1] * w01 + data[i11 + 1] * w11,
    data[i00 + 2] * w00 + data[i10 + 2] * w10 + data[i01 + 2] * w01 + data[i11 + 2] * w11,
  ];
}

/** Comprobación geométrica barata de un cuadrilátero candidato (antes de medir bordes). */
function quickCardQuad(p1, p2, p3, p4, want, minSide, n) {
  const q = [p1, p2, p3, p4];
  let sgn = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4], c = q[(i + 2) % 4];
    const cr = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(cr) < 1e-6) return null;
    const s = cr > 0 ? 1 : -1;
    if (sgn && s !== sgn) return null;
    sgn = s;
  }
  const d0 = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
  const d1 = Math.hypot(p3[0] - p2[0], p3[1] - p2[1]);
  const d2 = Math.hypot(p4[0] - p3[0], p4[1] - p3[1]);
  const d3 = Math.hypot(p1[0] - p4[0], p1[1] - p4[1]);
  if (Math.min(d0, d1, d2, d3) < minSide) return null;
  const A = (d0 + d2) / 2, B = (d1 + d3) / 2;
  const aspect = A > B ? A / B : B / A;
  if (Math.abs(Math.log(aspect / want)) > 0.36) return null;
  const area = Math.abs(
    (p1[0] * p2[1] - p2[0] * p1[1]) + (p2[0] * p3[1] - p3[0] * p2[1])
    + (p3[0] * p4[1] - p4[0] * p3[1]) + (p4[0] * p1[1] - p1[0] * p4[1]),
  ) / 2;
  if (area < 0.00035 * n || area > 0.5 * n) return null;
  return q;
}

/**
 * Combina segmentos en cuadriláteros: dos pares de lados opuestos casi paralelos cuyas
 * intersecciones (4 esquinas) caen dentro de la imagen. Solo devuelve los que ya cumplen
 * la geometría básica (convexos, lados, proporción y área), para no medir bordes en vano.
 */
/**
 * Filtro exprés de soporte (24 muestras en los 4 lados): descarta de inmediato los
 * cuadriláteros combinatorios que no tienen bordes a lo largo de sus lados.
 */
function quickSupport(q, onLow, w, h) {
  let hit = 0, total = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4];
    for (let j = 0; j < 6; j++) {
      const t = 0.18 + j * 0.128;
      const x = Math.round(a[0] + (b[0] - a[0]) * t), y = Math.round(a[1] + (b[1] - a[1]) * t);
      total++;
      let ok = false;
      for (let yy = y - 1; yy <= y + 1 && !ok; yy++) {
        if (yy < 0 || yy >= h) continue;
        const row = yy * w;
        if ((x > 0 && onLow[row + x - 1]) || onLow[row + x] || (x < w - 1 && onLow[row + x + 1])) ok = true;
      }
      if (ok) hit++;
    }
  }
  return hit >= total * 0.62;
}

function assembleCardQuads(segs, w, h, want, minSide, n, onLow) {
  const out = [];
  const m0 = segs.length;
  for (let i = 0; i < m0; i++) {
    const si = segs[i];
    for (let j = i + 1; j < m0; j++) {
      const sj = segs[j];
      if (lineAngleBetween(si, sj) > 0.44) continue; // opuestos casi paralelos (≤ 25°)
      const cross = [];
      for (let k = 0; k < m0; k++) {
        if (k === i || k === j) continue;
        if (lineAngleBetween(si, segs[k]) >= 0.9) cross.push(k);
      }
      for (let a = 0; a < cross.length; a++) {
        for (let b = a + 1; b < cross.length; b++) {
          const sk = segs[cross[a]], sm = segs[cross[b]];
          if (lineAngleBetween(sk, sm) > 0.5) continue;
          const p1 = intersectLines(si, sk);
          if (!p1) continue;
          const p2 = intersectLines(si, sm);
          if (!p2) continue;
          const p3 = intersectLines(sj, sm);
          if (!p3) continue;
          const p4 = intersectLines(sj, sk);
          if (!p4) continue;
          if (!(p1[0] > -3 && p1[0] < w + 3 && p1[1] > -3 && p1[1] < h + 3)) continue;
          if (!(p2[0] > -3 && p2[0] < w + 3 && p2[1] > -3 && p2[1] < h + 3)) continue;
          if (!(p3[0] > -3 && p3[0] < w + 3 && p3[1] > -3 && p3[1] < h + 3)) continue;
          if (!(p4[0] > -3 && p4[0] < w + 3 && p4[1] > -3 && p4[1] < h + 3)) continue;
          const q = quickCardQuad(p1, p2, p3, p4, want, minSide, n);
          if (q && quickSupport(q, onLow, w, h)) out.push(q);
        }
      }
    }
  }
  return out;
}

/**
 * Valida y puntúa un cuadrilátero candidato como DNI/tarjeta:
 * geometría convexa y proporción (tolerante a la perspectiva), soporte de borde en los
 * lados (sin esquinas redondeadas), contraste dentro/fuera en los 4 lados, color coherente
 * del suelo por fuera y polaridad uniforme (tarjeta más clara u oscura que el suelo).
 */
function evaluateCardQuad(q, ctx) {
  const { w, h, n, onLow, data, want, minSide } = ctx;
  if (!isConvexQuad(q)) return null;
  const sides = [0, 1, 2, 3].map((i) => dist(q[i], q[(i + 1) % 4]));
  if (Math.min(...sides) < minSide) return null;
  const avgA = (sides[0] + sides[2]) / 2, avgB = (sides[1] + sides[3]) / 2;
  const S = Math.min(avgA, avgB), L = Math.max(avgA, avgB);
  if (S < minSide) return null;
  const area = polygonArea(q);
  if (area < 0.00035 * n || area > 0.5 * n) return null;
  if (Math.abs(area / (S * L) - 1) > 0.16) return null;
  const aspect = L / S;
  const dev = Math.abs(Math.log(aspect / want));
  if (dev > 0.34) return null;
  const oppRatio = Math.max(
    Math.abs(sides[0] - sides[2]) / (sides[0] + sides[2]),
    Math.abs(sides[1] - sides[3]) / (sides[1] + sides[3]),
  );
  if (oppRatio > 0.36) return null;
  for (let i = 0; i < 4; i++) {
    const p0 = q[(i + 3) % 4], p1 = q[i], p2 = q[(i + 1) % 4];
    const v1x = p0[0] - p1[0], v1y = p0[1] - p1[1], v2x = p2[0] - p1[0], v2y = p2[1] - p1[1];
    const c = (v1x * v2x + v1y * v2y) / (Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y) || 1);
    if (Math.abs(c) > 0.82) return null;
  }
  // Soporte de borde: fracción de cada lado (sin el 9 % de las esquinas redondeadas) con
  // algún píxel de borde en un vecindario de 3×3.
  const fracs = [];
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4];
    const ex = b[0] - a[0], ey = b[1] - a[1];
    const steps = Math.max(8, Math.round(Math.hypot(ex, ey) / 1.3));
    let hit = 0;
    for (let s = 0; s <= steps; s++) {
      const t = 0.09 + (s / steps) * 0.82;
      const x = Math.round(a[0] + ex * t), y = Math.round(a[1] + ey * t);
      let ok = false;
      for (let yy = y - 1; yy <= y + 1 && !ok; yy++) {
        if (yy < 0 || yy >= h) continue;
        const row = yy * w;
        for (let xx = x - 1; xx <= x + 1; xx++) {
          if (xx < 0 || xx >= w) continue;
          if (onLow[row + xx]) { ok = true; break; }
        }
      }
      if (ok) hit++;
    }
    fracs.push(hit / (steps + 1));
  }
  const mean = (fracs[0] + fracs[1] + fracs[2] + fracs[3]) / 4;
  const supMin = Math.min(...fracs);
  const okSides = fracs.filter((f) => f >= 0.5).length;
  if (okSides < 3 || mean < 0.56 || supMin < 0.16) return null;

  // Contraste dentro/fuera en los 4 lados y color del entorno.
  let ccx = 0, ccy = 0;
  for (const p of q) { ccx += p[0]; ccy += p[1]; }
  ccx /= 4; ccy /= 4;
  // Interior: pegado al borde (≈1–2 mm) para no coger texto/bandas internas.
  // Exterior: un poco más lejos (2,5–5 mm) para salir del desenfoque del borde y ver suelo puro.
  const offsIn = [0.012, 0.022, 0.034];
  const offsOut = [0.05, 0.075, 0.1];
  const inC = [], outC = [], con = [];
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4];
    const ex = b[0] - a[0], ey = b[1] - a[1];
    const len = Math.hypot(ex, ey);
    let nx = -ey / len, ny = ex / len;
    const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
    if ((ccx - mx) * nx + (ccy - my) * ny < 0) { nx = -nx; ny = -ny; }
    let ar = 0, ag = 0, ab = 0, br = 0, bg = 0, bb = 0;
    const ds = [];
    for (let j = 0; j < 7; j++) {
      const t = 0.16 + (j / 6) * 0.68;
      const px = a[0] + ex * t, py = a[1] + ey * t;
      let sr = 0, sg = 0, sb = 0, tr = 0, tg = 0, tb = 0;
      for (const f of offsIn) {
        const ci = sampleRGB(data, w, h, px + nx * S * f, py + ny * S * f);
        sr += ci[0]; sg += ci[1]; sb += ci[2];
      }
      for (const f of offsOut) {
        const co = sampleRGB(data, w, h, px - nx * S * f, py - ny * S * f);
        tr += co[0]; tg += co[1]; tb += co[2];
      }
      sr /= 3; sg /= 3; sb /= 3; tr /= 3; tg /= 3; tb /= 3;
      ar += sr; ag += sg; ab += sb; br += tr; bg += tg; bb += tb;
      ds.push(Math.hypot(sr - tr, sg - tg, sb - tb));
    }
    inC.push([ar / 7, ag / 7, ab / 7]);
    outC.push([br / 7, bg / 7, bb / 7]);
    ds.sort((x, y) => x - y);
    con.push(ds[3]);
  }
  con.sort((x, y) => x - y);
  const contrast = (con[1] + con[2]) / 2;
  if (contrast < 12) return null;
  const med3 = (arr, c) => { const v = arr.map((p) => p[c]).sort((x, y) => x - y); return (v[1] + v[2]) / 2; };
  const M = [med3(outC, 0), med3(outC, 1), med3(outC, 2)];
  let floorAgree = 0;
  for (const c of outC) if (Math.hypot(c[0] - M[0], c[1] - M[1], c[2] - M[2]) <= 62) floorAgree++;
  if (floorAgree < 2) return null;
  const lum = (c) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
  let sum = 0, absSum = 0;
  for (let i = 0; i < 4; i++) {
    const d = lum(inC[i]) - lum(outC[i]);
    sum += d;
    absSum += Math.abs(d);
  }
  // Coherencia de polaridad solo como pista suave: una tarjeta puede tener zonas claras y
  // oscuras junto a bordes distintos (bandas, hologramas, logo blanco), así que no se exige.
  const pol = absSum > 1 ? Math.abs(sum) / absSum : 0;

  const areaN = Math.min(1, Math.max(0, Math.log(area / (0.0004 * n)) / Math.log(0.03 / 0.0004)));
  const score = 1.55 * mean + 0.75 * supMin + 0.3 * Math.min(1.4, contrast / 55)
    + 0.36 * (floorAgree / 4) + 0.12 * pol - 2.0 * dev
    - 0.9 * Math.max(0, oppRatio - 0.12) + 0.3 * areaN;
  const confidence = mean >= 0.72 && supMin >= 0.3 && okSides >= 3 && dev <= 0.2
    && contrast >= 15 && floorAgree >= 3 ? 'alta' : 'media';
  // Color base de la tarjeta: mediana de una rejilla interior (así una banda de cabecera,
  // el texto o la foto junto a un lado no invierten la dirección de color esperada).
  const baseR = [], baseG = [], baseB = [];
  for (let gy = 1; gy <= 6; gy++) {
    for (let gx = 1; gx <= 6; gx++) {
      const u = 0.15 + (gx / 7) * 0.7, v = 0.15 + (gy / 7) * 0.7;
      const x = (1 - u) * (1 - v) * q[0][0] + u * (1 - v) * q[1][0] + u * v * q[2][0] + (1 - u) * v * q[3][0];
      const y = (1 - u) * (1 - v) * q[0][1] + u * (1 - v) * q[1][1] + u * v * q[2][1] + (1 - u) * v * q[3][1];
      const cc = sampleRGB(data, w, h, x, y);
      baseR.push(cc[0]); baseG.push(cc[1]); baseB.push(cc[2]);
    }
  }
  const medCh = (arr) => { arr.sort((a, b) => a - b); return arr[arr.length >> 1]; };
  const baseC = [medCh(baseR), medCh(baseG), medCh(baseB)];
  // Dirección de color esperada fuera→dentro en cada lado (color base de la tarjeta menos
  // el color del suelo en ese lado).
  const sideDirs = outC.map((oc) => {
    const dr = baseC[0] - oc[0], dg = baseC[1] - oc[1], db = baseC[2] - oc[2];
    const m = Math.hypot(dr, dg, db) || 1;
    return [dr / m, dg / m, db / m];
  });
  return {
    quad: q, score, support: { mean, min: supMin, fracs }, okSides, dev, aspect, oppRatio,
    contrast, floorAgree, pol, sideDirs, area, confidence,
  };
}

function mergeCandidate(list, c) {
  for (let i = 0; i < list.length; i++) {
    const o = list[i];
    let close = 0;
    for (let k = 0; k < 4; k++) if (dist(c.quad[k], o.quad[k]) < 2.2) close++;
    if (close === 4) {
      if (c.score > o.score) list[i] = c;
      return;
    }
  }
  list.push(c);
}

// ───────── Detección por contornos (estilo escáner de documentos) ─────────
// Los escáneres de documentos (jscanify, microG DocumentEdges, ClearScan, ImageToolbox)
// siguen el mismo esquema: bordes/umbrales → cierre morfológico → contornos → envolvente
// convexa → approxPolyDP (Douglas–Peucker) → validar cuadrilátero. Aquí se implementa en
// JS puro y se añaden máscaras de color (Otsu, saturación, adaptativa) y la validación
// propia de una tarjeta (proporción ID-1, contraste, soporte de borde y coherencia del pie).

/** Etiqueta componentes conexas (4-vecindad) de una máscara binaria. */
function labelMaskComponents(mask, w, h) {
  const n = w * h;
  const label = new Int32Array(n);
  const stack = new Int32Array(n);
  const comps = [];
  let next = 0;
  for (let s = 0; s < n; s++) {
    if (!mask[s] || label[s]) continue;
    next++;
    let sp = 0;
    stack[sp++] = s;
    label[s] = next;
    let area = 0, minX = w, maxX = 0, minY = h, maxY = 0, border = 0;
    while (sp) {
      const q = stack[--sp];
      area++;
      const x = q % w, y = (q / w) | 0;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) border++;
      if (x > 0 && mask[q - 1] && !label[q - 1]) { label[q - 1] = next; stack[sp++] = q - 1; }
      if (x < w - 1 && mask[q + 1] && !label[q + 1]) { label[q + 1] = next; stack[sp++] = q + 1; }
      if (y > 0 && mask[q - w] && !label[q - w]) { label[q - w] = next; stack[sp++] = q - w; }
      if (y < h - 1 && mask[q + w] && !label[q + w]) { label[q + w] = next; stack[sp++] = q + w; }
    }
    comps.push({ id: next, area, minX, maxX, minY, maxY, border });
  }
  return { label, comps };
}

/** Distancia de un punto al contorno de un cuadrilátero (mínimo a sus 4 lados). */
function distToQuad(q, p) {
  let best = Infinity;
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4];
    const ex = b[0] - a[0], ey = b[1] - a[1];
    const l2 = ex * ex + ey * ey || 1;
    let t = ((p[0] - a[0]) * ex + (p[1] - a[1]) * ey) / l2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const dx = p[0] - (a[0] + ex * t), dy = p[1] - (a[1] + ey * t);
    const d = dx * dx + dy * dy;
    if (d < best) best = d;
  }
  return Math.sqrt(best);
}

/**
 * Trazado de contorno exterior (Moore-neighbor) de una componente rellena en una máscara
 * local `m` (cw×ch). Devuelve la polilínea cerrada ordenada en coordenadas de la imagen
 * (desplazada por offX/offY) o null si no se cierra.
 */
function traceContour(m, cw, ch, offX, offY) {
  let sx = -1, sy = -1;
  outer: for (let y = 0; y < ch; y++) {
    const row = y * cw;
    for (let x = 0; x < cw; x++) if (m[row + x]) { sx = x; sy = y; break outer; }
  }
  if (sx < 0) return null;
  const inC = (x, y) => x >= 0 && x < cw && y >= 0 && y < ch && m[y * cw + x] === 1;
  const dirs = [[-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1]]; // W NW N NE E SE S SW
  const pts = [];
  let cx = sx, cy = sy;
  let bx = sx - 1, by = sy; // vecino de partida (oeste; no pertenece a la componente)
  const guard = Math.min(400000, 12 * (cw + ch) * Math.max(1, Math.round(Math.sqrt(cw * ch) / 10 + 1)) + 400);
  for (let iter = 0; iter < guard; iter++) {
    pts.push([cx + offX, cy + offY]);
    let di = 0;
    for (let k = 0; k < 8; k++) if (dirs[k][0] === bx - cx && dirs[k][1] === by - cy) { di = k; break; }
    let px = bx, py = by, nx = 0, ny = 0, found = false;
    for (let s = 1; s <= 8; s++) {
      const k = (di + s) & 7;
      const tx = cx + dirs[k][0], ty = cy + dirs[k][1];
      if (inC(tx, ty)) { nx = tx; ny = ty; found = true; break; }
      px = tx; py = ty;
    }
    if (!found) return null;
    bx = px; by = py;
    cx = nx; cy = ny;
    if (cx === sx && cy === sy) return pts.length >= 8 ? pts : null;
  }
  return null;
}

/**
 * approxPolyDP sobre una polilínea cerrada de contorno (OpenCV: approxPolyDP con varios
 * épsilon y reajuste de lados): devuelve el cuadrilátero convexo o null. Un bulto o un
 * objeto pegado a la tarjeta produce 5+ vértices o una desviación grande → se descarta.
 */
function quadFromClosedContour(pts, perim) {
  const m = pts.length;
  if (m < 8 || !(perim > 0)) return null;
  // extremos aproximados del contorno (dos pasadas O(m))
  let a = 0, far = -1;
  for (let i = 0; i < m; i++) {
    const d = (pts[i][0] - pts[0][0]) ** 2 + (pts[i][1] - pts[0][1]) ** 2;
    if (d > far) { far = d; a = i; }
  }
  let b = 0; far = -1;
  for (let i = 0; i < m; i++) {
    const d = (pts[i][0] - pts[a][0]) ** 2 + (pts[i][1] - pts[a][1]) ** 2;
    if (d > far) { far = d; b = i; }
  }
  const chainAB = [];
  for (let i = a; ; i = (i + 1) % m) { chainAB.push(pts[i]); if (i === b) break; }
  const chainBA = [];
  for (let i = b; ; i = (i + 1) % m) { chainBA.push(pts[i]); if (i === a) break; }
  for (const epsF of [0.012, 0.018, 0.025, 0.035, 0.05]) {
    const eps = epsF * perim;
    const i1 = dpIndices(chainAB, eps);
    const i2 = dpIndices(chainBA, eps);
    if ((i1.length - 1) + (i2.length - 1) !== 4) continue;
    const arcs = [];
    for (let k = 0; k < i1.length - 1; k++) arcs.push(chainAB.slice(i1[k], i1[k + 1] + 1));
    for (let k = 0; k < i2.length - 1; k++) arcs.push(chainBA.slice(i2[k], i2[k + 1] + 1));
    if (arcs.length !== 4) continue;
    const lines = [];
    let ok = true;
    for (const arc of arcs) {
      if (arc.length < 2) { ok = false; break; }
      lines.push(fitLine(arc));
    }
    if (!ok) continue;
    const corners = [];
    for (let k = 0; k < 4; k++) {
      const p = intersectLines(lines[(k + 3) % 4], lines[k]);
      if (!p || !isFinite(p[0]) || !isFinite(p[1])) { ok = false; break; }
      corners.push(p);
    }
    if (!ok) continue;
    const ord = orderQuad(corners);
    if (!isConvexQuad(ord)) continue;
    return { quad: ord, epsF };
  }
  return null;
}

/**
 * Todo lo encerrado por una máscara de barrera (bordes): flood desde el borde de la imagen
 * a través de píxeles que no son barrera; lo no alcanzado (barrera + interiores) es el
 * relleno. Para separar la tarjeta de una red de juntas de suelo que toque su contorno se
 * erosiona después el relleno (las uniones finas se rompen) y se etiquetan los núcleos.
 */
function fillEnclosed(barrier, w, h) {
  const n = w * h;
  const outside = new Uint8Array(n);
  const stack = new Int32Array(n);
  let sp = 0;
  const push = (q) => { if (!barrier[q] && !outside[q]) { outside[q] = 1; stack[sp++] = q; } };
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
  while (sp) {
    const q = stack[--sp];
    const x = q % w, y = (q / w) | 0;
    if (x > 0) push(q - 1);
    if (x < w - 1) push(q + 1);
    if (y > 0) push(q - w);
    if (y < h - 1) push(q + w);
  }
  const filled = new Uint8Array(n);
  let count = 0;
  for (let q = 0; q < n; q++) if (!outside[q]) { filled[q] = 1; count++; }
  return count ? filled : null;
}

/** Desplaza los 4 lados de un cuadrilátero hacia fuera `off` px (compensa la banda de borde). */
function offsetQuad(q, off) {
  const cx = (q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4;
  const cy = (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4;
  const lines = [];
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4];
    const ex = b[0] - a[0], ey = b[1] - a[1];
    const L = Math.hypot(ex, ey) || 1;
    let nx = ey / L, ny = -ex / L;
    const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
    if ((mx - cx) * nx + (my - cy) * ny < 0) { nx = -nx; ny = -ny; }
    lines.push({ cx: mx + nx * off, cy: my + ny * off, dx: ex, dy: ey });
  }
  const out = [];
  for (let i = 0; i < 4; i++) {
    const p = intersectLines(lines[(i + 3) % 4], lines[i]);
    if (!p || !isFinite(p[0]) || !isFinite(p[1])) return q;
    out.push(p);
  }
  return isConvexQuad(out) ? orderQuad(out) : q;
}

/**
 * Umbral de Otsu sobre un histograma de 256 bin. Cuando una clase es muy minoritaria
 * (DNI en un encuadre lleno de suelo) la varianza entre clases es casi plana en todo el
 * hueco entre ambas: se elige el centro de esa meseta en vez del primer punto (así el
 * umbral separa de verdad tarjeta y suelo).
 */
function otsuThreshold(hist, total) {
  let sumAll = 0;
  for (let i = 0; i < 256; i++) sumAll += i * hist[i];
  let sumB = 0, wB = 0, bestVar = -1;
  const vars = new Float64Array(256);
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) { vars[t] = -1; continue; }
    const wF = total - wB;
    if (!wF) { vars[t] = -1; continue; }
    sumB += t * hist[t];
    const mB = sumB / wB, mF = (sumAll - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    vars[t] = between;
    if (between > bestVar) bestVar = between;
  }
  if (bestVar <= 0) return 127;
  const limit = bestVar * 0.99;
  let lo = 0, hi = 255;
  for (let t = 0; t < 256; t++) if (vars[t] >= limit) { lo = t; break; }
  for (let t = 255; t >= 0; t--) if (vars[t] >= limit) { hi = t; break; }
  return Math.round((lo + hi) / 2);
}

/**
 * Componente etiquetada → cuadrilátero: se recorta su bbox, se rellenan los huecos, se
 * traza el contorno exterior y se aproxima con approxPolyDP. Se rechaza si el contorno no
 * se parece al cuadrilátero (bultos, objetos pegados) o si la compacidad no encaja.
 * Devuelve { quad, fill, rms } o null.
 */
function quadFromLabelComponent(label, c, w, h, outset = 0, grow = 0) {
  const pad = grow + 1;
  const bx0 = Math.max(0, c.minX - pad), bx1 = Math.min(w - 1, c.maxX + pad);
  const by0 = Math.max(0, c.minY - pad), by1 = Math.min(h - 1, c.maxY + pad);
  const cw = bx1 - bx0 + 1, ch = by1 - by0 + 1;
  let m = new Uint8Array(cw * ch);
  for (let y = by0; y <= by1; y++) {
    const qrow = y * w + bx0, lrow = (y - by0) * cw;
    for (let x = 0; x < cw; x++) if (label[qrow + x] === c.id) m[lrow + x] = 1;
  }
  // Núcleo erosionado → se dilata de nuevo (solo esta componente) para recuperar el tamaño
  if (grow > 0) m = boxOp(m, cw, ch, grow, true);
  // Relleno de huecos (texto, foto, chip del DNI): flood desde el borde del recorte
  const outside = new Uint8Array(cw * ch);
  const st = new Int32Array(cw * ch);
  let sp = 0;
  const push = (q) => { if (!m[q] && !outside[q]) { outside[q] = 1; st[sp++] = q; } };
  for (let x = 0; x < cw; x++) { push(x); push((ch - 1) * cw + x); }
  for (let y = 0; y < ch; y++) { push(y * cw); push(y * cw + cw - 1); }
  while (sp) {
    const q = st[--sp];
    const x = q % cw, y = (q / cw) | 0;
    if (x > 0) push(q - 1);
    if (x < cw - 1) push(q + 1);
    if (y > 0) push(q - cw);
    if (y < ch - 1) push(q + cw);
  }
  let filled = 0;
  for (let q = 0; q < cw * ch; q++) if (!outside[q]) { m[q] = 1; filled++; }
  if (filled < 20) return null;
  const contour = traceContour(m, cw, ch, bx0, by0);
  if (!contour) return null;
  const ca = polygonArea(contour);
  if (Math.abs(ca - filled) > 0.2 * filled + 8) return null; // trazado incoherente
  let perim = 0;
  for (let i = 0; i < contour.length; i++) {
    const a = contour[i], b = contour[(i + 1) % contour.length];
    perim += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  const r = quadFromClosedContour(contour, perim);
  if (!r) return null;
  const qa = polygonArea(r.quad);
  if (qa < filled * 0.82 || qa > filled * 1.35) return null;
  // Desviación del contorno respecto al cuadrilátero: un bulto (pie/sombra/junta pegada)
  // se aleja del cuadrilátero y se descarta.
  const s = Math.sqrt(filled);
  let maxD = 0, sumD = 0, cnt = 0;
  const strobe = Math.max(1, Math.floor(contour.length / 90));
  for (let i = 0; i < contour.length; i += strobe) {
    const d = distToQuad(r.quad, contour[i]);
    if (d > maxD) maxD = d;
    sumD += d * d;
    cnt++;
  }
  const rms = Math.sqrt(sumD / Math.max(1, cnt));
  if (maxD > Math.max(9, 0.12 * s) || rms > Math.max(2.4, 0.03 * s)) return null;
  let quad = orderQuad(r.quad);
  if (outset > 0) quad = offsetQuad(quad, outset);
  return { quad, fill: filled / qa, rms };
}

/** De una máscara (silueta o binaria) saca candidatos cuadriláteros validados. */
function collectMaskCandidates(mask, ctx, candidates, minAreaFrac, maxAreaFrac, minFill, maxComps, tag = '', outset = 0, grow = 0) {
  const { w, h, n } = ctx;
  const { label, comps } = labelMaskComponents(mask, w, h);
  const list = comps
    .filter((c) => c.border === 0 && c.area >= minAreaFrac * n && c.area <= maxAreaFrac * n)
    .sort((a, b) => b.area - a.area)
    .slice(0, maxComps);
  let added = 0;
  for (const c of list) {
    const r = quadFromLabelComponent(label, c, w, h, outset, grow);
    if (!r || r.fill < minFill) continue;
    const cand = evaluateCardQuad(r.quad, ctx);
    if (cand) { mergeCandidate(candidates, cand); added++; }
  }
  return added;
}

/** Mediana espacial (2*rad+1)² de una rejilla de bloques, replicando los bordes: así la
 * ventana siempre tiene el mismo número de bloques y un objeto algo más ancho que un
 * bloque (pie, tarjeta grande) no domina la mediana. */
function medianBlockGrid(src, nx, ny, rad) {
  const out = new Float32Array(nx * ny);
  const k = 2 * rad + 1;
  const win = new Float32Array(k * k);
  const cl = (i, n) => (i < 0 ? 0 : i >= n ? n - 1 : i);
  for (let by = 0; by < ny; by++) {
    for (let bx = 0; bx < nx; bx++) {
      let c = 0;
      for (let dy = -rad; dy <= rad; dy++) {
        const yy = cl(by + dy, ny) * nx;
        for (let dx = -rad; dx <= rad; dx++) win[c++] = src[yy + cl(bx + dx, nx)];
      }
      const ws = Float32Array.from(win.subarray(0, c)).sort();
      out[by * nx + bx] = ws[c >> 1];
    }
  }
  return out;
}

/**
 * Máscara de objetos por desviación respecto al fondo local: se estima el color de fondo
 * (suelo) con la mediana de bloques grandes (más que la tarjeta, para que su mediana siga
 * siendo suelo aunque la tarjeta caiga dentro del bloque) y se interpolan esos colores;
 * cada píxel se compara con su fondo (luminancia y crominancia, con las sombras
 * compensadas) y un Otsu sobre la desviación separa objetos (tarjeta, pie) del suelo.
 * Funciona con luz desigual, viñeteo, juntas de baldosa y tarjetas casi del color del suelo.
 */
function localBgDeviationMask(data, w, h) {
  const B = Math.max(32, Math.round(Math.min(w, h) / 14));
  const nx = Math.ceil(w / B), ny = Math.ceil(h / B);
  const nb = nx * ny;
  const rY = new Float32Array(nb), rB = new Float32Array(nb), rR = new Float32Array(nb);
  const hist = new Uint16Array(nb * 96);
  for (let y = 0; y < h; y++) {
    const gy = (y / B) | 0;
    for (let x = 0; x < w; x++) {
      const gx = (x / B) | 0;
      const k = (gy * nx + gx) * 96;
      const o = (y * w + x) * 4;
      const r = data[o], g = data[o + 1], b = data[o + 2];
      const Y = 0.299 * r + 0.587 * g + 0.114 * b;
      const cb = -0.168736 * r - 0.331264 * g + 0.5 * b + 128;
      const cr = 0.5 * r - 0.418688 * g - 0.081312 * b + 128;
      hist[k + Math.min(31, (Y / 8) | 0)]++;
      hist[k + 32 + Math.min(31, (cb / 8) | 0)]++;
      hist[k + 64 + Math.min(31, (cr / 8) | 0)]++;
    }
  }
  for (let i = 0; i < nb; i++) {
    const k = i * 96;
    const med = (off) => {
      let tot = 0;
      for (let t = 0; t < 32; t++) tot += hist[k + off + t];
      let acc = 0;
      const half = tot / 2;
      for (let t = 0; t < 32; t++) { acc += hist[k + off + t]; if (acc >= half) return t * 8 + 4; }
      return 0;
    };
    rY[i] = med(0);
    rB[i] = med(32) - 128;
    rR[i] = med(64) - 128;
  }
  // Mediana espacial 7×7 de los bloques: si la tarjeta ocupa más de medio bloque, la
  // mediana de ese bloque sería la tarjeta; la de sus vecinos sigue siendo suelo.
  const bY = medianBlockGrid(rY, nx, ny, 3);
  const bB = medianBlockGrid(rB, nx, ny, 3);
  const bR = medianBlockGrid(rR, nx, ny, 3);
  const dev = new Float32Array(w * h);
  const hd = new Uint32Array(256);
  for (let y = 0; y < h; y++) {
    const fy = Math.max(0, Math.min(ny - 1.001, (y + 0.5) / B - 0.5));
    const y0 = fy | 0, y1 = Math.min(ny - 1, y0 + 1), wy = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.max(0, Math.min(nx - 1.001, (x + 0.5) / B - 0.5));
      const x0 = fx | 0, x1 = Math.min(nx - 1, x0 + 1), wx = fx - x0;
      const i00 = y0 * nx + x0, i10 = y0 * nx + x1, i01 = y1 * nx + x0, i11 = y1 * nx + x1;
      const w00 = (1 - wx) * (1 - wy), w10 = wx * (1 - wy), w01 = (1 - wx) * wy, w11 = wx * wy;
      const Yb = bY[i00] * w00 + bY[i10] * w10 + bY[i01] * w01 + bY[i11] * w11;
      const Bb = bB[i00] * w00 + bB[i10] * w10 + bB[i01] * w01 + bB[i11] * w11;
      const Rb = bR[i00] * w00 + bR[i10] * w10 + bR[i01] * w01 + bR[i11] * w11;
      const o = (y * w + x) * 4;
      const r = data[o], g = data[o + 1], b = data[o + 2];
      const Y = 0.299 * r + 0.587 * g + 0.114 * b;
      const cb = -0.168736 * r - 0.331264 * g + 0.5 * b;
      const cr = 0.5 * r - 0.418688 * g - 0.081312 * b;
      const ratio = Y / Math.max(1, Yb);
      const sh = ratio < 1 ? Math.max(0.4, ratio) : 1;
      const dcb = cb - Bb * sh, dcr = cr - Rb * sh;
      const d = Math.hypot((ratio - 1) * 45, Math.hypot(dcb, dcr));
      dev[y * w + x] = d;
      hd[Math.min(255, d | 0)]++;
    }
  }
  const thr = Math.max(8, otsuThreshold(hd, w * h));
  // El umbral de Otsu cae en el centro de la meseta (separación nítida objetos/suelo),
  // pero los bordes del objeto se mezclan con el suelo por el desenfoque y quedarían
  // fuera: se usa un 80 % del umbral para que la máscara llegue al borde real.
  const cut = Math.max(6, thr * 0.8);
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) if (dev[i] > cut) mask[i] = 1;
  return { mask, thr };
}

/**
 * Candidatos de tarjeta por contornos:
 *  1. Siluetas sobre el mapa de bordes de color (Canny + dilatación + contornos): dos
 *     umbrales, uno para bordes nítidos y otro para bordes suaves.
 *  2. Máscaras binarias Otsu (objetos claros y oscuros) — tarjetas muy contrastadas.
 *  3. Si sigue sin haber una detección segura y no es en directo: saturación (papel/DNI
 *     blanco poco saturado, como microG) y umbral adaptativo (luz desigual).
 */
function contourCardCandidates(data, w, h, mag, ctx, candidates, opts) {
  const n = w * h;
  const live = !!opts.live;
  const T0 = opts.T0;
  let added = 0;

  // 1) Regiones interiores cerradas por el mapa de bordes de color (Canny + dilatación +
  //    contornos). Se prueban dos umbrales y dos grosores de cierre: el cierre más grueso
  //    sella huecos del contorno en lados de bajo contraste (tarjeta clara sobre baldosa).
  const levels = live ? [T0] : [T0, Math.max(10, T0 * 0.62)];
  outer: for (const T of levels) {
    const edge = new Uint8Array(n);
    for (let i = 0; i < n; i++) if (mag[i] > T) edge[i] = 1;
    for (const dilR of (live ? [1] : [1, 2])) {
      const bar = boxOp(edge, w, h, dilR, true);
      const filled = fillEnclosed(bar, w, h);
      if (!filled) continue;
      // Erosión para romper uniones finas (juntas de baldosa, sombras, bordes de objetos):
      // cada objeto queda como núcleo separado; se re-etiqueta y se vuelve a dilatar por
      // componente en quadFromLabelComponent.
      const grow = dilR * 2 + 2;
      const core = boxOp(filled, w, h, grow, false);
      added += collectMaskCandidates(core, ctx, candidates, 0.0009, 0.45, 0.72, live ? 12 : 40, `edge${T.toFixed(0)}d${dilR}`, dilR + 1.2, grow);
      if (candidates.some((c) => c.confidence === 'alta')) break outer;
    }
  }

  // 2) Máscaras Otsu claro / oscuro sobre la luminancia y desviación de crominancia
  const luma = new Float32Array(n);
  const hist = new Uint32Array(256);
  const sat = new Float32Array(n);
  const cbArr = new Float32Array(n), crArr = new Float32Array(n);
  for (let i = 0, o = 0; i < n; i++, o += 4) {
    const r = data[o], g = data[o + 1], b = data[o + 2];
    const Y = 0.299 * r + 0.587 * g + 0.114 * b;
    luma[i] = Y;
    hist[Math.min(255, Y | 0)]++;
    cbArr[i] = -0.168736 * r - 0.331264 * g + 0.5 * b;
    crArr[i] = 0.5 * r - 0.418688 * g - 0.081312 * b;
    const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
    const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
    sat[i] = mx - mn;
  }
  const thrL = otsuThreshold(hist, n);
  const rclose = Math.max(1, Math.round(Math.max(w, h) / 600));
  if (thrL > 28) {
    const bright = new Uint8Array(n), dark = new Uint8Array(n);
    for (let i = 0; i < n; i++) { if (luma[i] > thrL) bright[i] = 1; else dark[i] = 1; }
    const b1 = closeMask(bright, w, h, rclose);
    added += collectMaskCandidates(b1, ctx, candidates, 0.0015, 0.6, 0.78, 8, 'otsuB');
    if (!candidates.some((c) => c.confidence === 'alta')) {
      const d1 = closeMask(dark, w, h, rclose);
      added += collectMaskCandidates(d1, ctx, candidates, 0.0015, 0.6, 0.78, 8, 'otsuD');
    }
  }
  if (candidates.some((c) => c.confidence === 'alta')) return added;

  // 2b) Desviación de crominancia respecto al color dominante (mediana): una tarjeta/DNI
  //     azul o blanca sobre baldosa clara o suelo de color se separa por color aunque su
  //     luminancia sea casi igual a la del suelo.
  {
    const hb = new Uint32Array(512), hr = new Uint32Array(512);
    let hs = 0;
    const stp = n > 400000 ? 3 : 2;
    for (let y = 0; y < h; y += stp) {
      for (let x = 0; x < w; x += stp) {
        const i = y * w + x;
        hb[Math.max(0, Math.min(511, Math.round(cbArr[i]) + 256))]++;
        hr[Math.max(0, Math.min(511, Math.round(crArr[i]) + 256))]++;
        hs++;
      }
    }
    const medBin = (hh) => {
      let acc = 0;
      for (let t = 0; t < 512; t++) { acc += hh[t]; if (acc >= hs / 2) return t - 256; }
      return 0;
    };
    const cbMed = medBin(hb), crMed = medBin(hr);
    const cd = new Float32Array(n);
    const hd = new Uint32Array(256);
    for (let i = 0; i < n; i++) {
      const d = Math.hypot(cbArr[i] - cbMed, crArr[i] - crMed);
      cd[i] = d;
      hd[Math.min(255, d | 0)]++;
    }
    const thrC = otsuThreshold(hd, n);
    if (thrC > 4) {
      const cm = new Uint8Array(n);
      for (let i = 0; i < n; i++) if (cd[i] > thrC) cm[i] = 1;
      added += collectMaskCandidates(closeMask(cm, w, h, rclose), ctx, candidates, 0.0015, 0.6, 0.78, 8, `chroma${thrC}`);
    }
  }
  if (candidates.some((c) => c.confidence === 'alta')) return added;

  // 2c) Desviación respecto al fondo local (suelo estimado por bloques): tarjetas de
  //     contraste bajo sobre baldosa, luz desigual o viñeteo.
  {
    const lb = localBgDeviationMask(data, w, h);
    if (lb.thr > 6) {
      added += collectMaskCandidates(closeMask(lb.mask, w, h, rclose), ctx, candidates, 0.0012, 0.6, 0.78, 8, `localbg${lb.thr}`);
    }
  }
  if (live || candidates.some((c) => c.confidence === 'alta')) return added;

  // 3a) Saturación baja (papel / DNI blanco sobre suelo de color)
  const hsat = new Uint32Array(256);
  for (let i = 0; i < n; i++) hsat[Math.min(255, sat[i] | 0)]++;
  const thrS = otsuThreshold(hsat, n);
  if (thrS > 4 && thrS < 200) {
    const lowSat = new Uint8Array(n);
    for (let i = 0; i < n; i++) if (sat[i] <= thrS) lowSat[i] = 1;
    const s1 = closeMask(lowSat, w, h, Math.max(2, Math.round(Math.max(w, h) / 320)));
    added += collectMaskCandidates(s1, ctx, candidates, 0.0015, 0.6, 0.78, 8, 'sat');
  }
  if (candidates.some((c) => c.confidence === 'alta')) return added;

  // 3b) Umbral adaptativo (media local ± delta): luz desigual, sombras, viñeteo
  const W2 = Math.max(15, Math.round(Math.min(w, h) / 24) * 2 + 1);
  const rad = W2 >> 1;
  const iw = w + 1;
  const integ = new Float64Array(iw * (h + 1));
  for (let y = 0; y < h; y++) {
    let s = 0;
    const row = y * w;
    const irow = (y + 1) * iw;
    const iprev = y * iw;
    for (let x = 0; x < w; x++) {
      s += luma[row + x];
      integ[irow + x + 1] = integ[iprev + x + 1] + s;
    }
  }
  const ab = new Uint8Array(n), ad = new Uint8Array(n);
  const delta = 14;
  for (let y = 0; y < h; y++) {
    const y0 = y > rad ? y - rad : 0, y1 = y + rad < h ? y + rad : h - 1;
    const row = y * w;
    const iTop = y0 * iw, iBot = (y1 + 1) * iw;
    for (let x = 0; x < w; x++) {
      const x0 = x > rad ? x - rad : 0, x1 = x + rad < w ? x + rad : w - 1;
      const cnt = (y1 - y0 + 1) * (x1 - x0 + 1);
      const sum = integ[iBot + x1 + 1] - integ[iTop + x1 + 1] - integ[iBot + x0] + integ[iTop + x0];
      const mean = sum / cnt;
      const v = luma[row + x];
      if (v > mean + delta) ab[row + x] = 1;
      else if (v < mean - delta) ad[row + x] = 1;
    }
  }
  const rcloseA = Math.max(2, Math.round(Math.max(w, h) / 550));
  added += collectMaskCandidates(closeMask(ab, w, h, rcloseA), ctx, candidates, 0.0015, 0.6, 0.78, 8, 'adapB');
  if (!candidates.some((c) => c.confidence === 'alta')) {
    added += collectMaskCandidates(closeMask(ad, w, h, rcloseA), ctx, candidates, 0.0015, 0.6, 0.78, 8, 'adapD');
  }
  return added;
}

/**
 * Núcleo puro (testeable): busca una tarjeta/DNI (rectángulo de proporción `wantAspect`)
 * por su contorno, sea cual sea su color, su contenido interno o el suelo.
 * Devuelve { found, corners (px de la imagen de trabajo), score, support, dev, confidence,
 * thr, candidates } con los candidatos ordenados por puntuación.
 */
export function detectCardFromPixels(data, w, h, wantAspect = CARD_REF.heightMm / CARD_REF.widthMm, opts = {}) {
  const n = w * h;
  const live = opts.live !== undefined ? opts.live : Math.max(w, h) < 760;
  const { mag, dir, ang } = cardEdgeMap(data, w, h);
  const hist = new Uint32Array(256);
  for (let i = 0; i < n; i++) { const m = mag[i]; hist[m >= 2040 ? 255 : (m / 8) | 0]++; }
  const pct = (f) => gradientPercentile(hist, n, f) * 8 + 4;
  const p80 = pct(0.8), p999 = pct(0.999);
  // Ruido del mapa de bordes ≈ Rayleigh: σ ≈ p80 / 1,79. Umbral por encima del ruido, lo
  // bastante bajo para tarjetas blancas sobre suelos claros y con techo ante escenas de alto
  // contraste. Si no hay candidato, se reintenta más abajo.
  const sigma = p80 / 1.79;
  let T0 = Math.max(16, 2.5 * sigma + 4);
  T0 = Math.min(T0, Math.max(22, 0.35 * p999), 80);
  const params = live
    ? { nt: 90, minVotes: 10, maxLines: 30, minLen: 9, minSide: 8 }
    : { nt: 180, minVotes: 20, maxLines: 40, minLen: 13, minSide: 12 };

  const candidates = [];
  let usedT = T0;
  const Thi = Math.min(110, Math.max(T0 * 2.2, 34));
  // Mapa de soporte común para evaluar candidatos (bordes por encima del ruido).
  const onLow = new Uint8Array(n);
  {
    const Tlow = Math.max(8, T0 * 0.55);
    for (let i = 0; i < n; i++) if (mag[i] > Tlow) onLow[i] = 1;
  }
  const ctx = { w, h, n, onLow, data, want: wantAspect, minSide: params.minSide };

  // 1) Contornos estilo escáner de documentos (siluetas de bordes y máscaras de color).
  contourCardCandidates(data, w, h, mag, ctx, candidates, { live, T0 });

  // 2) Si en foto no hay una detección segura, líneas Hough como respaldo (bordes muy
  //    suaves o tarjetas que solo se distinguen por color).
  if (!live && !candidates.some((c) => c.confidence === 'alta')) {
    const passes = [
      // Principal: umbral alto (solo bordes fuertes: poco ruido de texturas) y ventana
      // angular ancha, que absorbe la dispersión de la normal en lados de bajo contraste.
      { T: Thi, halfDeg: 14, minVotes: params.minVotes + 4, maxLines: 64 },
      // Bordes suaves (tarjetas de muy bajo contraste): umbral normal y ventana estrecha.
      { T: T0, halfDeg: 4, minVotes: params.minVotes, maxLines: 40 },
      // Último recurso con umbral bajo, solo si el mapa de bordes sigue siendo limpio.
      { T: Math.max(11, T0 * 0.62), halfDeg: 4, minVotes: params.minVotes, maxLines: 40, cleanOnly: true },
    ];
    for (const pass of passes) {
      if (candidates.some((c) => c.confidence === 'alta')) break;
      if (pass.cleanOnly && pass.T >= T0 - 2) continue;
      usedT = pass.T;
      const { idx } = thinEdges(mag, dir, w, h, pass.T);
      if (idx.length < 40) continue;
      if (pass.cleanOnly && idx.length > 0.035 * n) continue;
      const segs = houghSegments(idx, ang, w, h, {
        nt: params.nt, minVotes: pass.minVotes, maxLines: pass.maxLines, minLen: params.minLen, halfDeg: pass.halfDeg,
      });
      if (segs.length < 4) continue;
      const quads = assembleCardQuads(segs, w, h, wantAspect, params.minSide, n, onLow);
      for (const raw of quads) {
        const c = evaluateCardQuad(orderQuad(raw), ctx);
        if (c) mergeCandidate(candidates, c);
      }
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  if (!candidates.length) {
    return { found: false, corners: null, score: 0, support: null, dev: null, confidence: 'none', thr: T0, candidates: [] };
  }
  const best = candidates[0];
  return {
    found: true, corners: best.quad, score: best.score, support: best.support, dev: best.dev,
    confidence: best.confidence, thr: usedT, candidates: candidates.slice(0, 6),
  };
}

/**
 * Refina las 4 esquinas a resolución completa buscando cada lado como una RECTA sobre los
 * picos de escalón de color a lo largo de su normal (banda `band` px). En cada muestra se
 * calcula la respuesta de escalón (media interior − media exterior proyectada sobre la
 * dirección de color esperada fuera→dentro) y se guardan sus máximos locales; una RANSAC
 * determinista elige la recta con más peso (el borde de la tarjeta es largo y recto) y se
 * reajusta por mínimos cuadrados ponderados. Tolera candidatos sesgados varios píxeles y
 * no se engancha al texto, la foto, el holograma ni al pie cercano.
 * `opts.dirs`: 4 vectores RGB unitarios (dirección esperada fuera→dentro por lado).
 */
export function refineQuadGradient(srcData, corners, band, opts = {}) {
  const dirs = opts.dirs || null;
  const w = srcData.width, h = srcData.height, data = srcData.data;
  const tmp = [0, 0, 0];
  const rgbAt = (x, y) => {
    if (x < 0 || y < 0 || x > w - 1 || y > h - 1) return false;
    const x0 = x | 0, y0 = y | 0;
    const x1 = x0 < w - 1 ? x0 + 1 : x0, y1 = y0 < h - 1 ? y0 + 1 : y0;
    const fx = x - x0, fy = y - y0;
    const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
    const i00 = (y0 * w + x0) * 4, i10 = (y0 * w + x1) * 4, i01 = (y1 * w + x0) * 4, i11 = (y1 * w + x1) * 4;
    tmp[0] = data[i00] * w00 + data[i10] * w10 + data[i01] * w01 + data[i11] * w11;
    tmp[1] = data[i00 + 1] * w00 + data[i10 + 1] * w10 + data[i01 + 1] * w01 + data[i11 + 1] * w11;
    tmp[2] = data[i00 + 2] * w00 + data[i10 + 2] * w10 + data[i01 + 2] * w01 + data[i11 + 2] * w11;
    return true;
  };
  const cx = (corners[0][0] + corners[1][0] + corners[2][0] + corners[3][0]) / 4;
  const cy = (corners[0][1] + corners[1][1] + corners[2][1] + corners[3][1]) / 4;
  const stepS = 0.5;
  const half = Math.max(4, Math.round(band / stepS));
  const ns = 2 * half + 1;
  const prof = new Float32Array(ns * 3);
  const str = new Float32Array(ns);
  const D2 = Math.min(5, Math.max(2, half - 1));
  const D1 = Math.max(1, D2 - 3);
  const win = D2 - D1 + 1;
  let seed = 2463534242;
  const rnd = () => {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
    return ((seed >>> 0) / 4294967296);
  };
  const lines = [];
  for (let i = 0; i < 4; i++) {
    const a = corners[i], b = corners[(i + 1) % 4];
    const ex = b[0] - a[0], ey = b[1] - a[1];
    const len = Math.hypot(ex, ey);
    if (len < 12) return null;
    const ux = ex / len, uy = ey / len;
    let nx = -uy, ny = ux;
    const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
    if ((cx - mx) * nx + (cy - my) * ny < 0) { nx = -nx; ny = -ny; } // normal hacia dentro
    const dir = dirs && dirs[i] ? dirs[i] : null;
    const count = Math.max(14, Math.min(220, Math.round((len * 0.8) / 2)));
    const peaks = [];
    for (let j = 0; j < count; j++) {
      const t = 0.18 + (j / (count - 1)) * 0.64;
      const px = a[0] + ex * t, py = a[1] + ey * t;
      let ok = true;
      for (let k = 0; k < ns; k++) {
        const s = (k - half) * stepS;
        if (!rgbAt(px + nx * s, py + ny * s)) { ok = false; break; }
        prof[k * 3] = tmp[0]; prof[k * 3 + 1] = tmp[1]; prof[k * 3 + 2] = tmp[2];
      }
      if (!ok) continue;
      let maxS = 0;
      for (let k = D2; k < ns - D2; k++) {
        let dr = 0, dg = 0, db = 0;
        for (let d = D1; d <= D2; d++) {
          const ki = (k + d) * 3, ko = (k - d) * 3;
          dr += prof[ki] - prof[ko];
          dg += prof[ki + 1] - prof[ko + 1];
          db += prof[ki + 2] - prof[ko + 2];
        }
        dr /= win; dg /= win; db /= win;
        // Proyección del escalón sobre la dirección esperada fuera→dentro: así una banda
        // o un texto interior, cuyo salto tiene otra dirección, no compite con el borde.
        // Sin dirección (p. ej. en directo), magnitud.
        const v = dir ? dr * dir[0] + dg * dir[1] + db * dir[2] : Math.hypot(dr, dg, db);
        str[k] = v;
        if (v > maxS) maxS = v;
      }
      if (maxS < 6) continue;
      const thr = Math.max(8, maxS * 0.09);
      // Se elige el pico fuerte MÁS EXTERIOR de la muestra (el borde de la tarjeta es lo
      // primero que aparece al entrar desde fuera; el texto/MRZ/foto quedan por dentro).
      let pk = -1;
      for (let k = D2 + 1; k < ns - D2 - 1; k++) {
        const v = str[k];
        if (v >= thr && v >= str[k - 1] && v > str[k + 1]) { pk = k; break; }
      }
      if (pk < 0) continue;
      const peak = str[pk];
      const low = peak * 0.72;
      let kl = pk, kr = pk;
      while (kl - 1 > D2 && str[kl - 1] >= low) kl--;
      while (kr + 1 < ns - D2 - 1 && str[kr + 1] >= low) kr++;
      // Centroide de la meseta del pico: sin sesgo hacia fuera aunque la meseta sea ancha.
      let sw = 0, ss = 0;
      for (let k = kl; k <= kr; k++) {
        const w = str[k] - 0.5 * peak;
        if (w <= 0) continue;
        sw += w;
        ss += w * (k - half) * stepS;
      }
      if (sw <= 0) continue;
      peaks.push({ t, s: ss / sw, w: peak });
    }
    if (peaks.length < 10) return null;
    // RANSAC determinista: recta s(t) = c + m·(t−0,5)·len sobre los picos de escalón.
    let bestM = 0, bestC = 0, bestScore = -1;
    for (let it = 0; it < 140; it++) {
      const p1 = peaks[Math.floor(rnd() * peaks.length)];
      const p2 = peaks[Math.floor(rnd() * peaks.length)];
      if (Math.abs(p2.t - p1.t) < 0.15) continue;
      const m = (p2.s - p1.s) / ((p2.t - p1.t) * len);
      if (Math.abs(m) > 0.6) continue;
      const c = p1.s - m * (p1.t - 0.5) * len;
      let score = 0, inl = 0, tmin = 1, tmax = 0;
      for (const pk of peaks) {
        const pred = c + m * (pk.t - 0.5) * len;
        if (Math.abs(pk.s - pred) < 1.35) {
          score += pk.w;
          inl++;
          if (pk.t < tmin) tmin = pk.t;
          if (pk.t > tmax) tmax = pk.t;
        }
      }
      if (inl < Math.max(6, Math.round(count * 0.25)) || tmax - tmin < 0.3) continue;
      score *= 0.5 + (tmax - tmin);
      // Prior de proximidad asimétrico: el borde real de la tarjeta es la línea EXTERIOR;
      // las líneas interiores paralelas (MRZ, bandas, marco de la foto) están hacia dentro
      // (c positivo) y se penalizan mucho más que estar algo por fuera (c negativo).
      const cRel = c / Math.max(2, band);
      score /= cRel > 0 ? 1 + 4.0 * cRel * cRel : 1 + 0.6 * cRel * cRel;
      if (score > bestScore) { bestScore = score; bestM = m; bestC = c; }
    }
    if (bestScore < 0) return null;
    let m = bestM, c = bestC, tol = 1.3;
    for (let it = 0; it < 3; it++) {
      let sw = 0, st = 0, ss = 0, stt = 0, sts = 0, cnt = 0;
      for (const pk of peaks) {
        const dt = (pk.t - 0.5) * len;
        if (Math.abs(pk.s - (c + m * dt)) > tol) continue;
        sw += pk.w; st += pk.w * dt; ss += pk.w * pk.s; stt += pk.w * dt * dt; sts += pk.w * dt * pk.s; cnt++;
      }
      if (cnt < 6) break;
      const det = sw * stt - st * st;
      if (Math.abs(det) < 1e-9) break;
      m = (sw * sts - st * ss) / det;
      c = (ss * stt - st * sts) / det;
      tol = it === 0 ? 1.0 : 0.7;
    }
    lines.push({ cx: mx + nx * c, cy: my + ny * c, dx: ux + nx * m, dy: uy + ny * m });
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
  if (maxMove > band * 2.4) return null;
  const a0 = polygonArea(corners), a1 = polygonArea(ordered);
  if (a1 < a0 * 0.45 || a1 > a0 * 1.7) return null;
  return ordered;
}

/**
 * Ajuste de un cuadrilátero a los escalones de color de sus lados: media de la proyección
 * del salto de color (fuera→dentro, ±1–4 px) sobre la dirección esperada. Sirve para
 * aceptar un afinado solo si de verdad mejora el alineamiento con el borde.
 */
function quadStepScore(srcData, corners, dirs) {
  const w = srcData.width, h = srcData.height, data = srcData.data;
  const cIn = [0, 0, 0], cOut = [0, 0, 0];
  const sample = (x, y, out) => {
    if (x < 0 || y < 0 || x > w - 1 || y > h - 1) return false;
    const x0 = x | 0, y0 = y | 0;
    const x1 = x0 < w - 1 ? x0 + 1 : x0, y1 = y0 < h - 1 ? y0 + 1 : y0;
    const fx = x - x0, fy = y - y0;
    const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
    const i00 = (y0 * w + x0) * 4, i10 = (y0 * w + x1) * 4, i01 = (y1 * w + x0) * 4, i11 = (y1 * w + x1) * 4;
    out[0] = data[i00] * w00 + data[i10] * w10 + data[i01] * w01 + data[i11] * w11;
    out[1] = data[i00 + 1] * w00 + data[i10 + 1] * w10 + data[i01 + 1] * w01 + data[i11 + 1] * w11;
    out[2] = data[i00 + 2] * w00 + data[i10 + 2] * w10 + data[i01 + 2] * w01 + data[i11 + 2] * w11;
    return true;
  };
  const cx = (corners[0][0] + corners[1][0] + corners[2][0] + corners[3][0]) / 4;
  const cy = (corners[0][1] + corners[1][1] + corners[2][1] + corners[3][1]) / 4;
  let total = 0, cnt = 0;
  for (let i = 0; i < 4; i++) {
    const a = corners[i], b = corners[(i + 1) % 4];
    const ex = b[0] - a[0], ey = b[1] - a[1];
    const len = Math.hypot(ex, ey);
    if (len < 8) continue;
    let nx = -ey / len, ny = ex / len;
    const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
    if ((cx - mx) * nx + (cy - my) * ny < 0) { nx = -nx; ny = -ny; }
    const dir = dirs && dirs[i] ? dirs[i] : null;
    const off = Math.max(1.2, Math.min(4, len * 0.025));
    const nS = Math.max(6, Math.min(30, Math.round(len / 3)));
    for (let j = 0; j < nS; j++) {
      const t = 0.12 + (j / (nS - 1)) * 0.76;
      const px = a[0] + ex * t, py = a[1] + ey * t;
      if (!sample(px + nx * off, py + ny * off, cIn) || !sample(px - nx * off, py - ny * off, cOut)) continue;
      const dr = cIn[0] - cOut[0], dg = cIn[1] - cOut[1], db = cIn[2] - cOut[2];
      let v = dir ? dr * dir[0] + dg * dir[1] + db * dir[2] : Math.hypot(dr, dg, db);
      if (v < 0) v = 0;
      total += v;
      cnt++;
    }
  }
  return cnt ? total / cnt : 0;
}

/**
 * Afina un cuadrilátero candidato a resolución completa: 3 pasadas de refineQuadGradient
 * con banda decreciente y se queda la mejor según quadStepScore (nunca empeora un
 * candidato que ya estaba bien alineado). Devuelve { corners, refined }.
 */
export function refineCardQuad(srcData, corners, dirs) {
  const per0 = dist(corners[0], corners[1]) + dist(corners[1], corners[2]) + dist(corners[2], corners[3]) + dist(corners[3], corners[0]);
  const band = Math.max(7, Math.min(18, Math.round(0.14 * per0 / 4)));
  const rOpts = dirs ? { dirs } : {};
  let best = corners;
  let bestScore = quadStepScore(srcData, corners, dirs);
  let cur = corners;
  for (const b of [band, Math.max(3, Math.round(band * 0.35)), 2]) {
    const r = refineQuadGradient(srcData, cur, b, rOpts);
    if (!r) break;
    const sc = quadStepScore(srcData, r, dirs);
    // Solo se acepta un afinado claramente mejor: así un candidato ya bien alineado no se
    // degrada por saltar a un borde interior más contrastado.
    if (sc > bestScore * 1.005 + 0.05) { best = r; bestScore = sc; }
    cur = r;
  }
  if (best === corners) return { corners, refined: false };
  const inside = best.every((p) => p[0] >= 0 && p[1] >= 0 && p[0] <= srcData.width - 1 && p[1] <= srcData.height - 1);
  if (!inside || !isConvexQuad(best)) return { corners, refined: false };
  const a0 = polygonArea(corners), a1 = polygonArea(best);
  if (a1 < a0 * 0.5 || a1 > a0 * 1.35) return { corners, refined: false };
  return { corners: best, refined: true };
}

/**
 * Detecta una tarjeta/DNI en la imagen: trabajo a 1100 px de lado mayor, candidatos
 * ordenados y refinado de esquinas por gradiente a resolución completa. Devuelve las
 * esquinas en px de la imagen original y la lista de candidatos.
 */
export function detectCardQuad(src, srcW, srcH, srcData = null, opts = {}) {
  const maxSide = opts.maxSide || 1100;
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
  const res = detectCardFromPixels(data, w, h, CARD_REF.heightMm / CARD_REF.widthMm, opts);
  if (!res.found) return { found: false, corners: defaultQuad(srcW, srcH), confidence: 'none', support: 0, candidates: [] };
  const sxk = srcW / w, syk = srcH / h;
  const toSrc = (p) => [
    Math.min(srcW - 1, Math.max(0, (p[0] + 0.5) * sxk - 0.5)),
    Math.min(srcH - 1, Math.max(0, (p[1] + 0.5) * syk - 0.5)),
  ];
  const scale = Math.max(sxk, syk);
  const cands = [];
  for (const cand of res.candidates.slice(0, 4)) {
    let corners = cand.quad.map(toSrc);
    let refined = false;
    if (srcData && !opts.noRefine) {
      const sdirs = cand.sideDirs || (cand.geometry && cand.geometry.sideDirs) || null;
      const rr = refineCardQuad(srcData, corners, sdirs);
      if (rr.refined) { corners = rr.corners; refined = true; }
    }
    const confidence = refined && cand.confidence === 'alta' ? 'alta' : 'media';
    cands.push({
      corners, confidence, score: cand.score + (refined ? 0.05 : 0),
      support: cand.support, dev: cand.dev, sideDirs: cand.sideDirs || null, geometry: cand,
    });
  }
  cands.sort((a, b) => b.score - a.score);
  const top = cands[0];
  return {
    found: true, corners: top.corners, confidence: top.confidence,
    support: top.support ? top.support.mean : 0, score: top.score, candidates: cands,
  };
}

/**
 * Elige entre los candidatos de tarjeta el que es coherente con un pie junto a ella:
 * se calibra como si fuera un DNI (85,6 × 54 mm) y se mide el pie/plantilla del suelo.
 * Un pie real mide 10–36 cm; un folio A4 tomado por DNI daría ~90 cm y se descarta; un
 * recuadro interior del DNI (foto) daría ~7 cm y también. Si no hay pie en el encuadre,
 * se devuelve el mejor candidato sin verificar. `srcData`: ImageData a tamaño completo.
 */
export function chooseCardCandidate(srcData, candidates, cardRef = CARD_REF) {
  if (!candidates || !candidates.length) return { found: false };
  let fallback = null;
  for (const cand of candidates) {
    let m;
    try {
      const cal = computeCalibration(cand.corners, cardRef, {
        mode: 'card', S: 2, imgW: srcData.width, imgH: srcData.height,
      });
      const rect = rectify(srcData, cal);
      m = measureFloorFoot(rect, cal);
    } catch { continue; }
    if (m.ok && m.lengthCm >= 11 && m.lengthCm <= 38) {
      return { found: true, candidate: cand, measure: m, verified: true };
    }
    if (!m.ok) {
      // Si hay una forma de pie junto al candidato pero mide un tamaño imposible (p. ej.
      // un folio A4 tomado por DNI daría ~90 cm), el candidato queda descartado.
      if (m.techo !== undefined || m.reason === 'size' || m.reason === 'shape') continue;
      if (!fallback) fallback = { found: true, candidate: cand, measure: m, verified: false };
    }
  }
  // Sin pie verificable: se acepta el mejor candidato solo si su proporción encaja bien
  // con la de una tarjeta casi de frente. Un folio A4 tomado por DNI tiene una proporción
  // peor (0,15 de desviación) y queda descartado.
  if (fallback) {
    const dev = fallback.candidate.dev ?? (fallback.candidate.geometry && fallback.candidate.geometry.dev) ?? 0;
    if (dev <= 0.12) return fallback;
  }
  return { found: false };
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
  const cAB = chain(a, b), cBA = chain(b, a);
  // 2) Douglas–Peucker (approxPolyDP) con varios épsilon, como los escáneres de
  //    documentos: se prueba del más fino al más grueso y se queda el primer
  //    cuadrilátero convexo con sentido; cada lado se reajusta con el arco de la
  //    envolvente que le corresponde.
  for (const epsF of [0.02, 0.03, 0.045, 0.06, 0.08]) {
    const eps = epsF * diag;
    const i1 = dpIndices(cAB, eps);
    const i2 = dpIndices(cBA, eps);
    const vertsIdx = [];
    for (let k = 0; k < i1.length - 1; k++) vertsIdx.push((a + i1[k]) % m);
    for (let k = 0; k < i2.length - 1; k++) vertsIdx.push((b + i2[k]) % m);
    if (vertsIdx.length !== 4 || new Set(vertsIdx).size !== 4) continue;
    // Refinado: ajustar cada lado con todos los puntos del hull de su arco.
    const lines = [];
    let ok = true;
    for (let k = 0; k < 4; k++) {
      const from = vertsIdx[k], to = vertsIdx[(k + 1) % 4];
      const arc = [];
      for (let idx = from; ; idx = (idx + 1) % m) {
        arc.push(hull[idx]);
        if (idx === to) break;
      }
      if (arc.length < 2) { ok = false; break; }
      lines.push(fitLine(arc));
    }
    if (!ok) continue;
    const corners = [];
    for (let k = 0; k < 4; k++) {
      const p = intersectLines(lines[(k + 3) % 4], lines[k]);
      if (!p || !isFinite(p[0]) || !isFinite(p[1])) { ok = false; break; }
      corners.push(p);
    }
    if (!ok) continue;
    const ord = orderQuad(corners);
    if (!isConvexQuad(ord)) continue;
    const area = polygonArea(ord);
    if (area > hullArea * 0.72 && area < hullArea * 1.4) return ord;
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
  let dynamic = false;
  // En foto (se conocen las dimensiones de la imagen) y para pie en el SUELO junto a la
  // referencia (tarjeta/DNI o folio al lado), la ortofoto cubre TODO el suelo visible en
  // la foto: la referencia puede estar en cualquier sitio y el pie en cualquier otro.
  const canDynamic = mode !== 'on' && !!(opts.imgW > 0) && !!(opts.imgH > 0);
  if (canDynamic) {
    dynamic = true;
    const imgPts = rotated ? [c[0], c[3], c[2], c[1]] : c;
    const toMm = homography(imgPts, [[0, 0], [W, 0], [W, H], [0, H]]);
    const pad = opts.pad !== undefined ? opts.pad : mode === 'card' ? 520 : 420;
    const winX0 = -pad, winY0 = -pad, winX1 = W + pad, winY1 = H + pad;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    // Rejilla de puntos de la foto proyectada al plano del suelo (mm): su envolvente es lo
    // que de verdad se ve del suelo, recortado a la ventana alrededor de la referencia.
    const G = 8;
    for (let gy = 0; gy <= G; gy++) {
      const y = (gy / G) * (opts.imgH - 1);
      for (let gx = 0; gx <= G; gx++) {
        const x = (gx / G) * (opts.imgW - 1);
        const [mx, my] = applyH(toMm, x, y);
        if (!isFinite(mx) || !isFinite(my) || Math.abs(mx) > 4000 || Math.abs(my) > 4000) continue;
        if (mx < minX) minX = mx;
        if (mx > maxX) maxX = mx;
        if (my < minY) minY = my;
        if (my > maxY) maxY = my;
      }
    }
    if (!(maxX > minX) || !(maxY > minY)) {
      minX = winX0; maxX = winX1; minY = winY0; maxY = winY1;
    }
    // Envolvente de lo visible en la foto ∩ ventana máxima alrededor de la referencia
    // (los puntos que caen fuera de la ventana la extienden hasta su borde).
    const mg = 6;
    const bMinX = minX, bMaxX = maxX, bMinY = minY, bMaxY = maxY;
    minX = Math.max(winX0, bMinX - mg);
    maxX = Math.min(winX1, bMaxX + mg);
    minY = Math.max(winY0, bMinY - mg);
    maxY = Math.min(winY1, bMaxY + mg);
    if (!(maxX > minX) || !(maxY > minY)) {
      const small = Math.min(pad, 60);
      minX = -small; maxX = W + small; minY = -small; maxY = H + small;
    }
    // Al menos la referencia con un margen mínimo para que la ortofoto no la recorte.
    const minW = W + 30, minH = H + 30;
    if (maxX - minX < minW) {
      const mcx = (minX + maxX) / 2;
      minX = Math.max(winX0, mcx - minW / 2);
      maxX = Math.min(winX1, mcx + minW / 2);
    }
    if (maxY - minY < minH) {
      const mcy = (minY + maxY) / 2;
      minY = Math.max(winY0, mcy - minH / 2);
      maxY = Math.min(winY1, mcy + minH / 2);
    }
    view = { vx0: minX, vy0: minY, vw: maxX - minX, vh: maxY - minY };
    // Resolución métrica: 2 px/mm por defecto, rebajada si la vista es muy grande para
    // no pasar de ~2,3 MP (móvil), y subida si el encuadre es muy justo.
    let sc = opts.S || 2;
    const maxPx = opts.maxPx || 2300000;
    sc = Math.min(sc, Math.sqrt(maxPx / (view.vw * view.vh)));
    const longView = Math.max(view.vw, view.vh);
    if (longView * sc < 1000) sc = Math.min(4, 1000 / longView);
    S = Math.max(1.0, sc);
  } else if (mode === 'card') {
    view = CARD_VIEW;
    S = 4;
  } else if (mode === 'beside') {
    view = { vx0: -VIEW_BESIDE_PAD_X, vy0: -VIEW_BESIDE_PAD_Y, vw: W + 2 * VIEW_BESIDE_PAD_X, vh: H + 2 * VIEW_BESIDE_PAD_Y };
    S = Math.max(W, H) > 350 ? 2.5 : 3;
  } else {
    view = { vx0: -MARGIN_MM, vy0: -MARGIN_MM, vw: W + 2 * MARGIN_MM, vh: H + 2 * MARGIN_MM };
    S = Math.max(W, H) > 350 ? 3 : 4;
  }
  if (opts.S && !dynamic) S = opts.S;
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
    dynamic,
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

/** Genera la ortofoto (RGBA) a partir de la imagen original. Incluye `valid`
 * (1 = píxel que viene de la foto; 0 = fuera del encuadre, relleno oscuro). */
export function rectify(srcImageData, cal) {
  const valid = new Uint8Array(cal.outW * cal.outH);
  const res = warp(srcImageData, cal.H, cal.outW, cal.outH, undefined, valid);
  res.valid = valid;
  return res;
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

/**
 * Máscara de primer plano del SUELO de la ortofoto: se estima el color del suelo por
 * bloques (mediana por histograma + filtro espacial de medianas 5×5, resistente al pie, a
 * la tarjeta y a los píxeles fuera de la foto) y se interpola por píxel; se marca lo que
 * se aleja del suelo en luminancia (ratio compensando sombras) o crominancia. Robusto a
 * viñeteo, luz desigual, vetas de madera y juntas de baldosa.
 */
function floorBackgroundModel(data, W, H, blocked) {
  const B = Math.max(24, Math.min(150, Math.round(Math.min(W, H) / 16)));
  const nx = Math.ceil(W / B), ny = Math.ceil(H / B), nb = nx * ny;
  const hist = new Uint32Array(nb * 96);
  const cnt = new Uint32Array(nb);
  for (let y = 0; y < H; y++) {
    const gy = (y / B) | 0;
    let q = y * W;
    for (let x = 0; x < W; x++, q++) {
      if (blocked[q]) continue;
      const gx = (x / B) | 0;
      const bi = gy * nx + gx;
      const k = bi * 96;
      const o = q * 4;
      const r = data[o], g = data[o + 1], b = data[o + 2];
      const Y = 0.299 * r + 0.587 * g + 0.114 * b;
      const cb = -0.168736 * r - 0.331264 * g + 0.5 * b + 128;
      const cr = 0.5 * r - 0.418688 * g - 0.081312 * b + 128;
      hist[k + Math.min(31, (Y / 8) | 0)]++;
      hist[k + 32 + Math.min(31, (cb / 8) | 0)]++;
      hist[k + 64 + Math.min(31, (cr / 8) | 0)]++;
      cnt[bi]++;
    }
  }
  const rY = new Float32Array(nb).fill(NaN), rB = new Float32Array(nb).fill(NaN), rR = new Float32Array(nb).fill(NaN);
  const gY = [], gB = [], gR = [];
  for (let i = 0; i < nb; i++) {
    if (cnt[i] < 12) continue;
    const k = i * 96;
    const med = (off) => {
      let acc = 0;
      const half = cnt[i] / 2;
      for (let t = 0; t < 32; t++) { acc += hist[k + off + t]; if (acc >= half) return t * 8 + 4; }
      return 0;
    };
    rY[i] = med(0);
    rB[i] = med(32) - 128;
    rR[i] = med(64) - 128;
    gY.push(rY[i]); gB.push(rB[i]); gR.push(rR[i]);
  }
  if (gY.length < 6) return null;
  const gm = (arr) => { const s = Float32Array.from(arr).sort(); return s[s.length >> 1]; };
  const mY = gm(gY), mB = gm(gB), mR = gm(gR);
  for (let i = 0; i < nb; i++) if (isNaN(rY[i])) { rY[i] = mY; rB[i] = mB; rR[i] = mR; }
  // Mediana espacial 7×7 (bordes replicados): el pie o la tarjeta pueden dominar algún
  // bloque, pero no la mayoría de las 49 celdas de la ventana.
  const bY = medianBlockGrid(rY, nx, ny, 3);
  const bB = medianBlockGrid(rB, nx, ny, 3);
  const bR = medianBlockGrid(rR, nx, ny, 3);
  return { bY, bB, bR, nx, ny, B };
}

/** Desviación de cada píxel válido respecto al fondo local del suelo (ratio + croma). */
function floorDeviation(data, W, H, blocked, bg) {
  const n = W * H;
  const { bY, bB, bR, nx, ny, B } = bg;
  const dev = new Float32Array(n);
  const hd = new Uint32Array(256);
  let valid = 0;
  for (let y = 0; y < H; y++) {
    const fy = Math.max(0, Math.min(ny - 1.001, (y + 0.5) / B - 0.5));
    const y0 = fy | 0, y1 = Math.min(ny - 1, y0 + 1), wy = fy - y0;
    let q = y * W;
    for (let x = 0; x < W; x++, q++) {
      if (blocked[q]) continue;
      const fx = Math.max(0, Math.min(nx - 1.001, (x + 0.5) / B - 0.5));
      const x0 = fx | 0, x1 = Math.min(nx - 1, x0 + 1), wx = fx - x0;
      const i00 = y0 * nx + x0, i10 = y0 * nx + x1, i01 = y1 * nx + x0, i11 = y1 * nx + x1;
      const w00 = (1 - wx) * (1 - wy), w10 = wx * (1 - wy), w01 = (1 - wx) * wy, w11 = wx * wy;
      const Yb = bY[i00] * w00 + bY[i10] * w10 + bY[i01] * w01 + bY[i11] * w11;
      const Bb = bB[i00] * w00 + bB[i10] * w10 + bB[i01] * w01 + bB[i11] * w11;
      const Rb = bR[i00] * w00 + bR[i10] * w10 + bR[i01] * w01 + bR[i11] * w11;
      const o = q * 4;
      const r = data[o], g = data[o + 1], b = data[o + 2];
      const Y = 0.299 * r + 0.587 * g + 0.114 * b;
      const cb = -0.168736 * r - 0.331264 * g + 0.5 * b;
      const cr = 0.5 * r - 0.418688 * g - 0.081312 * b;
      const ratio = Y / Math.max(1, Yb);
      const sh = ratio < 1 ? Math.max(0.35, ratio) : 1;
      const dcb = cb - Bb * sh, dcr = cr - Rb * sh;
      const d = Math.hypot((ratio - 1) * 45, Math.hypot(dcb, dcr));
      dev[q] = d;
      hd[Math.min(255, d | 0)]++;
      valid++;
    }
  }
  return { dev, hd, valid };
}

/**
 * Mide el mejor componente con forma de pie entre los candidatos de una máscara de
 * primer plano (en la ortofoto completa). Valida tamaño, proporción y área; descarta los
 * que tocan el borde de la foto o la referencia (cortados). Devuelve { best, rejected }.
 */
function measureFloorComponents(fgMask, blocked, W, H, S, validCount) {
  const n = W * H;
  const r = Math.max(2, Math.round(0.45 * S));
  const closed = closeMask(fgMask, W, H, r);
  for (let q = 0; q < n; q++) if (blocked[q]) closed[q] = 0;
  const label = new Int32Array(n);
  const stack = new Int32Array(n);
  const minArea = 25 * 100 * S * S; // 25 cm²
  const maxArea = 0.78 * validCount;
  const comps = [];
  let next = 0;
  for (let s = 0; s < n; s++) {
    if (!closed[s] || label[s]) continue;
    next++;
    let sp = 0;
    stack[sp++] = s;
    label[s] = next;
    let area = 0, minX = W, maxX = 0, minY = H, maxY = 0, touch = false;
    while (sp) {
      const q = stack[--sp];
      area++;
      const x = q % W, y = (q / W) | 0;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (x === 0 || y === 0 || x === W - 1 || y === H - 1) touch = true;
      else if (blocked[q - 1] || blocked[q + 1] || blocked[q - W] || blocked[q + W]) touch = true;
      if (x > 0 && closed[q - 1] && !label[q - 1]) { label[q - 1] = next; stack[sp++] = q - 1; }
      if (x < W - 1 && closed[q + 1] && !label[q + 1]) { label[q + 1] = next; stack[sp++] = q + 1; }
      if (y > 0 && closed[q - W] && !label[q - W]) { label[q - W] = next; stack[sp++] = q - W; }
      if (y < H - 1 && closed[q + W] && !label[q + W]) { label[q + W] = next; stack[sp++] = q + W; }
    }
    if (area >= minArea * 0.75 && area <= maxArea) comps.push({ id: next, area, minX, maxX, minY, maxY, touch });
  }
  comps.sort((a, b) => b.area - a.area);
  let best = null, rejected = null;
  const tries = Math.min(comps.length, 8);
  for (let ci = 0; ci < tries; ci++) {
    const c = comps[ci];
    const bx0 = Math.max(0, c.minX - 1), bx1 = Math.min(W - 1, c.maxX + 1);
    const by0 = Math.max(0, c.minY - 1), by1 = Math.min(H - 1, c.maxY + 1);
    const cw = bx1 - bx0 + 1, ch = by1 - by0 + 1;
    const m2 = new Uint8Array(cw * ch);
    for (let y = by0; y <= by1; y++) {
      const qrow = y * W + bx0, lrow = (y - by0) * cw;
      for (let x = 0; x < cw; x++) if (label[qrow + x] === c.id) m2[lrow + x] = 1;
    }
    // Relleno de huecos de la componente (flood desde el borde del recorte)
    const outside = new Uint8Array(cw * ch);
    let sp = 0;
    const push = (q) => { if (!m2[q] && !outside[q]) { outside[q] = 1; stack[sp++] = q; } };
    for (let x = 0; x < cw; x++) { push(x); push((ch - 1) * cw + x); }
    for (let y = 0; y < ch; y++) { push(y * cw); push(y * cw + cw - 1); }
    while (sp) {
      const q = stack[--sp];
      const x = q % cw, y = (q / cw) | 0;
      if (x > 0) push(q - 1);
      if (x < cw - 1) push(q + 1);
      if (y > 0) push(q - cw);
      if (y < ch - 1) push(q + cw);
    }
    const mask = new Uint8Array(cw * ch);
    for (let q = 0; q < cw * ch; q++) if (m2[q] || !outside[q]) mask[q] = 1;
    const res = measureMask(mask, cw, ch, S, bx0, by0, c.touch);
    if (!res.ok) continue;
    if (c.touch) { if (!rejected) rejected = { ok: false, reason: 'edge', lengthCm: res.lengthCm }; continue; }
    if (res.lengthCm < 15 || res.lengthCm > 36) { if (!rejected) rejected = { ok: false, reason: 'size', lengthCm: res.lengthCm }; continue; }
    const widthCm = res.areaCm2 / res.lengthCm;
    if (widthCm < 4.5 || widthCm > 17 || res.aspect < 1.7 || res.aspect > 6.5) { if (!rejected) rejected = { ok: false, reason: 'shape', lengthCm: res.lengthCm }; continue; }
    if (res.areaCm2 < 35 || res.areaCm2 > 520) { if (!rejected) rejected = { ok: false, reason: 'shape', lengthCm: res.lengthCm }; continue; }
    const score = 1 - Math.abs(res.aspect - 2.85) * 0.05 + Math.min(0.25, res.areaCm2 / 900);
    const confidence = (res.aspect >= 2.0 && res.aspect <= 4.2 && res.areaCm2 >= 70 && res.areaCm2 <= 420
      && res.lengthCm >= 17 && res.lengthCm <= 35) ? 'alta' : 'media';
    const cand = { ...res, confidence, score, touchingEdge: false, reason: null };
    if (!best || cand.score > best.score) best = cand;
  }
  return { best, rejected };
}

/**
 * Máscara de primer plano por bordes (segunda pista): siluetas cerradas sobre bordes de
 * luminancia, por si el calcetín o el pie tienen un color parecido al suelo. Devuelve
 * Uint8Array (1 = dentro de una silueta cerrada y fuera de la referencia) o null.
 */
function edgeForegroundMask(data, W, H, blocked) {
  const n = W * H;
  const luma = new Float32Array(n);
  for (let i = 0, o = 0; i < n; i++, o += 4) luma[i] = 0.299 * data[o] + 0.587 * data[o + 1] + 0.114 * data[o + 2];
  const mag = new Float32Array(n);
  const hist = new Uint32Array(256);
  for (let y = 1; y < H - 1; y++) {
    const row = y * W;
    for (let x = 1; x < W - 1; x++) {
      const i = row + x;
      const gx = luma[i + 1] - luma[i - 1] + 0.5 * (luma[i + 1 - W] - luma[i - 1 - W] + luma[i + 1 + W] - luma[i - 1 + W]);
      const gy = luma[i + W] - luma[i - W] + 0.5 * (luma[i + W + 1] - luma[i - W + 1] + luma[i + W - 1] - luma[i - W - 1]);
      const m = Math.abs(gx) + Math.abs(gy);
      mag[i] = m;
      hist[Math.min(255, m | 0)]++;
    }
  }
  let acc = 0, p90 = 0, p99 = 0;
  const total = (W - 2) * (H - 2);
  for (let t = 0; t < 256; t++) {
    acc += hist[t];
    if (!p90 && acc >= total * 0.9) p90 = t;
    if (acc >= total * 0.99) { p99 = t; break; }
  }
  const T = Math.max(22, Math.min(90, Math.max(p90 * 2.2, p99 * 0.55)));
  const edge = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (mag[i] > T) edge[i] = 1;
  const dil = boxOp(edge, W, H, 1, true);
  const outside = new Uint8Array(n);
  const stack = new Int32Array(n);
  let sp = 0;
  const push = (q) => { if (!outside[q] && !dil[q]) { outside[q] = 1; stack[sp++] = q; } };
  for (let x = 0; x < W; x++) { push(x); push((H - 1) * W + x); }
  for (let y = 0; y < H; y++) { push(y * W); push(y * W + W - 1); }
  for (let q = 0; q < n; q++) {
    if (blocked[q] && !outside[q]) { outside[q] = 1; stack[sp++] = q; }
  }
  while (sp) {
    const q = stack[--sp];
    const x = q % W, y = (q / W) | 0;
    if (x > 0) push(q - 1);
    if (x < W - 1) push(q + 1);
    if (y > 0) push(q - W);
    if (y < H - 1) push(q + W);
  }
  const mask = new Uint8Array(n);
  let count = 0;
  for (let q = 0; q < n; q++) if (!outside[q] && !blocked[q]) { mask[q] = 1; count++; }
  return count ? mask : null;
}

/**
 * Mide el pie (o la plantilla de un zapato) apoyado en el SUELO en cualquier punto de la
 * foto respecto a la referencia (tarjeta/DNI o folio al lado). Con vista dinámica la
 * ortofoto cubre toda la foto; primero con un modelo robusto del color del suelo en toda
 * la escena y, si no encuentra pie, con siluetas por borde (calcetines de color parecido).
 * Best-effort: si algo no cuadra devuelve { ok: false } y la interfaz usa puntos manuales.
 */
export function measureFloorFoot(rect, cal) {
  if (cal.mode !== 'card' && cal.mode !== 'beside') return { ok: false };
  const S = cal.S;
  const W = rect.width, H = rect.height;
  const data = rect.data;
  const valid = rect.valid || null;
  const n = W * H;
  // Píxeles no utilizables: fuera de la foto (vista dinámica) o la propia referencia.
  const blocked = new Uint8Array(n);
  const mg = Math.round(2 * S);
  const cx0 = Math.max(0, Math.floor(cal.x0) - mg), cx1 = Math.min(W - 1, Math.ceil(cal.x1) + mg);
  const cy0 = Math.max(0, Math.floor(cal.y0) - mg), cy1 = Math.min(H - 1, Math.ceil(cal.y1) + mg);
  let validCount = 0;
  for (let y = 0; y < H; y++) {
    const row = y * W;
    const inCardY = y >= cy0 && y <= cy1;
    for (let x = 0; x < W; x++) {
      const q = row + x;
      if ((valid && !valid[q]) || (inCardY && x >= cx0 && x <= cx1)) blocked[q] = 1;
      else validCount++;
    }
  }
  if (validCount < 3000) return { ok: false };
  // Fondo local del suelo por bloques (mediana + filtro espacial): robusto a luz desigual,
  // viñeteo, vetas y juntas; el pie y la tarjeta quedan fuera del modelo.
  const bg = floorBackgroundModel(data, W, H, blocked);
  if (!bg) return { ok: false };
  const { dev, hd } = floorDeviation(data, W, H, blocked, bg);
  const thr = Math.max(9, otsuThreshold(hd, validCount));
  // Corte algo por encima del 0.8·umbral: las sombras del pie (suelo oscurecido ~25 %,
  // mismo tono) quedan por debajo y no alargan la máscara.
  const cut = Math.max(11, thr * 0.84);
  const fg0 = new Uint8Array(n);
  for (let q = 0; q < n; q++) if (!blocked[q] && dev[q] > cut) fg0[q] = 1;
  const r1 = measureFloorComponents(fg0, blocked, W, H, S, validCount);
  if (r1.best) return r1.best;
  // Segunda pista: siluetas cerradas por bordes (calcetín o pie del mismo color que el suelo).
  const edgeMask = edgeForegroundMask(data, W, H, blocked);
  if (edgeMask) {
    const r2 = measureFloorComponents(edgeMask, blocked, W, H, S, validCount);
    if (r2.best) return r2.best;
  }
  return r1.rejected || { ok: false };
}

/** Marcadores por defecto (modo manual), separados 24 cm: al lado de la referencia con
 * más sitio libre en la ortofoto (en tarjeta, convención a su derecha). */
export function defaultMarkers(cal) {
  const half = 120 * cal.S; // 12 cm = 120 mm a cada lado → 24 cm entre puntos
  if (cal.mode === 'card' || cal.mode === 'beside') {
    const rightSpace = (cal.vx0 + cal.vw) - cal.refW;
    const leftSpace = -cal.vx0;
    let xmm;
    if (rightSpace >= 130) xmm = cal.refW + Math.min(rightSpace - 20, 70);
    else if (leftSpace >= 130) xmm = -Math.min(leftSpace - 20, 70);
    else xmm = cal.refW / 2;
    const cx = Math.min(cal.outW - 4, Math.max(4, (xmm - cal.vx0) * cal.S));
    const cy = Math.min(cal.outH - 4, Math.max(4, (cal.refH / 2 - cal.vy0) * cal.S));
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
