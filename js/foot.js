// Segmentación y medición del pie (o plantilla) apoyado en el SUELO, en la ortofoto
// métrica del plano (modo tarjeta/DNI o folio al lado).
//
// Ideas clave:
// - Fondo del suelo por bloques con mediana + mediana espacial: resiste luz desigual,
//   viñeteo, vetas, juntas y objetos grandes (pie, tarjeta).
// - Distancia de color INVARIANTE A SOMBRAS: la crominancia se compara escalada por la
//   luminancia (una sombra multiplica RGB y conserva la crominancia relativa), y la
//   luminancia solo cuenta si es mucho más oscura (objeto negro) o más clara (calcetín
//   blanco) que el suelo. Así la sombra proyectada del pie NO entra en la máscara.
// - Apertura morfológica para borrar líneas finas (juntas de baldosa, vetas de tarima,
//   cables, flecos) que si no alargarían la componente del pie.
// - Varios umbrales + validación de forma (largo, ancho, proporción, área, relleno) y
//   puntuación; se elige el mejor candidato parecido a un pie.
// - Si el color no basta (calcetín blanco sobre suelo blanco, piel sobre suelo parecido),
//   segunda pista por siluetas cerradas de bordes (Canny con histéresis + cierre).
// - Tocar la referencia (DNI/folio) NO invalida el pie; solo tocar el borde de la foto.

import { convexHull } from './geometry.js';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const CM2 = 100; // mm² por cm²

/** Contorno convexo simplificado (≤ maxPts) de una lista de puntos [x,y]. */
function simplifyContour(points, maxPts = 64) {
  if (!points.length) return [];
  const hull = convexHull(points);
  if (hull.length <= maxPts) return hull;
  const step = hull.length / maxPts;
  const out = [];
  for (let i = 0; i < maxPts; i++) out.push(hull[Math.floor(i * step)]);
  return out;
}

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

/** Color del suelo por bloques (mediana de Y, Cb, Cr + mediana espacial 7×7). */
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
  const bY = medianBlockGrid(rY, nx, ny, 3);
  const bB = medianBlockGrid(rB, nx, ny, 3);
  const bR = medianBlockGrid(rR, nx, ny, 3);
  return { bY, bB, bR, nx, ny, B };
}

/** Interpolación bilineal del modelo de fondo en (x, y). */
function bgAt(bg, x, y, out) {
  const { bY, bB, bR, nx, ny, B } = bg;
  const fy = Math.max(0, Math.min(ny - 1.001, (y + 0.5) / B - 0.5));
  const y0 = fy | 0, y1 = Math.min(ny - 1, y0 + 1), wy = fy - y0;
  const fx = Math.max(0, Math.min(nx - 1.001, (x + 0.5) / B - 0.5));
  const x0 = fx | 0, x1 = Math.min(nx - 1, x0 + 1), wx = fx - x0;
  const i00 = y0 * nx + x0, i10 = y0 * nx + x1, i01 = y1 * nx + x0, i11 = y1 * nx + x1;
  const w00 = (1 - wx) * (1 - wy), w10 = wx * (1 - wy), w01 = (1 - wx) * wy, w11 = wx * wy;
  out[0] = bY[i00] * w00 + bY[i10] * w10 + bY[i01] * w01 + bY[i11] * w11;
  out[1] = bB[i00] * w00 + bB[i10] * w10 + bB[i01] * w01 + bB[i11] * w11;
  out[2] = bR[i00] * w00 + bR[i10] * w10 + bR[i01] * w01 + bR[i11] * w11;
}

/**
 * Mapa de "distancia al suelo" invariante a sombras. Suaviza 3×3 para reducir ruido y
 * devuelve score (0..~300) + histograma para el umbral de Otsu.
 */
