// Generador de escenas "tipo foto real" para estrés del detector de DNI/tarjeta:
// resolución de móvil, tarjeta pequeña en el encuadre, textura densa dentro del DNI
// (texto, foto, chip, MRZ, holograma), esquinas redondeadas, desenfoque, ruido, luz desigual,
// suelos variados (tarima, baldosa clara con juntas, moqueta ruidosa), inclinaciones fuertes,
// brillos especulares y sombras. Sin dependencias de navegador.
import { homography, applyH } from '../js/geometry.js';

export const CARD_W = 54, CARD_H = 85.6;
export const A4 = { widthMm: 210, heightMm: 297 };

function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Proyección pinhole (idéntica a la de core.test.mjs). */
export function projectPaper({ imgW = 1600, imgH = 1200, paper, height = 1000, tilt = 15, yaw = 0, roll = 0, f = 1200, lookAt = null }) {
  const t = (tilt * Math.PI) / 180, y = (yaw * Math.PI) / 180, r = (roll * Math.PI) / 180;
  const ct = Math.cos(t), st = Math.sin(t), cy = Math.cos(y), sy = Math.sin(y), cr = Math.cos(r), sr = Math.sin(r);
  const W0 = paper.widthMm, H0 = paper.heightMm;
  const lx = lookAt ? lookAt[0] : W0 / 2;
  const ly = lookAt ? lookAt[1] : H0 / 2;
  const C = [lx, ly - height * Math.tan(t), height];
  const project = (u, v) => {
    const x = u * cy - v * sy;
    const w = u * sy + v * cy;
    const dx = x - C[0], dy = w - C[1], dz = -C[2];
    const Xc = dx;
    const Yc = dy * ct + dz * st;
    const Zc = dy * st - dz * ct;
    const Xr = Xc * cr - Yc * sr;
    const Yr = Xc * sr + Yc * cr;
    return [imgW / 2 + (f * Xr) / Zc, imgH / 2 - (f * Yr) / Zc];
  };
  const W = paper.widthMm, H = paper.heightMm;
  return [project(0, 0), project(W, 0), project(W, H), project(0, H)];
}

// ── Texturas de tarjeta (coordenadas de tarjeta en mm: x 0..W corto, y 0..H largo) ──

const layouts = new Map();
function layoutFor(seed, W, H) {
  const key = `${seed}:${W}:${H}`;
  if (layouts.has(key)) return layouts.get(key);
  const rand = mulberry(seed);
  // filas de texto densas (como un DNI real: etiquetas y valores en gris oscuro)
  const rows = [];
  for (let y = 18.5; y < 44; y += 2.35) {
    let x = 4 + rand() * 1.5;
    const segs = [];
    while (x < 34.5) {
      const len = 1.6 + rand() * 8.5;
      const x2 = Math.min(35.5, x + len);
      segs.push([x, x2]);
      x = x2 + 0.9 + rand() * 1.2;
    }
    rows.push({ y, h: 0.75 + rand() * 0.45, segs });
  }
  // MRZ: dos filas de caracteres
  const mrz = [];
  for (const y of [70.6, 74.6]) {
    const segs = [];
    for (let x = 5.5; x < 48.5; x += 2.3) {
      if (rand() < 0.14) continue;
      segs.push([x, x + 1.45]);
    }
    mrz.push({ y, h: 2.5, segs });
  }
  // banda de firma / número
  const numberBlocks = [];
  for (let x = 6; x < 47; x += 3.4) numberBlocks.push([x, x + 2.2 + rand() * 0.8]);
  const layout = { rows, mrz, numberBlocks, rand: mulberry(seed + 7) };
  layouts.set(key, layout);
  return layout;
}

function roundedInside(x, y, W, H, rad) {
  if (x < 0 || x > W || y < 0 || y > H) return false;
  const qx = x < rad ? rad - x : x > W - rad ? x - (W - rad) : 0;
  const qy = y < rad ? rad - y : y > H - rad ? y - (H - rad) : 0;
  return !(qx > 0 && qy > 0 && qx * qx + qy * qy > rad * rad);
}

