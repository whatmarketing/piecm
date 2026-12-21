// Genera fotos sintéticas de prueba (PNG) con las que probar la app en el navegador.
// Uso: bun tests/make_samples.mjs
import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homography, applyH } from '../js/geometry.js';
import { PAPER_PRESETS, CARD_REF } from '../js/vision.js';

const here = import.meta.dirname;
const PAPER = PAPER_PRESETS.a4;

function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

function projectPaper({ imgW = 1200, imgH = 900, paper = PAPER, height = 850, tilt = 12, yaw = 4, f = 1000, lookAt = null }) {
  const t = (tilt * Math.PI) / 180, y = (yaw * Math.PI) / 180;
  const ct = Math.cos(t), st = Math.sin(t), cy = Math.cos(y), sy = Math.sin(y);
  const lx = lookAt ? lookAt[0] : paper.widthMm / 2;
  const ly = lookAt ? lookAt[1] : paper.heightMm / 2;
  const C = [lx, ly - height * Math.tan(t), height];
  const project = (u, v) => {
    const x = u * cy - v * sy, w = u * sy + v * cy;
    const dx = x - C[0], dy = w - C[1], dz = -C[2];
    const Xc = dx, Yc = dy * ct + dz * st, Zc = dy * st - dz * ct;
    return [imgW / 2 + (f * Xc) / Zc, imgH / 2 - (f * Yc) / Zc];
  };
  const W = paper.widthMm, H = paper.heightMm;
  return [project(0, 0), project(W, 0), project(W, H), project(0, H)];
}

/** Color de la referencia (mm de plano). Estilos: 'paper', 'dni', 'blue', 'red'. */
function refColorAt(mmx, mmy, W, H, style) {
  if (mmx < 0 || mmx > W || mmy < 0 || mmy > H) return null;
  if (style !== 'paper') {
    const rad = 3.2;
    const qx = mmx < rad ? rad - mmx : mmx > W - rad ? mmx - (W - rad) : 0;
    const qy = mmy < rad ? rad - mmy : mmy > H - rad ? mmy - (H - rad) : 0;
    if (qx > 0 && qy > 0 && qx * qx + qy * qy > rad * rad) return null;
  }
  const shade = 0.88 + 12 / 100 * Math.min(1, mmy / H);
  let r, g, b;
  if (style === 'dni') {
    const t = mmy / H;
    r = 210 - 14 * t; g = 224 - 12 * t; b = 236 - 6 * t;
    if (mmx > W * 0.52 && mmx < W * 0.86 && mmy > H * 0.12 && mmy < H * 0.30) { r = 190; g = 198; b = 204; }
    if (mmx > W * 0.60 && mmx < W * 0.78 && mmy > H * 0.40 && mmy < H * 0.50) { r = 182; g = 154; b = 98; }
    if (mmy > H * 0.66 && mmy < H * 0.71 && mmx > W * 0.10 && mmx < W * 0.90) { r = 54; g = 62; b = 86; }
    if (mmy > H * 0.75 && mmy < H * 0.78 && mmx > W * 0.10 && mmx < W * 0.72) { r = 88; g = 96; b = 116; }
  } else if (style === 'blue') {
    r = 26 + 5 * Math.sin(mmy / 9); g = 54; b = 118 + 8 * Math.sin(mmy / 14);
    if (mmx > W * 0.14 && mmx < W * 0.86 && mmy > H * 0.70 && mmy < H * 0.78) { r = 196; g = 202; b = 208; }
  } else if (style === 'red') {
    r = 196; g = 62 + 8 * Math.sin(mmy / 12); b = 46;
    if (mmx > W * 0.55 && mmx < W * 0.86 && mmy > H * 0.30 && mmy < H * 0.50) { r = 240; g = 236; b = 226; }
  } else {
    r = 242; g = 240; b = 234;
  }
  r *= shade; g *= shade; b *= shade;
  if (Math.min(mmx, W - mmx, mmy, H - mmy) < 0.9) { r *= 0.9; g *= 0.9; b *= 0.9; }
  return [r, g, b];
}