function computeScoreMap(data, W, H, blocked, bg) {
  const n = W * H;
  // Suavizado horizontal 3×3 en RGB (buffer 3 bytes por píxel).
  const tmp = new Uint8ClampedArray(n * 3);
  for (let y = 0; y < H; y++) {
    const row = y * W;
    for (let x = 0; x < W; x++) {
      const xl = x > 0 ? x - 1 : 0, xr = x < W - 1 ? x + 1 : W - 1;
      const o = (row + x) * 4, ol = (row + xl) * 4, or = (row + xr) * 4;
      const t = (row + x) * 3;
      tmp[t] = (data[ol] + data[o] + data[or] + 1) / 3;
      tmp[t + 1] = (data[ol + 1] + data[o + 1] + data[or + 1] + 1) / 3;
      tmp[t + 2] = (data[ol + 2] + data[o + 2] + data[or + 2] + 1) / 3;
    }
  }
  const score = new Float32Array(n);
  const hist = new Uint32Array(256);
  const bgb = [0, 0, 0];
  let count = 0;
  for (let y = 0; y < H; y++) {
    const ym = y > 0 ? y - 1 : 0, yp = y < H - 1 ? y + 1 : H - 1;
    const r0 = ym * W, r1 = y * W, r2 = yp * W;
    for (let x = 0; x < W; x++) {
      const q = r1 + x;
      if (blocked[q]) continue;
      const t0 = (r0 + x) * 3, t1 = (r1 + x) * 3, t2 = (r2 + x) * 3;
      const r = (tmp[t0] + tmp[t1] + tmp[t2] + 1) / 3;
      const g = (tmp[t0 + 1] + tmp[t1 + 1] + tmp[t2 + 1] + 1) / 3;
      const b = (tmp[t0 + 2] + tmp[t1 + 2] + tmp[t2 + 2] + 1) / 3;
      bgAt(bg, x, y, bgb);
      const Y = 0.299 * r + 0.587 * g + 0.114 * b;
      const cb = -0.168736 * r - 0.331264 * g + 0.5 * b;
      const cr = 0.5 * r - 0.418688 * g - 0.081312 * b;
      const yb = Math.max(8, bgb[0]);
      const ratio = Y / yb;
      // Crominancia esperada si la zona estuviera en sombra (multiplicada por ratio):
      const sh = ratio < 1 ? Math.max(0.25, ratio) : 1;
      const dcb = cb - bgb[1] * sh;
      const dcr = cr - bgb[2] * sh;
      const chroma = Math.sqrt(dcb * dcb + dcr * dcr);
      // Luminancia: una sombra proyectada corriente oscurece al 40–85 % y NO debe contar.
      // Solo cuenta si es mucho más oscuro (calcetín/objeto negro) o claramente más claro.
      let lum = 0;
      if (ratio < 0.45) lum = (0.45 - ratio) * 150;
      else if (ratio > 1.1) lum = (ratio - 1.1) * 85;
      let d = Math.max(chroma, lum);
      // Sombra: oscurecimiento que conserva la crominancia relativa del suelo (ratio
      // 0,22–0,97 y croma residual pequeña). No cuenta como objeto aunque sea muy oscura.
      if (ratio > 0.22 && ratio < 0.97 && chroma < 7) d = 0;
      score[q] = d;
      hist[Math.min(254, Math.round(d))]++;
      count++;
    }
  }
  return { score, hist, count };
}

function boxOp(src, w, h, r, dilate) {
  const tmp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);
  const win = 2 * r + 1;
  const cl = (i, n) => (i < 0 ? 0 : i >= n ? n - 1 : i);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let count = 0;
    for (let x = -r; x <= r; x++) count += src[row + cl(x, w)];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = dilate ? (count > 0 ? 1 : 0) : (count === win ? 1 : 0);
      count += src[row + cl(x + r + 1, w)] - src[row + cl(x - r, w)];
    }
  }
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

/** Apertura (erosión + dilatación): elimina líneas y salientes más finos que 2r+1. */
function openMask(src, w, h, r) {
  return boxOp(boxOp(src, w, h, r, false), w, h, r, true);
}

function labelComponents(mask, W, H) {
  const n = W * H;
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
    let area = 0, minX = W, maxX = 0, minY = H, maxY = 0;
    while (sp) {
      const q = stack[--sp];
      area++;
      const x = q % W, y = (q / W) | 0;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (x > 0 && mask[q - 1] && !label[q - 1]) { label[q - 1] = next; stack[sp++] = q - 1; }
      if (x < W - 1 && mask[q + 1] && !label[q + 1]) { label[q + 1] = next; stack[sp++] = q + 1; }
      if (y > 0 && mask[q - W] && !label[q - W]) { label[q - W] = next; stack[sp++] = q - W; }
      if (y < H - 1 && mask[q + W] && !label[q + W]) { label[q + W] = next; stack[sp++] = q + W; }
    }
    comps.push({ id: next, area, minX, maxX, minY, maxY });
  }
  return { label, comps };
}

/**
 * Mide una máscara binaria (pie): eje por PCA de los píxeles (momentos de área), extensión
 * máxima ±12° alrededor del eje, extremos (punta/talón) y ancho máximo.
 */