/**
 * Color de la tarjeta en (x,y) mm. Devuelve null fuera (incluidas esquinas redondeadas).
 * Estilos: 'dni' (anverso DNI 3.0 azul muy claro), 'dniBack' (reverso claro con código de
 * barras y MRZ), 'blue' (tarjeta bancaria azul oscuro), 'red' (naranja) y 'white' (blanca).
 */
export function cardColorAt(x, y, W, H, style) {
  if (style === 'paper') {
    if (x < 0 || x > W || y < 0 || y > H) return null;
    const sh = 0.9 + 0.1 * Math.min(1, y / H);
    let r = 242 * sh, g = 240 * sh, b = 234 * sh;
    if (Math.min(x, W - x, y, H - y) < 0.9) { r *= 0.9; g *= 0.9; b *= 0.9; }
    return [r, g, b];
  }
  const rad = 3.18;
  if (!roundedInside(x, y, W, H, rad)) return null;
  const lay = layoutFor(style === 'dni' ? 11 : style === 'dniBack' ? 23 : 37, W, H);
  let r, g, b;
  const ty = y / H, tx = x / W;
  if (style === 'dni') {
    // fondo azul muy claro con degradado diagonal y banda inferior más azulada
    r = 214 - 16 * ty - 6 * tx; g = 226 - 14 * ty - 4 * tx; b = 238 - 8 * ty;
    if (y > H * 0.84) { r -= 22; g -= 16; b -= 6; } // franja inferior azul
    // cabecera: banda azul y texto
    if (y > 3.2 && y < 8.6 && x > 3 && x < 30) { r = 34; g = 74; b = 128; }
    if (y > 9.6 && y < 10.9 && x > 4 && x < 20) { r = 52; g = 66; b = 96; }
    // holograma/escudo arriba a la derecha (iridiscente, claro)
    if (x > 33 && x < 51 && y > 2.6 && y < 10.5) {
      const s = 0.5 + 0.5 * Math.sin((x * 1.1 + y * 0.7) * 1.9);
      r = 208 + 22 * s; g = 214 + 14 * s; b = 224 + 8 * (1 - s);
    }
    // foto: marco claro + fondo azul grisáceo + cara + pelo + hombros
    if (x > 36.6 && x < 50.6 && y > 11.6 && y < 34.4) {
      if (x < 37.4 || x > 49.8 || y < 12.4 || y > 33.6) { r = 238; g = 240; b = 242; }
      else {
        r = 170; g = 186; b = 204;
        const fx = (x - 43.6) / 4.3, fy = (y - 21.5) / 5.4;
        if (fx * fx + fy * fy < 1) { r = 204; g = 166; b = 138; } // cara
        const hy = (y - 16.4) / 2.3;
        if (y < 18.2 && Math.abs(x - 43.6) < 4.6 && hy * hy + ((x - 43.6) / 4.8) ** 2 < 1) { r = 58; g = 46; b = 38; } // pelo
        if (y > 28.2) { r = 52; g = 64; b = 92; } // hombros
      }
    }
    // chip dorado
    if (x > 8.5 && x < 16.5 && y > 45 && y < 51.6) {
      r = 188 + 14 * Math.sin((x + y) * 1.7); g = 158 + 12 * Math.sin((x + y) * 1.7); b = 92;
      if ((x > 12.1 && x < 12.9) || (y > 47.9 && y < 48.6) || (x > 10.2 && x < 10.9) || (x > 14.1 && x < 14.8)) { r = 150; g = 124; b = 66; }
    }
    // firmas/texto
    for (const row of lay.rows) {
      if (y >= row.y && y <= row.y + row.h) {
        for (const [x0, x1] of row.segs) if (x >= x0 && x <= x1) { r = 56 + 10 * tx; g = 62; b = 78; break; }
      }
    }
    // número / banda
    if (y > 57 && y < 61.2) for (const [x0, x1] of lay.numberBlocks) if (x >= x0 && x <= x1) { r = 44; g = 48; b = 66; break; }
    // MRZ
    for (const row of lay.mrz) {
      if (y >= row.y && y <= row.y + row.h) {
        for (const [x0, x1] of row.segs) if (x >= x0 && x <= x1) { r = 42; g = 46; b = 58; break; }
      }
    }
    // sello circular abajo a la derecha
    const sx = x - 44, sy = y - 64;
    if (sx * sx + sy * sy < 16 && sx * sx + sy * sy > 9) { r = 120; g = 132; b = 154; }
  } else if (style === 'dniBack') {
    // reverso: fondo claro con bloque de datos, código de barras y MRZ
    r = 232 - 8 * ty; g = 234 - 8 * ty; b = 236 - 6 * ty;
    if (x > 4 && x < 30 && y > 6 && y < 8.5) { r = 40; g = 70; b = 118; } // cabecera
    for (const row of lay.rows) {
      if (row.y > 36) break;
      if (y >= row.y && y <= row.y + row.h) for (const [x0, x1] of row.segs) if (x >= x0 && x <= x1) { r = 60; g = 64; b = 76; break; }
    }
    // código de barras: barras verticales oscuras
    if (y > 40 && y < 52 && x > 6 && x < 48) {
      const bx = (x - 6) / 1.15;
      const bar = Math.floor(bx) % 3 === 0 || (Math.floor(bx * 2.1) % 5 === 0);
      if (bar) { r = 34; g = 34; b = 40; }
    }
    // foto fantasma / holograma
    if (x > 30 && x < 50 && y > 8 && y < 24) {
      const s = 0.5 + 0.5 * Math.sin((x - y) * 0.9);
      r = 204 + 26 * s; g = 210 + 18 * s; b = 218 + 10 * s;
    }
    for (const row of lay.mrz) {
      if (y >= row.y && y <= row.y + row.h) {
        for (const [x0, x1] of row.segs) if (x >= x0 && x <= x1) { r = 40; g = 44; b = 56; break; }
      }
    }
    if (y > 60 && y < 66 && x > 5 && x < 49) { r = 216 - 6 * Math.sin(x); g = 218; b = 222; } // banda gris
  } else if (style === 'blue') {
    r = 24 + 6 * Math.sin(y / 9) + 8 * ty; g = 50 + 6 * ty; b = 112 + 14 * (1 - ty) + 8 * Math.sin(y / 14);
    if (x > 8 && x < 18 && y > 36 && y < 46) { r = 190 + 12 * Math.sin((x + y) * 1.6); g = 160; b = 96; }
    if (y > 56 && y < 60.5) for (const [x0, x1] of lay.numberBlocks) if (x >= x0 && x <= x1) { r = 232; g = 234; b = 238; break; }
    if (x > 34 && x < 49 && y > 8 && y < 18) {
      const s = 0.5 + 0.5 * Math.sin((x + y) * 1.7);
      r = 120 + 60 * s; g = 150 + 40 * s; b = 190 + 30 * (1 - s);
    }
    if (y > 76 && y < 78.5 && x > 6 && x < 46) { r = 210; g = 214; b = 220; }
  } else if (style === 'red') {
    r = 198; g = 62 + 8 * Math.sin(y / 12); b = 46;
    if (y > 56 && y < 60.5) for (const [x0, x1] of lay.numberBlocks) if (x >= x0 && x <= x1) { r = 240; g = 236; b = 226; break; }
    if (x > 8 && x < 18 && y > 36 && y < 46) { r = 214; g = 196; b = 140; }
  } else { // 'white'
    r = 234 - 6 * ty; g = 234 - 6 * ty; b = 232 - 4 * ty;
    for (const row of lay.rows) {
      if (y >= row.y && y <= row.y + row.h) for (const [x0, x1] of row.segs) if (x >= x0 && x <= x1) { r = 150; g = 152; b = 156; break; }
    }
    if (x > 30 && x < 50 && y > 40 && y < 58) { r = 220; g = 226; b = 234; }
  }
  // sombreado interno y borde biselado
  const shade = 0.95 + 0.07 * Math.min(1, y / H);
  r *= shade; g *= shade; b *= shade;
  const edge = Math.min(x, W - x, y, H - y);
  if (edge < 0.7) { r *= 0.84; g *= 0.84; b *= 0.84; }
  return [r, g, b];
}

