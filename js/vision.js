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
  // Muestreo pegado al borde (2–4 px en un lado de 45 px): más adentro aparece el texto
  // o la banda MRZ del DNI, que invertiría la dirección de color esperada del lado.
  const offs = [0.045, 0.07, 0.095];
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
      for (const f of offs) {
        const ci = sampleRGB(data, w, h, px + nx * S * f, py + ny * S * f);
        const co = sampleRGB(data, w, h, px - nx * S * f, py - ny * S * f);
        sr += ci[0]; sg += ci[1]; sb += ci[2];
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
  // Dirección de color esperada fuera→dentro en cada lado (para refinar el borde por
  // gradiente sin que el texto, la foto o la banda MRZ del DNI lo confundan).
  const sideDirs = inC.map((c, i) => {
    const dr = c[0] - outC[i][0], dg = c[1] - outC[i][1], db = c[2] - outC[i][2];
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
    for (let k = 0; k < 4; k++) if (dist(c.quad[k], o.quad[k]) < 4) close++;
    if (close >= 3) {
      if (c.score > o.score) list[i] = c;
      return;
    }
  }
  list.push(c);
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
  // Tres pasadas:
  //  A) orientada, umbral normal (bordes nítidos: la mayoría de fotos);
  //  B) umbral alto y ventana angular ancha: lados de poco contraste cuyo gradiente por
  //     píxel dispersa varios grados (tarjeta clara sobre baldosa clara, por ejemplo);
  //  C) reintento a umbral bajo solo si el mapa de bordes sigue siendo limpio.
  const Thi = Math.min(110, Math.max(T0 * 2.2, 34));
  // En directo (cámara) solo la pasada principal y, si no encuentra nada, la de bordes
  // suaves; en foto se hacen las tres.
  const passes = live
    ? [
        { T: T0, halfDeg: 4, minVotes: params.minVotes, maxLines: params.maxLines },
      ]
    : [
        // Principal: umbral alto (solo bordes fuertes: poco ruido de texturas) y ventana
        // angular ancha, que absorbe la dispersión de la normal en lados de bajo contraste.
        { T: Thi, halfDeg: 14, minVotes: params.minVotes + 4, maxLines: 64 },
        // Bordes suaves (tarjetas de muy bajo contraste): umbral normal y ventana estrecha.
        { T: T0, halfDeg: 4, minVotes: params.minVotes, maxLines: 40 },
        // Último recurso con umbral bajo, solo si el mapa de bordes sigue siendo limpio.
        { T: Math.max(11, T0 * 0.62), halfDeg: 4, minVotes: params.minVotes, maxLines: 40, cleanOnly: true },
      ];
  for (const pass of passes) {
    if (pass.skipIfFound && candidates.length) break;
    if (pass.cleanOnly && pass.T >= T0 - 2) continue;
    usedT = pass.T;
    const Tlow = Math.max(9, pass.T * 0.62);
    const onLow = new Uint8Array(n);
    for (let i = 0; i < n; i++) if (mag[i] > Tlow) onLow[i] = 1;
    const { idx } = thinEdges(mag, dir, w, h, pass.T);
    if (idx.length < 40) continue;
    if (pass.cleanOnly && idx.length > 0.035 * n) continue;
    const segs = houghSegments(idx, ang, w, h, {
      nt: params.nt, minVotes: pass.minVotes, maxLines: pass.maxLines, minLen: params.minLen, halfDeg: pass.halfDeg,
    });
    if (segs.length < 4) continue;
    const ctx = { w, h, n, onLow, data, want: wantAspect, minSide: params.minSide };
    const quads = assembleCardQuads(segs, w, h, wantAspect, params.minSide, n, onLow);
    for (const raw of quads) {
      const c = evaluateCardQuad(orderQuad(raw), ctx);
      if (c) mergeCandidate(candidates, c);
    }
  }
  if (!candidates.some((c) => c.confidence === 'alta')) {
    // Pista extra: componente clara de Otsu con proporción de tarjeta. Funciona cuando el
    // contorno por líneas falla pero la tarjeta es más clara que el suelo (p. ej. tarjeta
    // clara sobre baldosa clara con juntas).
    const Tlow = Math.max(9, T0 * 0.62);
    const onLow = new Uint8Array(n);
    for (let i = 0; i < n; i++) if (mag[i] > Tlow) onLow[i] = 1;
    const bright = detectQuadFromPixels(data, w, h, { expectAspect: wantAspect });
    if (bright.found) {
      const c = evaluateCardQuad(orderQuad(bright.corners), { w, h, n, onLow, data, want: wantAspect, minSide: params.minSide });
      if (c) { c.score += 0.03; mergeCandidate(candidates, c); }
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
 * Refina las 4 esquinas por gradiente a resolución completa: en cada lado muestrea perfiles
 * RGB normales y busca la posición de un ESCALÓN sostenido (media interior − media exterior
 * en ±1–2,5 px proyectada sobre la dirección de color esperada fuera→dentro), no de una
 * línea fina. De todos los escalones del mismo sentido que el borde, elige el MÁS EXTERIOR:
 * el borde de la tarjeta es lo primero que hay al entrar desde fuera, y el texto, la foto
 * o la banda MRZ quedan por dentro (y a menudo con el color invertido, con lo que se
 * descartan solos). Ajusta rectas robustas y corta las rectas consecutivas.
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
  const step = 0.5;
  const half = Math.max(5, Math.round(band / step));
  const ns = 2 * half + 1;
  const prof = new Float32Array(ns * 3);
  const str = new Float32Array(ns);
  // Ventanas interior/exterior: ±1–2,5 px con banda normal; más finas en la pasada final.
  const D2 = Math.min(5, Math.max(2, half - 2));
  const D1 = Math.max(1, D2 - 3);
  const win = D2 - D1 + 1;
  const lines = [];
  for (let i = 0; i < 4; i++) {
    const a = corners[i], b = corners[(i + 1) % 4];
    const ex = b[0] - a[0], ey = b[1] - a[1];
    const len = Math.hypot(ex, ey);
    if (len < 12) return null;
    let nx = -ey / len, ny = ex / len;
    const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
    if ((cx - mx) * nx + (cy - my) * ny < 0) { nx = -nx; ny = -ny; }
    const dir = dirs && dirs[i] ? dirs[i] : null;
    const count = Math.max(18, Math.min(220, Math.round((len * 0.76) / 2)));
    const pts = [];
    for (let j = 0; j < count; j++) {
      const t = 0.12 + (j / (count - 1)) * 0.76;
      const px = a[0] + ex * t, py = a[1] + ey * t;
      let ok = true;
      for (let k = 0; k < ns; k++) {
        if (!rgbAt(px + nx * (k - half) * step, py + ny * (k - half) * step)) { ok = false; break; }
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
        const v = dir ? dr * dir[0] + dg * dir[1] + db * dir[2] : Math.sqrt(dr * dr + dg * dg + db * db);
        str[k] = v;
        if (v > maxS) maxS = v;
      }
      if (maxS < 7) continue;
      // Primer cruce exterior de un escalón fuerte del mismo sentido que el borde esperado.
      const thrS = maxS * 0.38;
      let k0 = -1;
      for (let k = D2 + 1; k < ns - D2 - 1; k++) if (str[k] >= thrS) { k0 = k; break; }
      if (k0 < 0) continue;
      // Máximo local más cercano a ese cruce (centro del escalón, no su flanco).
      let pK = k0;
      for (let k = k0; k <= Math.min(ns - D2 - 1, k0 + 6); k++) {
        if (str[k] > str[pK]) pK = k;
        else if (k > k0 + 1 && str[k] < str[pK] * 0.9) break;
      }
      const r0 = str[pK - 1], r1 = str[pK], r2 = str[pK + 1];
      const den = r0 - 2 * r1 + r2;
      const off = Math.abs(den) > 1e-6 ? Math.max(-0.5, Math.min(0.5, 0.5 * (r0 - r2) / den)) : 0;
      const s = (pK - half + off) * step;
      pts.push([px + nx * s, py + ny * s, Math.max(4, r1)]);
    }
    if (pts.length < 10) return null;
    const strengths = pts.map((p) => p[2]).sort((x, y) => x - y);
    const thr = Math.max(5, strengths[Math.floor(strengths.length * 0.45)]);
    const good = pts.filter((p) => p[2] >= thr);
    if (good.length < 8) return null;
    const strong = good.slice().sort((x, y) => y[2] - x[2]).slice(0, Math.max(8, Math.ceil(good.length * 0.6)));
    let line = fitLine(strong);
    for (let it = 0; it < 3; it++) {
      const tol = it === 0 ? 1.5 : 1.0;
      const inl = good.filter((p) => Math.abs((p[0] - line.cx) * line.dy - (p[1] - line.cy) * line.dx) < tol);
      if (inl.length < 8) break;
      let mn = Infinity, mxT = -Infinity;
      for (const p of inl) {
        const s = p[0] * (ex / len) + p[1] * (ey / len);
        if (s < mn) mn = s;
        if (s > mxT) mxT = s;
      }
      if (mxT - mn < 0.35 * len) break;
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
  if (maxMove > band * 2.4) return null;
  return ordered;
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
      const band = Math.max(5, Math.min(11, Math.round(3.0 * scale + 2)));
      const rOpts = cand.geometry && cand.geometry.sideDirs ? { dirs: cand.geometry.sideDirs } : {};
      let r = refineQuadGradient(srcData, corners, band, rOpts);
      if (r) {
        const r2 = refineQuadGradient(srcData, r, 2.5, rOpts);
        if (r2) r = r2;
        const r3 = refineQuadGradient(srcData, r, 1.5, rOpts);
        if (r3) r = r3;
        const a0 = polygonArea(corners), a1 = polygonArea(r);
        const inside = r.every((p) => p[0] >= 0 && p[1] >= 0 && p[0] <= srcW - 1 && p[1] <= srcH - 1);
        if (inside && isConvexQuad(r) && a1 > a0 * 0.82 && a1 < a0 * 1.2) { corners = r; refined = true; }
      }
    }
    const confidence = refined && cand.confidence === 'alta' ? 'alta' : 'media';
    cands.push({
      corners, confidence, score: cand.score + (refined ? 0.05 : 0),
      support: cand.support, dev: cand.dev, geometry: cand,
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
      const cal = computeCalibration(cand.corners, cardRef, { mode: 'card', S: 2 });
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
  if (res.lengthCm < 15 || res.lengthCm > 36) return { ok: false, reason: 'size', lengthCm: res.lengthCm };
  const widthCm = res.areaCm2 / res.lengthCm;
  if (widthCm < 4.5 || widthCm > 17 || res.aspect < 1.7 || res.aspect > 6.5) return { ok: false, reason: 'shape', lengthCm: res.lengthCm };
  if (res.areaCm2 < 35 || res.areaCm2 > 520) return { ok: false, reason: 'shape', lengthCm: res.lengthCm };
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
  let rejected = null;
  for (const [a, b] of spans) {
    const rx0 = Math.max(0, Math.round(a));
    const rx1 = Math.min(outW, Math.round(b));
    if (rx1 - rx0 < 40 * S) continue;
    const r = segmentFloorRegion(rect, rx0, ry0, rx1 - rx0, rh, S);
    if (!r) continue;
    if (r.ok === false) { if (!rejected) rejected = r; continue; }
    if (!best || r.score > best.score) best = r;
  }
  if (!best) return rejected || { ok: false };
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