function measureBinMask(mask, cw, ch, S, ox, oy) {
  let areaPx = 0;
  let mx = 0, my = 0;
  const bx = [], by = [];
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const q = y * cw + x;
      if (!mask[q]) continue;
      areaPx++;
      mx += x; my += y;
      if (x === 0 || y === 0 || x === cw - 1 || y === ch - 1 ||
          !mask[q - 1] || !mask[q + 1] || !mask[q - cw] || !mask[q + cw]) {
        bx.push(x); by.push(y);
      }
    }
  }
  const nb = bx.length;
  if (nb < 20 || areaPx < 20) return { ok: false };
  mx /= areaPx; my /= areaPx;
  let cxx = 0, cyy = 0, cxy = 0;
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      if (!mask[y * cw + x]) continue;
      const dx = x - mx, dy = y - my;
      cxx += dx * dx; cyy += dy * dy; cxy += dx * dy;
    }
  }
  const th0 = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
  // Longitud máxima (eje mayor) buscando ±12° alrededor del eje PCA.
  let bestTh = th0, bestSpan = -1, bestLo = 0, bestHi = 0, bestVlo = 0, bestVhi = 0;
  for (let s = 0; s <= 96; s++) {
    const th = th0 + (-12 + s * 0.25) * Math.PI / 180;
    const ux = Math.cos(th), uy = Math.sin(th);
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < nb; i++) {
      const t = bx[i] * ux + by[i] * uy;
      if (t < lo) lo = t;
      if (t > hi) hi = t;
    }
    if (hi - lo > bestSpan) {
      bestSpan = hi - lo; bestTh = th; bestLo = lo; bestHi = hi;
      const vx = -uy, vy = ux;
      let vlo = Infinity, vhi = -Infinity;
      for (let i = 0; i < nb; i++) {
        const v = bx[i] * vx + by[i] * vy;
        if (v < vlo) vlo = v;
        if (v > vhi) vhi = v;
      }
      bestVlo = vlo; bestVhi = vhi;
    }
  }
  const ux = Math.cos(bestTh), uy = Math.sin(bestTh);
  const vx = -uy, vy = ux;
  const span = bestSpan;
  const widthPx = bestVhi - bestVlo;
  const band = Math.max(0.6, 0.35 * S); // ~0,35 mm
  const collectEnd = (atMax) => {
    let sx = 0, sy = 0, sw = 0;
    for (let i = 0; i < nb; i++) {
      const t = bx[i] * ux + by[i] * uy;
      if (atMax ? t >= bestHi - band : t <= bestLo + band) {
        const w = 1 + (atMax ? t - (bestHi - band) : (bestLo + band) - t) / band;
        sx += bx[i] * w; sy += by[i] * w; sw += w;
      }
    }
    return [sx / sw, sy / sw];
  };
  const endHi = collectEnd(true);
  const endLo = collectEnd(false);
  const widthAt = (t0) => {
    let vlo = Infinity, vhi = -Infinity;
    const bw = Math.max(1.2, span * 0.012);
    for (let i = 0; i < nb; i++) {
      const t = bx[i] * ux + by[i] * uy;
      if (Math.abs(t - t0) > bw) continue;
      const v = bx[i] * vx + by[i] * vy;
      if (v < vlo) vlo = v;
      if (v > vhi) vhi = v;
    }
    return vhi > vlo ? vhi - vlo : 0;
  };
  // La punta se reconoce por su extremo afilado/redondeado (se estrecha rápido); el talón
  // es más romo y la pierna/tobillo, si la hay, es un extremo ancho y truncado.
  const wEndHi = widthAt(bestHi - span * 0.03);
  const wEndLo = widthAt(bestLo + span * 0.03);
  // Distancia fija (~70 mm, zona del antepié) para comparar el afilado de cada extremo
  // aunque haya una pierna larga que alargue mucho el eje.
  const qDist = Math.min(span * 0.25, 70 * S);
  const wQtrHi = widthAt(bestHi - qDist);
  const wQtrLo = widthAt(bestLo + qDist);
  const ratioHi = wEndHi / Math.max(1, wQtrHi);
  const ratioLo = wEndLo / Math.max(1, wQtrLo);
  const toeIsHi = ratioHi <= ratioLo;
  const toeEnd = toeIsHi ? endHi : endLo;
  const heelEnd = toeIsHi ? endLo : endHi;

  const lengthCm = span / S / 10;
  const widthCm = widthPx / S / 10;
  const areaCm2 = areaPx / (S * S) / CM2;
  const fill = areaPx / Math.max(1, span * widthPx);
  return {
    ok: true,
    toe: { x: ox + toeEnd[0], y: oy + toeEnd[1] },
    heel: { x: ox + heelEnd[0], y: oy + heelEnd[1] },
    lengthCm,
    widthCm,
    areaCm2,
    fill,
    aspectBox: lengthCm / Math.max(0.1, widthCm),
    aspectAvg: lengthCm / Math.max(0.1, areaCm2 / lengthCm),
    spanPx: span,
    widthPx,
    contour: simplifyContour(bx.map((x, i) => [ox + x, oy + by[i]])),
    axis: {
      ux, uy, vx, vy, lo: bestLo, hi: bestHi, toeIsHi,
      ratioToe: Math.min(ratioHi, ratioLo), ratioOther: Math.max(ratioHi, ratioLo),
      mx, my,
    },
  };
}

/**
 * Detecta y recorta una pierna/tobillo unido al talón: en el perfil de anchos a lo largo
 * del eje mayor, tras el antepié (máximo) el ancho baja hasta un mínimo (tobillo/talón) y
 * luego vuelve a subir o se mantiene ancho (pierna). Devuelve un candidato del pie sin la
 * pierna, o null si el perfil no muestra esa cintura (pie normal o cortado).
 */