function renderScene({ imgW = 1200, imgH = 900, corners, paper = PAPER, footMm = 265, footAngleDeg = 7, seed = 7, footOffset = [0, 0], floor = 'wood', refStyle = 'paper' }) {
  const data = new Uint8ClampedArray(imgW * imgH * 4);
  const rand = rng(seed);
  const W = paper.widthMm, H = paper.heightMm;
  const Hmm = homography(corners, [[0, 0], [W, 0], [W, H], [0, H]]);
  const ang = (footAngleDeg * Math.PI) / 180;
  const ca = Math.cos(ang), sa = Math.sin(ang);
  const cxFoot = W / 2 + footOffset[0], cyFoot = H / 2 + footOffset[1];
  const inFoot = (x, y) => {
    if (footMm <= 0) return false;
    const dx = x - cxFoot, dy = y - cyFoot;
    const s = dx * sa - dy * ca + footMm / 2;
    const t = dx * ca + dy * sa;
    if (s < 0 || s > footMm) return false;
    const rCap = 34;
    let cap = 1;
    if (s < rCap) cap = Math.sqrt(Math.max(0, 1 - ((rCap - s) / rCap) ** 2));
    else if (s > footMm - 26) cap = Math.sqrt(Math.max(0, 1 - ((s - (footMm - 26)) / 26) ** 2));
    const width = 60 + 38 * Math.exp(-((((s / footMm) - 0.74) / 0.105) ** 2));
    return Math.abs(t) <= (width / 2) * cap;
  };
  const inFootShadow = (x, y) => inFoot(x + 3.5, y - 3.5) && !inFoot(x, y);

  for (let py = 0; py < imgH; py++) {
    for (let px = 0; px < imgW; px++) {
      const o = (py * imgW + px) * 4;
      const n = rand() * 16 - 8;
      const vig = 1 - 0.24 * Math.hypot((px - imgW / 2) / imgW, (py - imgH / 2) / imgH);
      // suelo: tarima gris-marrón con vetas suaves ('wood'), gris liso ('gray') o claro ('light')
      let r, g, b;
      if (floor === 'gray') { r = 152 + n; g = 153 + n; b = 154 + n; }
      else if (floor === 'light') { r = 196 + n + 5 * Math.sin(py / 70); g = 192 + n; b = 184 + n; }
      else { r = 117 + n + 9 * Math.sin(py / 46 + Math.sin(px / 210) * 2); g = 101 + n + 7 * Math.sin(px / 140); b = 83 + n; }
      r *= vig; g *= vig; b *= vig;
      const [mmx, mmy] = applyH(Hmm, px + 0.5, py + 0.5);
      const rc = refColorAt(mmx, mmy, W, H, refStyle);
      if (rc) { r = rc[0]; g = rc[1]; b = rc[2]; }
      // El pie puede estar encima de la referencia o en el suelo, a su lado.
      if (inFootShadow(mmx, mmy)) { r *= 0.74; g *= 0.74; b *= 0.76; }
      if (inFoot(mmx, mmy)) {
        const sh = 0.9 + 0.1 * Math.cos((mmx - cxFoot) / 28);
        r = 224 * sh; g = 172 * sh; b = 140 * sh;
      }
      data[o] = r; data[o + 1] = g; data[o + 2] = b; data[o + 3] = 255;
    }
  }
  return { data, width: imgW, height: imgH };
}

// ── PNG mínimo (RGBA, filtro 0) ──
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function writePng(path, img) {
  const { width: w, height: h, data } = img;
  const stride = w * 4 + 1;
  const raw = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    raw[y * stride] = 0;
    Buffer.from(data.buffer, data.byteOffset + y * w * 4, w * 4).copy(raw, y * stride + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  writeFileSync(path, png);
  console.log('escrito', path, `${(png.length / 1024).toFixed(0)} KB`);
}

// Muestra 1: folio A4 vertical, pie de 26,5 cm
{
  const corners = projectPaper({ height: 760, tilt: 12, yaw: 4 });
  const img = renderScene({ corners, footMm: 265 });
  writePng(join(here, 'sample-a4.png'), img);
}

// Muestra 2: folio A4 con el lado largo en horizontal (yaw 92°), pie de 27,3 cm
{
  const corners = projectPaper({ height: 760, tilt: 10, yaw: 92 });
  const img = renderScene({ corners, footMm: 273, footAngleDeg: -5, seed: 21 });
  writePng(join(here, 'sample-a4-landscape.png'), img);
}

// Muestra 3: sin folio — DNI 3.0 en el suelo con el pie al lado (26,6 cm)
{
  const card = CARD_REF;
  const footCx = card.widthMm + 14 + 50;
  const corners = projectPaper({ paper: card, height: 680, tilt: 8, yaw: 3, lookAt: [95, 43] });
  const img = renderScene({ corners, paper: card, footMm: 266, footAngleDeg: 7, seed: 31, footOffset: [footCx - card.widthMm / 2, 0], refStyle: 'dni' });
  writePng(join(here, 'sample-card.png'), img);
}

// Muestra 3b: sin folio — tarjeta bancaria azul oscuro sobre suelo claro (24,8 cm)
{
  const card = CARD_REF;
  const footCx = card.widthMm + 14 + 50;
  const corners = projectPaper({ paper: card, height: 700, tilt: 9, yaw: -6, lookAt: [95, 43] });
  const img = renderScene({ corners, paper: card, footMm: 248, footAngleDeg: 4, seed: 51, footOffset: [footCx - card.widthMm / 2, 0], floor: 'light', refStyle: 'blue' });
  writePng(join(here, 'sample-card-blue.png'), img);
}

// Muestra 4: folio A4 con el pie al lado (sin pisar el papel), 27,0 cm
{
  const corners = projectPaper({ height: 900, tilt: 10, yaw: 5, lookAt: [150, 148.5] });
  const img = renderScene({ corners, footMm: 270, footAngleDeg: -5, seed: 41, footOffset: [210 + 12 + 50 - 105, 0] });
  writePng(join(here, 'sample-beside.png'), img);
}

// Muestra 5: folio A4 vacío (sin pie) → la app debe pedir ajuste manual
{
  const corners = projectPaper({ height: 760, tilt: 12, yaw: 4 });
  const img = renderScene({ corners, footMm: 0 });
  writePng(join(here, 'sample-empty.png'), img);
}

// Muestra 6: solo suelo, sin folio → no debe detectar folio
{
  const imgW = 1200, imgH = 900;
  const data = new Uint8ClampedArray(imgW * imgH * 4);
  const rand = rng(99);
  for (let py = 0; py < imgH; py++) {
    for (let px = 0; px < imgW; px++) {
      const o = (py * imgW + px) * 4;
      const n = rand() * 18 - 9;
      const vig = 1 - 0.25 * Math.hypot((px - imgW / 2) / imgW, (py - imgH / 2) / imgH);
      data[o] = (118 + n + 9 * Math.sin(py / 46)) * vig;
      data[o + 1] = (102 + n) * vig;
      data[o + 2] = (84 + n) * vig;
      data[o + 3] = 255;
    }
  }
  writePng(join(here, 'sample-nopaper.png'), { data, width: imgW, height: imgH });
}