// ── Render realista ──

/**
 * Renderiza una escena tipo foto de móvil. Devuelve { data, width, height, corners, foot }.
 * `corners` son las 4 esquinas reales de la referencia en px de la imagen.
 */
export function renderRealisticScene(opts = {}) {
  const {
    imgW = 1600, imgH = 1200, paper = { widthMm: CARD_W, heightMm: CARD_H },
    height = 1000, tilt = 15, yaw = 0, roll = 0, f = 1200, lookAt = null,
    cardStyle = 'dni', floor = 'wood', noise = 9, blur = 1,
    lighting = [0.12, -0.1], glare = null, shadowBand = null,
    foot = { len: 266, angleDeg: 5, gap: 14 }, footSide = 1, footCenter = null,
    footStyle = 'skin', seed = 3, leg = null, footShadow = null,
  } = opts;
  const W = paper.widthMm, H = paper.heightMm;
  const corners = projectPaper({ imgW, imgH, paper, height, tilt, yaw, roll, f, lookAt });
  const Hmm = homography(corners, [[0, 0], [W, 0], [W, H], [0, H]]);
  const rand = mulberry(seed * 977 + 13);

  // Pie en coordenadas del mundo (mm), a la derecha (footSide=1) o izquierda (-1) de la referencia.
  const footLen = foot ? foot.len : 0;
  const fc = foot ? (footCenter || [W / 2 + footSide * (W / 2 + foot.gap + 50), H / 2]) : null;
  const ang = foot ? (foot.angleDeg * Math.PI) / 180 : 0;
  const FOOT_STYLES = {
    skin: [221, 170, 138], light: [236, 192, 160], dark: [150, 102, 72],
    sockW: [240, 240, 236], sockK: [40, 40, 44], sockG: [152, 154, 157],
  };
  const footRGB = FOOT_STYLES[footStyle] || FOOT_STYLES.skin;
  const ca = Math.cos(ang), sa = Math.sin(ang);
  const inFoot = (x, y) => {
    if (!foot) return false;
    const dx = x - fc[0], dy = y - fc[1];
    const s = dx * sa - dy * ca + footLen / 2;
    const t = dx * ca + dy * sa;
    if (s < 0 || s > footLen) return false;
    const rCap = 34;
    let cap = 1;
    if (s < rCap) cap = Math.sqrt(Math.max(0, 1 - ((rCap - s) / rCap) ** 2));
    else if (s > footLen - 26) cap = Math.sqrt(Math.max(0, 1 - ((s - (footLen - 26)) / 26) ** 2));
    const width = 60 + 38 * Math.exp(-(((s / footLen - 0.74) / 0.105) ** 2));
    return Math.abs(t) <= (width / 2) * cap;
  };
  const inLeg = (x, y) => {
    if (!foot || !leg) return false;
    const dx = x - fc[0], dy = y - fc[1];
    const s = dx * sa - dy * ca + footLen / 2;
    const t = dx * ca + dy * sa;
    if (s > 8 || s < -leg.extra) return false;
    const u = Math.min(1, Math.max(0, -s / leg.extra));
    const w = leg.width0 + (leg.width1 - leg.width0) * u;
    return Math.abs(t) <= w / 2;
  };
  const inShadowShape = (x, y) => {
    if (!footShadow) return false;
    const xs = x - footShadow.dx, ys = y - footShadow.dy;
    return inFoot(xs, ys) || inLeg(xs, ys);
  };

  // Textura del suelo en coordenadas de imagen y del mundo (para juntas de baldosa).
  const floorColor = (px, py, wx, wy) => {
    switch (floor) {
      case 'gray': return [152, 153, 154];
      case 'light': return [196 + 5 * Math.sin(py / 70), 192, 184];
      case 'tile': {
        // baldosa clara con juntas cada 450 mm
        let c = [206, 205, 200];
        const fx = ((wx % 450) + 450) % 450, fy = ((wy % 450) + 450) % 450;
        if (fx < 3.2 || fy < 3.2) c = [158, 156, 150];
        const grain = 4 * Math.sin(px / 23 + wy / 17);
        return [c[0] + grain, c[1] + grain, c[2] + grain];
      }
      case 'beige': return [178 + 8 * Math.sin(py / 60) + 4 * Math.sin(px / 24), 160 + 7 * Math.sin(py / 60), 136 + 5 * Math.sin(py / 60)];
      case 'carpet': return [122 + 10 * Math.sin(px / 3.1 + py / 4.3), 120 + 10 * Math.sin(px / 3.3), 117];
      case 'dark': return [74, 72, 70];
      case 'white': return [236, 235, 232];
      default: return [128 + 10 * Math.sin(py / 90), 108 + 8 * Math.sin(px / 130), 86];
    }
  };

  const out = new Uint8ClampedArray(imgW * imgH * 4);
  const blurPass = blur;
  // Render base (sin desenfoque) y luego pasa [1 2 1] horizontal y vertical.
  for (let py = 0; py < imgH; py++) {
    for (let px = 0; px < imgW; px++) {
      const o = (py * imgW + px) * 4;
      const n = (rand() - 0.5) * 2 * noise;
      const [mmx, mmy] = applyH(Hmm, px + 0.5, py + 0.5);
      let [r, g, b] = floorColor(px, py, mmx, mmy);
      // sombra proyectada del pie/pierna sobre el suelo (antes de tarjeta y pie)
      if (footShadow) {
        let k = 1;
        const dim = footShadow.dim ?? 0.65;
        if (footShadow.blur) {
          const bl = footShadow.blur;
          let acc = 0;
          for (const [ox, oy] of [[0, 0], [bl, 0], [-bl, 0], [0, bl], [0, -bl]]) {
            if (inShadowShape(mmx + ox, mmy + oy)) acc++;
          }
          k = 1 - (1 - dim) * (acc / 5);
        } else if (inShadowShape(mmx, mmy)) k = dim;
        r *= k; g *= k; b *= k;
      }
      const cc = cardColorAt(mmx, mmy, W, H, cardStyle);
      if (cc) { r = cc[0]; g = cc[1]; b = cc[2]; }
      if (foot && inFoot(mmx + 4, mmy - 4) && !inFoot(mmx, mmy)) { r *= 0.74; g *= 0.74; b *= 0.76; }
      if (inLeg(mmx, mmy)) {
        const ls = leg.colorScale ?? 1;
        r = footRGB[0] * ls; g = footRGB[1] * ls; b = footRGB[2] * ls;
      }
      if (inFoot(mmx, mmy)) {
        const sh = 0.9 + 0.1 * Math.cos((mmx - fc[0]) / 30);
        r = footRGB[0] * sh; g = footRGB[1] * sh; b = footRGB[2] * sh;
      }
      // luz desigual + viñeteo
      const vx = px / imgW - 0.5, vy = py / imgH - 0.5;
      let light = 1 + lighting[0] * (px / imgW - 0.5) * 2 + lighting[1] * (py / imgH - 0.5) * 2;
      light *= 1 - 0.22 * Math.hypot(vx, vy) * 1.4;
      // banda de sombra (mano/móvil)
      if (shadowBand) {
        const sb = shadowBand;
        if (px > sb.x0 * imgW && px < sb.x1 * imgW && py > sb.y0 * imgH && py < sb.y1 * imgH) light *= sb.dim || 0.72;
      }
      r *= light; g *= light; b *= light;
      // brillo especular (en coordenadas normalizadas de la tarjeta si está dentro)
      if (glare) {
        const gx = (mmx / W - glare.u) / glare.ru, gy = (mmy / H - glare.v) / glare.rv;
        const d2 = gx * gx + gy * gy;
        if (d2 < 3.5) {
          const k = glare.k * Math.exp(-d2 * 1.4);
          r += k * 255; g += k * 255; b += k * 250;
        }
      }
      out[o] = r + n; out[o + 1] = g + n * 0.9; out[o + 2] = b + n * 0.8; out[o + 3] = 255;
    }
  }

  // Desenfoque separable [1 2 1]/4 (simula sensor + lente).
  let img = { data: out, width: imgW, height: imgH };
  for (let k = 0; k < blurPass; k++) img = blur121(img);

  const footInfo = foot ? { len: foot.len, center: fc } : null;
  return { data: img.data, width: imgW, height: imgH, corners, foot: footInfo };
}