function analyzeLegTrim(mask, cw, ch, S, ox, oy, m) {
  const ax = m.axis;
  if (!ax) return null;
  const { ux, uy, vx, vy, lo, hi, toeIsHi } = ax;
  const span = hi - lo;
  const binPx = Math.max(2, Math.round(2 * S)); // 2 mm por bin
  const nb = Math.ceil(span / binPx) + 1;
  const wmin = new Float32Array(nb).fill(Infinity);
  const wmax = new Float32Array(nb).fill(-Infinity);
  const areaBin = new Float32Array(nb);
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      if (!mask[y * cw + x]) continue;
      const t = x * ux + y * uy;
      const d = toeIsHi ? hi - t : t - lo;
      if (d < 0 || d > span) continue;
      const b = Math.min(nb - 1, Math.floor(d / binPx));
      const v = x * vx + y * vy;
      if (v < wmin[b]) wmin[b] = v;
      if (v > wmax[b]) wmax[b] = v;
      areaBin[b]++;
    }
  }
  const rawW = new Float32Array(nb);
  for (let b = 0; b < nb; b++) rawW[b] = areaBin[b] > 0 ? wmax[b] - wmin[b] : 0;
  // Suavizado (media móvil de 5 bins = 10 mm)
  const ws = new Float32Array(nb);
  for (let b = 0; b < nb; b++) {
    let s = 0, c = 0;
    for (let k = Math.max(0, b - 2); k <= Math.min(nb - 1, b + 2); k++) { s += rawW[k]; c++; }
    ws[b] = s / c;
  }
  // Perfil de área (ancho medio robusto, área del bin / binPx) suavizado ~18 mm: mucho más
  // estable que el ancho mínimo-máximo frente a muescas del calcetín y sombras.
  const wa = new Float32Array(nb);
  for (let b = 0; b < nb; b++) wa[b] = areaBin[b] / binPx;
  const was = new Float32Array(nb);
  for (let b = 0; b < nb; b++) {
    let s2 = 0, c2 = 0;
    for (let k = Math.max(0, b - 4); k <= Math.min(nb - 1, b + 4); k++) { s2 += wa[k]; c2++; }
    was[b] = s2 / c2;
  }
  // La punta debe estar afilada; el otro extremo puede ser romo (talón) o también algo
  // afilado si es la pierna/el pantalón saliendo por el borde de la foto (el recorte por
  // cintura decide después si hay pierna).
  if (!(ax.ratioToe < 0.68 && ax.ratioOther > ax.ratioToe * 0.9)) return null;
  // Máximo del antepié (entre el 10 % y el 55 % desde la punta)
  const b0 = Math.floor(nb * 0.1), b1 = Math.min(nb - 1, Math.floor(nb * 0.55));
  let bPeak = b0, wPeak = 0;
  for (let b = b0; b <= b1; b++) if (ws[b] > wPeak) { wPeak = ws[b]; bPeak = b; }
  if (wPeak <= 0) return null;
  // Buscar la cintura del tobillo entre el pie y la pierna. Método principal: localizar la
  // meseta de la pierna (tramo ancho al final) y buscar el mínimo del perfil justo antes
  // (el tobillo). Es estable frente a las arrugas del calcetín (máximos/mínimos de ±1 cm
  // en el antepié y el talón) que hacían saltar la cintura al arco o a la pierna.
  const binMm = binPx / S;
  const bLeg0 = Math.floor(nb * 0.55);
  let bLeg = -1, wLeg = 0;
  for (let b = bLeg0; b < nb; b++) if (was[b] > wLeg) { wLeg = was[b]; bLeg = b; }
  let bestB = -1;
  if (bLeg > 0 && wLeg > 0) {
    // Inicio de la meseta de la pierna: hacia atrás desde su máximo mientras siga siendo ancha.
    let bStart = bLeg;
    while (bStart > 0 && was[bStart - 1] >= 0.80 * wLeg && was[bStart - 1] < wLeg) bStart--;
    // El pie: máximo en la zona anterior a la pierna.
    const bFootEnd = Math.max(0, bStart - Math.round(40 / binMm));
    let wFootPeak = 0;
    for (let b = 0; b <= bFootEnd; b++) if (was[b] > wFootPeak) wFootPeak = was[b];
    // Tobillo: último mínimo local del perfil justo antes de la meseta de la pierna (no el
    // mínimo global de una ventana: el arco o los pliegues del calcetín también son mínimos
    // y pueden ser algo más profundos).
    const bA = Math.max(0, bStart - Math.round(60 / binMm));
    let bMin = -1;
    for (let b = bStart - 1; b >= bA + 1; b--) {
      if (was[b] <= was[b - 1] + 0.05 && was[b] <= was[b + 1] + 0.05) { bMin = b; break; }
    }
    if (bMin < 0) {
      // sin mínimo local claro: usar el mínimo de la ventana
      let wMin = Infinity;
      for (let b = bA; b <= bStart; b++) if (was[b] < wMin) { wMin = was[b]; bMin = b; }
    }
    const wMin = bMin >= 0 ? was[bMin] : Infinity;
    if (bMin >= 0 && wFootPeak > 0
      && wMin <= 0.90 * Math.min(wFootPeak, wLeg)
      && wLeg >= wMin * 1.10
      && wFootPeak >= wMin * 1.05) {
      bestB = bMin;
    }
  }
  // Respaldo: pierna más estrecha que el pie (tobillo fino). Mínimo local tras el 55 % con
  // una pierna ancha detrás (mismo criterio que antes).
  if (bestB < 0 && bLeg > 0) {
    let bestDepth = 0;
    const startB = Math.max(bPeak + Math.floor(nb * 0.12), bLeg0);
    for (let b = startB; b <= nb - 3; b++) {
      if (ws[b] > wPeak * 0.86) continue;
      const isMin = ws[b] <= ws[b - 1] + 0.5 && ws[b] <= ws[b + 1] + 0.5;
      if (!isMin) continue;
      let wFar = 0;
      for (let k = b + 1; k < nb; k++) if (ws[k] > wFar) wFar = ws[k];
      const farLen = (nb - 1 - b) * binPx;
      if (farLen < 12 * S) continue; // la pierna debe sobresalir al menos 12 mm
      if (wFar < wPeak * 0.55) continue; // tras la cintura debe haber pierna ancha
      if (ws[b] > 0.86 * Math.min(wPeak, wFar)) continue;
      const depth = Math.min(wPeak, wFar) - ws[b];
      if (depth > bestDepth) { bestDepth = depth; bestB = b; }
    }
  }
  if (bestB < 0) return null;
  // Longitud del pie: de la punta a la cintura + 20 mm de talón (el talón sobresale por
  // detrás del tobillo; la cintura del perfil cae en la zona del tobillo).
  const heelOff = 20 * S;
  const dTrim = bestB * binPx;
  const LfootPx = Math.min(span, dTrim + heelOff);
  const bFootEnd = Math.min(nb - 1, Math.ceil(LfootPx / binPx));
  let areaFoot = 0;
  for (let b = 0; b <= bFootEnd; b++) areaFoot += areaBin[b];
  let wFoot = 0;
  for (let b = 0; b <= bestB; b++) if (ws[b] > wFoot) wFoot = ws[b];
  if (wFoot <= 0) return null;
  const lengthCm = LfootPx / S / 10;
  const widthCm = wFoot / S / 10;
  const areaCm2 = areaFoot / (S * S) / CM2;
  const fill = areaFoot / Math.max(1, LfootPx * wFoot);
  const aspectBox = lengthCm / Math.max(0.1, widthCm);
  if (lengthCm < 15 || lengthCm > 36.5) return null;
  if (widthCm < 4.5 || widthCm > 16.5 || aspectBox < 1.9 || aspectBox > 4.8) return null;
  if (areaCm2 < 50 || areaCm2 > 420) return null;
  if (fill < 0.42 || fill > 0.9) return null;
  // Punto del talón recortado: sobre el eje, a LfootPx de la punta, centrado en el ancho.
  const tHeel = toeIsHi ? hi - LfootPx : lo + LfootPx;
  let vHeel = 0, vc = 0;
  const band = Math.max(1.5, 2 * S);
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      if (!mask[y * cw + x]) continue;
      const t = x * ux + y * uy;
      if (Math.abs(t - tHeel) <= band) { vHeel += x * vx + y * vy; vc++; }
    }
  }
  if (vc) vHeel /= vc;
  const heelX = tHeel * ux + vHeel * vx;
  const heelY = tHeel * uy + vHeel * vy;
  const high = lengthCm >= 17 && lengthCm <= 35 && widthCm >= 6 && widthCm <= 14
    && aspectBox >= 2.0 && aspectBox <= 4.2 && areaCm2 >= 70 && areaCm2 <= 350
    && fill >= 0.46 && fill <= 0.86;
  // Contorno del pie recortado (sin la pierna) para la vista previa en directo.
  const pts = [];
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      if (!mask[y * cw + x]) continue;
      const t = x * ux + y * uy;
      const d = toeIsHi ? hi - t : t - lo;
      if (d >= 0 && d <= LfootPx) pts.push([ox + x, oy + y]);
    }
  }
  return {
    ok: true,
    toe: m.toe,
    heel: { x: ox + heelX, y: oy + heelY },
    contour: simplifyContour(pts),
    lengthCm,
    areaCm2,
    widthCm,
    aspect: lengthCm / Math.max(0.1, areaCm2 / lengthCm),
    aspectBox,
    fill,
    touchingEdge: false,
    confidence: 'media',
    trimmed: true,
    score: high ? 1.35 : 1.05,
    reason: null,
  };
}

