// Geometría: homografía, rectificación bilineal, hull convexo, simplificación y PCA.
// Convención de coordenadas: índice de píxel (el centro del píxel (i, j) es (i, j)).

/** Resuelve A·x = b por eliminación gaussiana con pivote parcial. */
export function solveLinear(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    }
    if (Math.abs(M[piv][col]) < 1e-12) throw new Error('Sistema singular');
    if (piv !== col) [M[piv], M[col]] = [M[col], M[piv]];
    const d = M[col][col];
    for (let c = col; c <= n; c++) M[col][c] /= d;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r][col];
      if (f === 0) continue;
      for (let c = col; c <= n; c++) M[r][c] -= f * M[col][c];
    }
  }
  return M.map((row) => row[n]);
}

/** Homografía (3×3, fila mayor) que lleva 4 puntos `from` a 4 puntos `to`. */
export function homography(from, to) {
  const A = [];
  const b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = from[i];
    const [X, Y] = to[i];
    A.push([x, y, 1, 0, 0, 0, -X * x, -X * y]);
    b.push(X);
    A.push([0, 0, 0, x, y, 1, -Y * x, -Y * y]);
    b.push(Y);
  }
  const h = solveLinear(A, b);
  return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
}

/** Aplica una homografía a (x, y): devuelve [X, Y]. */
export function applyH(H, x, y) {
  const w = H[6] * x + H[7] * y + H[8];
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
}

/**
 * Rectifica: para cada píxel de salida (x, y) muestrea el origen en H(x, y).
 * H va de coordenadas de salida (px) a coordenadas de la imagen original (px).
 * Devuelve { data, width, height } (RGBA). Fuera de la imagen rellena con `fill`.
 */
export function warp(srcImageData, H, outW, outH, fill = [22, 24, 21], validOut = null) {
  const sw = srcImageData.width;
  const sh = srcImageData.height;
  const src = srcImageData.data;
  const out = new Uint8ClampedArray(outW * outH * 4);
  const h0 = H[0], h1 = H[1], h2 = H[2], h3 = H[3], h4 = H[4], h5 = H[5], h6 = H[6], h7 = H[7], h8 = H[8];
  const maxX = sw - 1, maxY = sh - 1;
  let o = 0;
  let vi = 0;
  for (let y = 0; y < outH; y++) {
    const bx = h1 * y + h2, by = h4 * y + h5, bw = h7 * y + h8;
    const ax = h0, ay = h3, aw = h6;
    for (let x = 0; x < outW; x++, o += 4, vi++) {
      const w = aw * x + bw;
      const sx = (ax * x + bx) / w;
      const sy = (ay * x + by) / w;
      if (!(sx >= 0 && sy >= 0 && sx <= maxX && sy <= maxY)) {
        out[o] = fill[0]; out[o + 1] = fill[1]; out[o + 2] = fill[2]; out[o + 3] = 255;
        if (validOut) validOut[vi] = 0;
        continue;
      }
      if (validOut) validOut[vi] = 1;
      const x0 = sx | 0, y0 = sy | 0;
      const x1 = x0 < maxX ? x0 + 1 : maxX;
      const y1 = y0 < maxY ? y0 + 1 : maxY;
      const fx = sx - x0, fy = sy - y0;
      const i00 = (y0 * sw + x0) * 4, i10 = (y0 * sw + x1) * 4;
      const i01 = (y1 * sw + x0) * 4, i11 = (y1 * sw + x1) * 4;
      const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
      out[o] = src[i00] * w00 + src[i10] * w10 + src[i01] * w01 + src[i11] * w11;
      out[o + 1] = src[i00 + 1] * w00 + src[i10 + 1] * w10 + src[i01 + 1] * w01 + src[i11 + 1] * w11;
      out[o + 2] = src[i00 + 2] * w00 + src[i10 + 2] * w10 + src[i01 + 2] * w01 + src[i11 + 2] * w11;
      out[o + 3] = 255;
    }
  }
  return { data: out, width: outW, height: outH };
}

/** Convex hull (Andrew monotone chain). `pts`: [[x, y], …]. Devuelve CCW sin repetir el primero. */
export function convexHull(pts) {
  const p = pts.slice().sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
  if (p.length <= 2) return p;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

export function polygonArea(pts) {
  let s = 0;
  for (let i = 0, n = pts.length; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    s += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(s) / 2;
}

/** Centroide de un polígono (media de vértices; suficiente para ordenar 4 esquinas). */
export function centroid(pts) {
  let x = 0, y = 0;
  for (const p of pts) { x += p[0]; y += p[1]; }
  return [x / pts.length, y / pts.length];
}

/** Ordena 4 puntos en sentido horario (en pantalla, y↓) empezando por el más arriba-izquierda. */
export function orderQuad(pts) {
  const [cx, cy] = centroid(pts);
  const sorted = pts.slice().sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
  let start = 0;
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i][0] + sorted[i][1] < sorted[start][0] + sorted[start][1]) start = i;
  }
  return sorted.slice(start).concat(sorted.slice(0, start));
}

/** ¿Es un cuadrilátero convexo (en cualquier orden cíclico)? */
export function isConvexQuad(pts) {
  if (pts.length !== 4) return false;
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = pts[i], b = pts[(i + 1) % 4], c = pts[(i + 2) % 4];
    const cr = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(cr) < 1e-9) return false;
    const s = Math.sign(cr);
    if (sign && s !== sign) return false;
    sign = s;
  }
  return true;
}

/** Ajuste de recta por mínimos cuadrados totales: { cx, cy, dx, dy }. */
export function fitLine(pts) {
  let mx = 0, my = 0;
  for (const p of pts) { mx += p[0]; my += p[1]; }
  const n = pts.length;
  mx /= n; my /= n;
  let cxx = 0, cyy = 0, cxy = 0;
  for (const p of pts) {
    const dx = p[0] - mx, dy = p[1] - my;
    cxx += dx * dx; cyy += dy * dy; cxy += dx * dy;
  }
  const ang = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
  return { cx: mx, cy: my, dx: Math.cos(ang), dy: Math.sin(ang) };
}

/** Intersección de dos rectas (punto + dirección). */
export function intersectLines(l1, l2) {
  const den = l1.dx * l2.dy - l1.dy * l2.dx;
  if (Math.abs(den) < 1e-9) return null;
  const t = ((l2.cx - l1.cx) * l2.dy - (l2.cy - l1.cy) * l2.dx) / den;
  return [l1.cx + l1.dx * t, l1.cy + l1.dy * t];
}

/**
 * Douglas–Peucker sobre una polilínea abierta. Devuelve los vértices conservados
 * (incluidos los extremos).
 */
export function simplifyDP(pts, eps) {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop();
    if (j - i < 2) continue;
    const ax = pts[i][0], ay = pts[i][1], bx = pts[j][0], by = pts[j][1];
    const ex = bx - ax, ey = by - ay;
    const len = Math.hypot(ex, ey) || 1e-9;
    let best = -1, bestIdx = -1;
    for (let k = i + 1; k < j; k++) {
      const d = Math.abs((pts[k][0] - ax) * ey - (pts[k][1] - ay) * ex) / len;
      if (d > best) { best = d; bestIdx = k; }
    }
    if (best > eps) {
      keep[bestIdx] = 1;
      stack.push([i, bestIdx], [bestIdx, j]);
    }
  }
  const out = [];
  for (let k = 0; k < pts.length; k++) if (keep[k]) out.push(pts[k]);
  return out;
}

/** Distancia euclídea. */
export function dist(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}