function blur121(img) {
  const { width: w, height: h, data: src } = img;
  const tmp = new Uint8ClampedArray(src.length);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const i = (row + x) * 4;
      const a = (row + (x > 0 ? x - 1 : 0)) * 4;
      const c = (row + (x < w - 1 ? x + 1 : w - 1)) * 4;
      tmp[i] = (src[a] + 2 * src[i] + src[c]) >> 2;
      tmp[i + 1] = (src[a + 1] + 2 * src[i + 1] + src[c + 1]) >> 2;
      tmp[i + 2] = (src[a + 2] + 2 * src[i + 2] + src[c + 2]) >> 2;
      tmp[i + 3] = 255;
    }
  }
  const out = new Uint8ClampedArray(src.length);
  for (let y = 0; y < h; y++) {
    const up = (y > 0 ? y - 1 : 0) * w, row = y * w, dn = (y < h - 1 ? y + 1 : h - 1) * w;
    for (let x = 0; x < w; x++) {
      const i = (row + x) * 4;
      const a = (up + x) * 4, c = (dn + x) * 4;
      out[i] = (tmp[a] + 2 * tmp[i] + tmp[c]) >> 2;
      out[i + 1] = (tmp[a + 1] + 2 * tmp[i + 1] + tmp[c + 1]) >> 2;
      out[i + 2] = (tmp[a + 2] + 2 * tmp[i + 2] + tmp[c + 2]) >> 2;
      out[i + 3] = 255;
    }
  }
  return { data: out, width: w, height: h };
}