/**
 * Evalúa un candidato con la validación de forma de pie y devuelve { cand } o { rejected }.
 */
function evaluateFootCandidate(m, cut, meta) {
  const { baseCut, tCut, mode } = meta;
  if (m.lengthCm < 15 || m.lengthCm > 36.5) return { rejected: { ok: false, reason: 'size', lengthCm: m.lengthCm } };
  if (m.widthCm < 5.0 || m.widthCm > 15.5 || m.aspectBox < 1.95 || m.aspectBox > 4.6) {
    return { rejected: { ok: false, reason: 'shape', lengthCm: m.lengthCm } };
  }
  if (m.areaCm2 < 55 || m.areaCm2 > 400) return { rejected: { ok: false, reason: 'shape', lengthCm: m.lengthCm } };
  if (m.fill < 0.45 || m.fill > 0.88) return { rejected: { ok: false, reason: 'shape', lengthCm: m.lengthCm } };
  if (cut) return { rejected: { ok: false, reason: 'cut', lengthCm: m.lengthCm } };
  const high = m.lengthCm >= 17 && m.lengthCm <= 35
    && m.widthCm >= 6 && m.widthCm <= 14
    && m.aspectBox >= 2.1 && m.aspectBox <= 4.0
    && m.areaCm2 >= 75 && m.areaCm2 <= 340
    && m.fill >= 0.5 && m.fill <= 0.84;
  let score = high ? 1.0 : 0.55;
  score += Math.min(0.25, m.areaCm2 / 900);
  score -= 0.18 * Math.min(1.2, Math.abs(Math.log(m.aspectBox / 2.8)));
  score -= 0.45 * Math.abs(m.fill - 0.65);
  score -= 0.10 * Math.abs(Math.log(tCut / baseCut));
  if (mode === 'edge') score -= 0.12;
  const cand = {
    ok: true,
    toe: m.toe,
    heel: m.heel,
    lengthCm: m.lengthCm,
    areaCm2: m.areaCm2,
    widthCm: m.widthCm,
    aspect: m.aspectAvg,
    aspectBox: m.aspectBox,
    fill: m.fill,
    contour: m.contour || [],
    touchingEdge: false,
    confidence: high ? 'alta' : 'media',
    score,
    reason: null,
  };
  return { cand };
}

/** Extrae y evalúa componentes de una máscara binaria (ya umbralizada + apertura). */
function collectCandidates(mask, W, H, S, meta, pool, rejectedOut) {
  const { cutMask, data } = meta;
  const { label, comps } = labelComponents(mask, W, H);
  const minArea = 20 * CM2 * S * S; // 20 cm²
  const maxArea = 0.5 * meta.usableCount;
  const list = comps.filter((c) => c.area >= minArea && c.area <= maxArea)
    .sort((a, b) => b.area - a.area)
    .slice(0, 10);
  for (const c of list) {
    const bx0 = Math.max(0, c.minX - 1), bx1 = Math.min(W - 1, c.maxX + 1);
    const by0 = Math.max(0, c.minY - 1), by1 = Math.min(H - 1, c.maxY + 1);
    const cw = bx1 - bx0 + 1, ch = by1 - by0 + 1;
    // cortar si toca el borde de la foto (píxeles no válidos) o los bordes del lienzo
    let cut = false;
    if (bx0 === 0 || by0 === 0 || bx1 === W - 1 || by1 === H - 1) {
      // solo importa si hay píxeles de la componente en ese borde
      for (let y = by0; y <= by1 && !cut; y++) {
        const qrow = y * W + bx0;
        for (let x = 0; x < cw; x++) {
          if (label[qrow + x] !== c.id) continue;
          const gx = bx0 + x;
          if (gx === 0 || gx === W - 1 || y === 0 || y === H - 1) { cut = true; break; }
        }
      }
    }
    const m2 = new Uint8Array(cw * ch);
    for (let y = by0; y <= by1; y++) {
      const qrow = y * W + bx0, lrow = (y - by0) * cw;
      for (let x = 0; x < cw; x++) {
        const q = qrow + x;
        if (label[q] !== c.id) continue;
        m2[lrow + x] = 1;
        if (!cut) {
          const gx = bx0 + x, gy = y;
          if ((gx > 0 && cutMask[q - 1]) || (gx < W - 1 && cutMask[q + 1])
            || (gy > 0 && cutMask[q - W]) || (gy < H - 1 && cutMask[q + W])) cut = true;
        }
      }
    }
    // Relleno de huecos interiores de la componente (flood desde el borde del recorte)
    const outside = new Uint8Array(cw * ch);
    const st = [];
    const push = (q) => { if (!m2[q] && !outside[q]) { outside[q] = 1; st.push(q); } };
    for (let x = 0; x < cw; x++) { push(x); push((ch - 1) * cw + x); }
    for (let y = 0; y < ch; y++) { push(y * cw); push(y * cw + cw - 1); }
    while (st.length) {
      const q = st.pop();
      const x = q % cw, y = (q / cw) | 0;
      if (x > 0) push(q - 1);
      if (x < cw - 1) push(q + 1);
      if (y > 0) push(q - cw);
      if (y < ch - 1) push(q + cw);
    }
    const filled = new Uint8Array(cw * ch);
    for (let q = 0; q < cw * ch; q++) if (m2[q] || !outside[q]) filled[q] = 1;
    // En la pista de bordes la silueta suele incluir el halo de sombra de contacto (más
    // oscuro que el calcetín/pie). Se refina quedándose con el núcleo claro (luminancia
    // cercana a la mediana interior) y rellenando huecos: el halo desaparece y el largo
    // deja de inflarse.
    let useMask = filled;
    if (meta.mode === 'edge') {
      const lh = new Uint32Array(256);
      let lc = 0;
      for (let y = 0; y < ch; y++) {
        for (let x = 0; x < cw; x++) {
          if (!filled[y * cw + x]) continue;
          const o = ((by0 + y) * W + (bx0 + x)) * 4;
          const L = 0.299 * data[o] + 0.587 * data[o + 1] + 0.114 * data[o + 2];
          lh[Math.min(255, L | 0)]++;
          lc++;
        }
      }
      if (lc > 50) {
        let acc = 0, med = 0;
        for (let t = 0; t < 256; t++) { acc += lh[t]; if (acc >= lc / 2) { med = t; break; } }
        const cutL = med * 0.94;
        const core = new Uint8Array(cw * ch);
        for (let y = 0; y < ch; y++) {
          for (let x = 0; x < cw; x++) {
            if (!filled[y * cw + x]) continue;
            const o = ((by0 + y) * W + (bx0 + x)) * 4;
            const L = 0.299 * data[o] + 0.587 * data[o + 1] + 0.114 * data[o + 2];
            if (L >= cutL) core[y * cw + x] = 1;
          }
        }
        // rellenar huecos del núcleo
        const out2 = new Uint8Array(cw * ch);
        const st2 = [];
        const push2 = (q) => { if (!core[q] && !out2[q]) { out2[q] = 1; st2.push(q); } };
        for (let x = 0; x < cw; x++) { push2(x); push2((ch - 1) * cw + x); }
        for (let y = 0; y < ch; y++) { push2(y * cw); push2(y * cw + cw - 1); }
        while (st2.length) {
          const q = st2.pop();
          const x = q % cw, y = (q / cw) | 0;
          if (x > 0) push2(q - 1);
          if (x < cw - 1) push2(q + 1);
          if (y > 0) push2(q - cw);
          if (y < ch - 1) push2(q + cw);
        }
        const refined = new Uint8Array(cw * ch);
        let rc = 0;
        for (let q = 0; q < cw * ch; q++) if (core[q] || !out2[q]) { refined[q] = 1; rc++; }
        if (rc > 0.025 * cw * ch) useMask = refined;
      }
    }
    const measured = measureBinMask(useMask, cw, ch, S, bx0, by0);
    if (!measured.ok) continue;
    // ¿Pierna/tobillo unido al talón? Se recorta siempre que el perfil lo indique (aunque
    // el conjunto quepa en el rango de longitudes: un tobillo de 6 cm daría talla 50).
    const trimmed = analyzeLegTrim(filled, cw, ch, S, bx0, by0, measured);
    if (trimmed) pool.push(trimmed);
    const ev = evaluateFootCandidate(measured, cut, meta);
    if (ev.cand) pool.push(ev.cand);
    else if (ev.rejected) {
      if (!rejectedOut.reason || ev.rejected.reason === 'cut') rejectedOut = { ...ev.rejected };
    }
  }
  return rejectedOut;
}