/** Reducción por media de caja sobre el área de origen (como el canvas del navegador). */
export function downscale(img, maxSide) {
  const k = Math.min(1, maxSide / Math.max(img.width, img.height));
  const w = Math.max(32, Math.round(img.width * k));
  const h = Math.max(32, Math.round(img.height * k));
  if (k === 1) return { data: img.data, width: img.width, height: img.height };
  const out = new Uint8ClampedArray(w * h * 4);
  const sx = img.width / w, sy = img.height / h;
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * sy), y1 = Math.max(y0 + 1, Math.min(img.height, Math.floor((y + 1) * sy)));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * sx), x1 = Math.max(x0 + 1, Math.min(img.width, Math.floor((x + 1) * sx)));
      let r = 0, g = 0, b = 0, cnt = 0;
      for (let yy = y0; yy < y1; yy++) {
        const row = yy * img.width;
        for (let xx = x0; xx < x1; xx++) {
          const o = (row + xx) * 4;
          r += img.data[o]; g += img.data[o + 1]; b += img.data[o + 2]; cnt++;
        }
      }
      const o = (y * w + x) * 4;
      out[o] = r / cnt; out[o + 1] = g / cnt; out[o + 2] = b / cnt; out[o + 3] = 255;
    }
  }
  return { data: out, width: w, height: h };
}