/** Silueta cerrada por bordes (Canny con histéresis + cierre + relleno) para pies/suelo
 * de color parecido. Devuelve máscaras binarias (1 = dentro de una silueta). */
function edgeForegroundMasks(data, W, H, blocked) {
  const n = W * H;
  const luma = new Float32Array(n);
  for (let i = 0, o = 0; i < n; i++, o += 4) luma[i] = 0.299 * data[o] + 0.587 * data[o + 1] + 0.114 * data[o + 2];
  // Suavizado 3×3 de la luminancia
  const sm = new Float32Array(n);
  for (let y = 0; y < H; y++) {
    const y0 = y > 0 ? y - 1 : 0, y1 = y < H - 1 ? y + 1 : H - 1;
    for (let x = 0; x < W; x++) {
      const x0 = x > 0 ? x - 1 : 0, x1 = x < W - 1 ? x + 1 : W - 1;
      sm[y * W + x] = (luma[y0 * W + x0] + luma[y0 * W + x] + luma[y0 * W + x1]
        + luma[y * W + x0] + luma[y * W + x] + luma[y * W + x1]
        + luma[y1 * W + x0] + luma[y1 * W + x] + luma[y1 * W + x1]) / 9;
    }
  }
  const mag = new Float32Array(n);
  const hist = new Uint32Array(256);
  let total = 0;
  for (let y = 1; y < H - 1; y++) {
    const row = y * W;
    for (let x = 1; x < W - 1; x++) {
      const i = row + x;
      const gx = sm[i + 1] - sm[i - 1] + 0.5 * (sm[i + 1 - W] - sm[i - 1 - W] + sm[i + 1 + W] - sm[i - 1 + W]);
      const gy = sm[i + W] - sm[i - W] + 0.5 * (sm[i + W + 1] - sm[i - W + 1] + sm[i + W - 1] - sm[i - W - 1]);
      const m = Math.abs(gx) + Math.abs(gy);
      mag[i] = m;
      hist[Math.min(255, m | 0)]++;
      total++;
    }
  }
  let acc = 0, p88 = 0, p97 = 0;
  for (let t = 0; t < 256; t++) {
    acc += hist[t];
    if (!p88 && acc >= total * 0.88) p88 = t;
    if (!p97 && acc >= total * 0.97) { p97 = t; break; }
  }
  const strongBase = clamp(Math.max(p88 * 2.0, p97 * 0.6), 14, 86);
  const masks = [];
  for (const [thrS, dilR] of [[strongBase, 2], [strongBase * 1.5, 2], [strongBase * 0.62, 2]]) {
    const lw = thrS * 0.85;
    const edge = new Uint8Array(n);
    const stack = new Int32Array(n);
    let sp = 0;
    // histéresis: semillas fuertes → se expanden por débiles (8 vecinos)
    for (let i = 0; i < n; i++) {
      if (blocked[i]) continue;
      if (mag[i] >= thrS) { stack[sp++] = i; edge[i] = 1; }
    }
    while (sp) {
      const q = stack[--sp];
      const x = q % W, y = (q / W) | 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= H) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const xx = x + dx;
          if (xx < 0 || xx >= W) continue;
          const d = yy * W + xx;
          if (!edge[d] && !blocked[d] && mag[d] >= lw) { edge[d] = 1; stack[sp++] = d; }
        }
      }
    }
    // barrera = bordes diladados; rellenar huecos encerrados (excluyendo lo bloqueado)
    const bar = boxOp(edge, W, H, dilR, true);
    const outside = new Uint8Array(n);
    sp = 0;
    const push = (q) => { if (!outside[q] && !bar[q]) { outside[q] = 1; stack[sp++] = q; } };
    for (let x = 0; x < W; x++) { push(x); push((H - 1) * W + x); }
    for (let y = 0; y < H; y++) { push(y * W); push(y * W + W - 1); }
    // lo bloqueado (fuera de foto o tarjeta) es "exterior" para el relleno
    for (let q = 0; q < n; q++) if (blocked[q]) push(q);
    while (sp) {
      const q = stack[--sp];
      const x = q % W, y = (q / W) | 0;
      if (x > 0) push(q - 1);
      if (x < W - 1) push(q + 1);
      if (y > 0) push(q - W);
      if (y < H - 1) push(q + W);
    }
    const filled = new Uint8Array(n);
    let cnt = 0;
    for (let q = 0; q < n; q++) if (!outside[q] && !blocked[q]) { filled[q] = 1; cnt++; }
    if (!cnt) continue;
    // compensar la dilatación de la barrera para no inflar la silueta
    const mask = dilR > 0 ? boxOp(filled, W, H, dilR, false) : filled;
    for (let q = 0; q < n; q++) if (blocked[q]) mask[q] = 0;
    masks.push(mask);
  }
  return masks;
}

/**
 * Mide el pie (o la plantilla) apoyado en el SUELO en cualquier punto de la foto. Devuelve
 * { ok:true, heel, toe, lengthCm, areaCm2, confidence, touchingEdge:false, reason:null } o
 * { ok:false, reason? }.
 */
export function measureFloorFoot(rect, cal) {
  if (cal.mode !== 'card' && cal.mode !== 'beside') return { ok: false };
  const S = cal.S;
  const W = rect.width, H = rect.height;
  const data = rect.data;
  const valid = rect.valid || null;
  const n = W * H;

  // Máscaras: 'out' = fuera de la foto (corta el pie si lo toca); 'blocked' = fuera de la
  // foto o la referencia (no sirve ni para fondo ni para máscara).
  const outArr = new Uint8Array(n);
  const blocked = new Uint8Array(n);
  const mg = Math.max(1, Math.round(0.8 * S));
  const cx0 = Math.max(0, Math.floor(cal.x0) - mg), cx1 = Math.min(W - 1, Math.ceil(cal.x1) + mg);
  const cy0 = Math.max(0, Math.floor(cal.y0) - mg), cy1 = Math.min(H - 1, Math.ceil(cal.y1) + mg);
  let usableCount = 0;
  for (let y = 0; y < H; y++) {
    const row = y * W;
    const inCardY = y >= cy0 && y <= cy1;
    for (let x = 0; x < W; x++) {
      const q = row + x;
      const o = valid ? !valid[q] : false;
      const inCard = inCardY && x >= cx0 && x <= cx1;
      if (o) outArr[q] = 1;
      if (o || inCard) blocked[q] = 1;
      else usableCount++;
    }
  }
  if (usableCount < 3000) return { ok: false };

  const bg = floorBackgroundModel(data, W, H, blocked);
  if (!bg) return { ok: false };
  const { score, hist, count } = computeScoreMap(data, W, H, blocked, bg);
  const otsu = otsuThreshold(hist, count);
  // Umbral base con suelo mínimo: por debajo de ~10 solo hay ruido/textura; las sombras
  // (ratio 0,45–0,9 con croma conservada) puntúan < 6.
  const baseCut = Math.max(10.5, otsu);
  const cuts = [baseCut, baseCut * 1.35, baseCut * 0.78];

  const meta = {
    cutMask: outArr, W, H, S, baseCut, usableCount, data,
  };
  const pool = [];
  let rejected = { ok: false };
  const rOpen = Math.max(2, Math.round(1.4 * S));
  for (const tCut of cuts) {
    const fg = new Uint8Array(n);
    for (let q = 0; q < n; q++) if (!blocked[q] && score[q] > tCut) fg[q] = 1;
    const opened = openMask(fg, W, H, rOpen);
    for (let q = 0; q < n; q++) if (blocked[q]) opened[q] = 0;
    rejected = collectCandidates(opened, W, H, S, { ...meta, tCut }, pool, rejected);
  }
  // Si no hay candidato por color (calcetín/piel del mismo color que el suelo), pista de bordes.
  if (!pool.length) {
    const masks = edgeForegroundMasks(data, W, H, blocked);
    for (const m of masks) {
      rejected = collectCandidates(m, W, H, S, { ...meta, tCut: baseCut, mode: 'edge' }, pool, rejected);
      if (pool.length) break;
    }
  }
  if (!pool.length) return rejected;
  pool.sort((a, b) => b.score - a.score);
  const best = pool[0];
  return best;
}
