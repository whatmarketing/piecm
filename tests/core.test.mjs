// Test sintético del núcleo (sin navegador): escena proyectada con cámara pinhole real
// → detección del folio → ortofoto → medición del pie → talla.
// Ejecutar: bun tests/core.test.mjs
import {
  detectQuadFromPixels, refineQuad, computeCalibration, rectify, measureFoot,
  defaultMarkers, distanceCm, PAPER_PRESETS, CARD_REF, defaultQuadFor,
  detectCardFromPixels, refineQuadGradient, refineCardQuad, measureFloorFoot, chooseCardCandidate,
  cardOrientationInfo, lengthUncertaintyCm,
} from '../js/vision.js';
import { homography, applyH, dist } from '../js/geometry.js';
import { sizeForLength, formatCm, guideRanges, SIZE_GUIDE } from '../js/sizes.js';
import { renderRealisticScene } from './synth-real.mjs';

const PAPER = PAPER_PRESETS.a4;

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/**
 * Proyecta las 4 esquinas del folio (u,v en mm: (0,0),(W,0),(W,H),(0,H)) con una cámara
 * pinhole situada a `height` mm sobre el suelo, inclinada `tilt`° respecto a la vertical,
 * con giro `yaw`° del folio y `roll`° de la cámara.
 */
function projectPaper({ imgW = 1200, imgH = 900, paper = PAPER, height = 900, tilt = 12, yaw = 4, roll = 0, f = 1000, lookAt = null }) {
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

/**
 * Color de la referencia (mm de plano). null fuera de ella. Estilos: 'paper' (folio blanco),
 * 'dni' (DNI 3.0 azul muy claro con foto, chip y bandas de texto), 'blue' (tarjeta bancaria
 * azul oscuro) y 'red' (tarjeta naranja). Las tarjetas llevan esquinas redondeadas (3,2 mm).
 */
function refColorAt(mmx, mmy, W, H, style) {
  if (mmx < 0 || mmx > W || mmy < 0 || mmy > H) return null;
  if (style !== 'paper') {
    const rad = 3.2;
    const qx = mmx < rad ? rad - mmx : mmx > W - rad ? mmx - (W - rad) : 0;
    const qy = mmy < rad ? rad - mmy : mmy > H - rad ? mmy - (H - rad) : 0;
    if (qx > 0 && qy > 0 && qx * qx + qy * qy > rad * rad) return null;
  }
  const shade = 0.86 + 0.14 * Math.min(1, mmy / H);
  let r, g, b;
  if (style === 'dni') {
    const t = mmy / H;
    r = 210 - 14 * t; g = 224 - 12 * t; b = 236 - 6 * t;
    if (mmx > W * 0.52 && mmx < W * 0.86 && mmy > H * 0.12 && mmy < H * 0.30) { r = 190; g = 198; b = 204; } // foto
    if (mmx > W * 0.60 && mmx < W * 0.78 && mmy > H * 0.40 && mmy < H * 0.50) { r = 182; g = 154; b = 98; } // chip
    if (mmy > H * 0.66 && mmy < H * 0.71 && mmx > W * 0.10 && mmx < W * 0.90) { r = 54; g = 62; b = 86; } // banda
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
  if (Math.min(mmx, W - mmx, mmy, H - mmy) < 0.8) { r *= 0.9; g *= 0.9; b *= 0.9; }
  return [r, g, b];
}

/** Escena procedural: suelo, referencia (con su color/sombreado) y silueta de pie de longitud `footMm`. */
function renderScene({ imgW = 1200, imgH = 900, corners, paper = PAPER, footMm = 264, footAngleDeg = 6, shadow = true, seed = 7, footOffset = [0, 0], floor = 'wood', refStyle = 'paper' }) {
  const data = new Uint8ClampedArray(imgW * imgH * 4);
  const rand = rng(seed);
  const W = paper.widthMm, H = paper.heightMm;
  const rectPts = [[0, 0], [W, 0], [W, H], [0, H]];
  const Hmm = homography(corners, rectPts);

  const ang = (footAngleDeg * Math.PI) / 180;
  const ca = Math.cos(ang), sa = Math.sin(ang);
  const cxFoot = W / 2 + footOffset[0];
  const cyFoot = H / 2 + footOffset[1];
  const inFoot = (x, y) => {
    // eje del pie: de talón (s=0, abajo) a punta (s=L, arriba), girado `ang` respecto a la vertical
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
  const inFootShadow = (x, y) => shadow && inFoot(x + 4, y - 4) && !inFoot(x, y);

  for (let py = 0; py < imgH; py++) {
    for (let px = 0; px < imgW; px++) {
      const o = (py * imgW + px) * 4;
      const n = rand() * 14 - 7;
      const vig = 1 - 0.22 * Math.hypot((px - imgW / 2) / imgW, (py - imgH / 2) / imgH);
      let r, g, b;
      if (floor === 'gray') { r = 152 + n; g = 153 + n; b = 154 + n; }
      else if (floor === 'light') { r = 196 + n + 5 * Math.sin(py / 70); g = 192 + n; b = 184 + n; }
      else { r = 128 + n + 10 * Math.sin(py / 90); g = 108 + n + 8 * Math.sin(px / 130); b = 86 + n; }
      r *= vig; g *= vig; b *= vig;
      const [mmx, mmy] = applyH(Hmm, px + 0.5, py + 0.5);
      const rc = refColorAt(mmx, mmy, W, H, refStyle);
      if (rc) { r = rc[0]; g = rc[1]; b = rc[2]; }
      // El pie puede estar sobre la referencia o en el suelo, a su lado.
      if (inFootShadow(mmx, mmy)) { r *= 0.72; g *= 0.72; b *= 0.74; }
      if (inFoot(mmx, mmy)) {
        const sh = 0.9 + 0.1 * Math.cos((mmx - cxFoot) / 30);
        r = 221 * sh; g = 170 * sh; b = 138 * sh;
      }
      data[o] = r; data[o + 1] = g; data[o + 2] = b; data[o + 3] = 255;
    }
  }
  return { data, width: imgW, height: imgH };
}

/** Reduce como el canvas (media de caja 3×3) a ~320 px de lado mayor. */
function downscale(img, maxSide = 320) {
  const k = Math.min(1, maxSide / Math.max(img.width, img.height));
  const w = Math.max(32, Math.round(img.width * k));
  const h = Math.max(32, Math.round(img.height * k));
  const out = new Uint8ClampedArray(w * h * 4);
  const sx = img.width / w, sy = img.height / h;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0, cnt = 0;
      for (let j = -1; j <= 1; j++) {
        for (let i = -1; i <= 1; i++) {
          const ix = Math.min(img.width - 1, Math.max(0, Math.round((x + 0.5 + i * 0.33) * sx - 0.5)));
          const iy = Math.min(img.height - 1, Math.max(0, Math.round((y + 0.5 + j * 0.33) * sy - 0.5)));
          const o = (iy * img.width + ix) * 4;
          r += img.data[o]; g += img.data[o + 1]; b += img.data[o + 2]; cnt++;
        }
      }
      const o = (y * w + x) * 4;
      out[o] = r / cnt; out[o + 1] = g / cnt; out[o + 2] = b / cnt; out[o + 3] = 255;
    }
  }
  return { data: out, width: w, height: h };
}

function runPipeline(img, paper = PAPER, opts = {}) {
  const small = downscale(img, 320);
  const det = detectQuadFromPixels(small.data, small.width, small.height);
  if (!det.found) throw new Error('No se detectó el folio');
  const sxk = img.width / small.width, syk = img.height / small.height;
  let corners = det.corners.map(([x, y]) => [(x + 0.5) * sxk - 0.5, (y + 0.5) * syk - 0.5]);
  let refined = false;
  if (opts.refine !== false) {
    const r = refineQuad(img, corners, det.thr, Math.max(14, 7 * Math.max(sxk, syk)));
    if (r) { corners = r; refined = true; }
  }
  const cal = computeCalibration(corners, paper, opts);
  const rect = rectify(img, cal);
  const m = measureFoot(rect, cal);
  return { corners, refined, cal, rect, measure: m };
}

let failures = 0;
function check(name, cond, detail = '') {
  if (cond) console.log(`  ok   ${name}${detail ? ' — ' + detail : ''}`);
  else { failures++; console.log(`  FAIL ${name}${detail ? ' — ' + detail : ''}`); }
}

function cornerError(detected, corners) {
  // empareja cada esquina detectada con la proyectada más cercana
  return corners.map((c) => Math.min(...detected.map((d) => dist(c, d))));
}

/** Réplica sin canvas de detectCardQuad: reducción + candidatos + refinado con dirección. */
function detectCardInImage(img, opts = {}) {
  const maxSide = opts.maxSide || 1100;
  const small = downscale(img, maxSide);
  const t0 = performance.now();
  const det = detectCardFromPixels(small.data, small.width, small.height, CARD_REF.heightMm / CARD_REF.widthMm, opts);
  const ms = performance.now() - t0;
  if (!det.found) return { found: false, ms, candidates: [], det };
  const sxk = img.width / small.width, syk = img.height / small.height;
  const toSrc = (p) => [(p[0] + 0.5) * sxk - 0.5, (p[1] + 0.5) * syk - 0.5];
  const scale = Math.max(sxk, syk);
  const cands = [];
  for (const cand of det.candidates.slice(0, 4)) {
    let corners = cand.quad.map(toSrc);
    let refined = false;
    if (opts.refine !== false) {
      const rr = refineCardQuad(img, corners, cand.sideDirs || null);
      if (rr.refined) { corners = rr.corners; refined = true; }
    }
    cands.push({
      corners, refined, score: cand.score + (refined ? 0.05 : 0),
      confidence: refined && cand.confidence === 'alta' ? 'alta' : 'media', geometry: cand,
    });
  }
  cands.sort((a, b) => b.score - a.score);
  return { found: true, corners: cands[0].corners, refined: cands[0].refined, det, ms, candidates: cands };
}

// ── Escenario 1: A4, cámara casi cenital (12°), pie 26,4 cm, sombra ──
{
  console.log('Escenario 1: A4, inclinación 12°, pie 26,4 cm, leve sombra');
  const corners = projectPaper({ height: 850, tilt: 12, yaw: 4 });
  const img = renderScene({ corners, footMm: 264 });
  const { corners: det, refined, measure } = runPipeline(img);
  const errs = cornerError(det, corners);
  check('esquinas refinadas a subpíxel', refined && errs.every((e) => e < 1), `error px: ${errs.map((e) => e.toFixed(2)).join(', ')}`);
  check('mide el pie', measure.ok, `ok=${measure.ok}`);
  if (measure.ok) {
    check('longitud 26,4 ± 0,15 cm', Math.abs(measure.lengthCm - 26.4) < 0.15, `${measure.lengthCm.toFixed(2)} cm`);
    check('confianza alta', measure.confidence === 'alta', `${measure.confidence}, área ${measure.areaCm2.toFixed(0)} cm², aspecto ${measure.aspect.toFixed(2)}`);
    check('no toca el borde', !measure.touchingEdge);
    // En esta escena los dedos quedan hacia el borde cercano de la foto, que la ortofoto
    // normaliza abajo; la punta debe caer en el extremo ancho (antepié).
    const toeMm = (measure.toe.y - 80) / 4, heelMm = (measure.heel.y - 80) / 4;
    check('marcadores en los extremos reales', Math.abs(toeMm - 280) < 4 && Math.abs(heelMm - 17) < 4, `punta ${toeMm.toFixed(1)} mm, talón ${heelMm.toFixed(1)} mm`);
  }
  const row = sizeForLength(measure.lengthCm);
  check('talla EU 42 para 26,4 cm', row.size === 42, `talla ${row.size}, rango ${formatCm(row.min)}–${formatCm(row.max)}`);
}

// ── Escenario 2: folio tumbado (yaw ≈ 90°), cámara cenital 10° ──
{
  console.log('Escenario 2: A4 con el lado largo en horizontal (yaw 90°), pie 25,2 cm');
  const corners = projectPaper({ height: 850, tilt: 10, yaw: 93, roll: 0 });
  const img = renderScene({ corners, footMm: 252, footAngleDeg: -4, seed: 11 });
  const { measure, cal } = runPipeline(img);
  check('ortofoto en vertical', cal.outH > cal.outW && cal.rotated === true, `${cal.outW}×${cal.outH}, rotated=${cal.rotated}`);
  check('mide el pie', measure.ok, `ok=${measure.ok}`);
  if (measure.ok) {
    check('longitud 25,2 ± 0,2 cm', Math.abs(measure.lengthCm - 25.2) < 0.2, `${measure.lengthCm.toFixed(2)} cm`);
    check('talla 40', sizeForLength(measure.lengthCm).size === 40, `talla ${sizeForLength(measure.lengthCm).size}`);
  }
}

// ── Escenario 3: inclinación fuerte (50°) → la orientación automática falla y se fuerza ──
{
  console.log('Escenario 3: A4, inclinación fuerte 50°, pie 27,8 cm girado 14° (orientación forzada vertical)');
  const corners = projectPaper({ height: 520, tilt: 50, yaw: 6, f: 950 });
  const img = renderScene({ corners, footMm: 278, footAngleDeg: 14, shadow: true, seed: 23 });
  const auto = runPipeline(img);
  check('la inclinación fuerte confunde la orientación automática', auto.cal.rotated === true);
  const { measure } = runPipeline(img, PAPER, { rotate: false });
  check('mide el pie', measure.ok, `ok=${measure.ok}`);
  if (measure.ok) {
    check('longitud 27,8 ± 0,2 cm', Math.abs(measure.lengthCm - 27.8) < 0.2, `${measure.lengthCm.toFixed(2)} cm`);
    check('talla 44', sizeForLength(measure.lengthCm).size === 44, `talla ${sizeForLength(measure.lengthCm).size}`);
  }
}

// ── Escenario 4: A3, pie 30,5 cm ──
{
  console.log('Escenario 4: A3, inclinación 14°, pie 30,5 cm');
  const corners = projectPaper({ paper: PAPER_PRESETS.a3, height: 1300, tilt: 14, yaw: -10, f: 950 });
  const img = renderScene({ corners, paper: PAPER_PRESETS.a3, footMm: 305, footAngleDeg: -8, seed: 5 });
  const { measure, cal } = runPipeline(img, PAPER_PRESETS.a3);
  check('orto A3 a 3 px/mm', cal.S === 3, `S=${cal.S}, ${cal.outW}×${cal.outH}`);
  check('mide el pie', measure.ok, `ok=${measure.ok}`);
  if (measure.ok) {
    check('longitud 30,5 ± 0,2 cm', Math.abs(measure.lengthCm - 30.5) < 0.2, `${measure.lengthCm.toFixed(2)} cm`);
    check('talla 48', sizeForLength(measure.lengthCm).size === 48, `talla ${sizeForLength(measure.lengthCm).size}`);
  }
}

// ── Escenario 5: pie que sobresale del folio (A4, 30,2 cm) → marca borde y no revienta ──
{
  console.log('Escenario 5: pie 30,2 cm en A4 (sobresale)');
  const corners = projectPaper({ height: 850, tilt: 10, yaw: 2 });
  const img = renderScene({ corners, footMm: 302, seed: 17 });
  const { measure } = runPipeline(img);
  check('detecta que toca el borde', measure.ok && measure.touchingEdge === true, `ok=${measure.ok}, touching=${measure.touchingEdge}, largo=${measure.ok ? measure.lengthCm.toFixed(1) : '-'}`);
  check('confianza no alta', !measure.ok || measure.confidence !== 'alta');
}

// ── Escenario 6: sin folio (fondo uniforme) → no inventa detección ──
{
  console.log('Escenario 6: escena sin folio');
  const W = 640, H = 480;
  const data = new Uint8ClampedArray(W * H * 4);
  const rand = rng(3);
  for (let i = 0; i < W * H; i++) {
    const v = 95 + rand() * 14;
    data[i * 4] = v; data[i * 4 + 1] = v * 0.9; data[i * 4 + 2] = v * 0.8; data[i * 4 + 3] = 255;
  }
  check('no detecta folio inexistente', !detectQuadFromPixels(data, W, H).found);
}

// ── Escenario 7: sin folio — DNI 3.0 (azul muy claro) junto al pie, detección y medida automáticas ──
{
  console.log('Escenario 7: DNI 3.0 (azul muy claro) junto al pie, 26,8 cm (automático)');
  const card = CARD_REF;
  const gapMm = 14;
  const footLen = 268;
  const footCx = card.widthMm + gapMm + 50; // centro del pie a la derecha de la tarjeta
  const footCy = card.heightMm / 2;
  const off = [footCx - card.widthMm / 2, 0];
  const corners = projectPaper({ paper: card, height: 680, tilt: 8, yaw: 3, f: 1000, lookAt: [95, 43] });
  const img = renderScene({ corners, paper: card, footMm: footLen, footAngleDeg: 7, seed: 31, footOffset: off, refStyle: 'dni' });
  const det = detectCardInImage(img);
  check('detecta el DNI (claro, sobre tarima)', det.found);
  const errs = det.found ? cornerError(det.corners, corners) : [99];
  check('esquinas del DNI a < 2 px', det.found && errs.every((e) => e < 2.0), `${errs.map((e) => e.toFixed(2)).join(', ')} px · ${det.ms.toFixed(1)} ms`);
  const cal = computeCalibration(det.found ? det.corners : corners, card, { mode: 'card' });
  check('calibración tarjeta', cal.mode === 'card' && cal.S === 4 && !cal.rotated, `S=${cal.S}, ${cal.outW}×${cal.outH}`);
  const rect = rectify(img, cal);
  // La ortofoto se ancla a la esquina superior izquierda de la tarjeta tal como se ve en la foto:
  // el eje Y de la vista crece desde el borde lejano (y = H) hacia el cercano (y = 0).
  const mmToPx = (x, y) => ({ x: (x - cal.vx0) * cal.S, y: ((card.heightMm - y) - cal.vy0) * cal.S });
  const ang = (7 * Math.PI) / 180;
  const heel = mmToPx(footCx - Math.sin(ang) * footLen / 2, footCy + Math.cos(ang) * footLen / 2);
  const toe = mmToPx(footCx + Math.sin(ang) * footLen / 2, footCy - Math.cos(ang) * footLen / 2);
  // Para el color se muestrea 6 mm hacia dentro (la punta exacta es un punto y se mezcla con el fondo).
  const inside = (sign) => mmToPx(footCx + sign * Math.sin(ang) * (footLen / 2 - 6), footCy - sign * Math.cos(ang) * (footLen / 2 - 6));
  const px = (p) => { const o = (Math.round(p.y) * cal.outW + Math.round(p.x)) * 4; return [rect.data[o], rect.data[o + 1], rect.data[o + 2]]; };
  const skin = [px(inside(-1)), px(inside(1))].every(([r, g, b]) => r > 170 && g > 120 && g < 200 && r - g > 30);
  check('talón y punta reales en la ortofoto (piel)', skin, `heel=${px(inside(-1))}, toe=${px(inside(1))}`);
  const cardC = mmToPx(card.widthMm / 2, card.heightMm / 2);
  check('DNI en su sitio (azul claro)', px(cardC)[2] > 200 && px(cardC)[0] < 230, `color=${px(cardC)}`);
  check('escala correcta: 26,8 cm entre talón y punta', Math.abs(distanceCm(heel, toe, cal.S) - 26.8) < 0.05, `${distanceCm(heel, toe, cal.S).toFixed(2)} cm`);
  check('measureFoot no segmenta en modo tarjeta', measureFoot(rect, cal).ok === false);

  // Medición automática del pie en el suelo junto a la tarjeta: cero toques.
  const auto = measureFloorFoot(rect, cal);
  check('pie junto al DNI detectado y medido solo', auto.ok, auto.ok ? `${auto.lengthCm.toFixed(2)} cm, aspecto ${auto.aspect.toFixed(2)}` : 'no detectado');
  if (auto.ok) {
    check('longitud automática 26,8 ± 0,45 cm', Math.abs(auto.lengthCm - 26.8) < 0.45, `${auto.lengthCm.toFixed(2)} cm`);
    check('talla 42', sizeForLength(auto.lengthCm).size === 42, `talla ${sizeForLength(auto.lengthCm).size}`);
    check('no toca el borde', !auto.touchingEdge);
  }
  const dm = defaultMarkers(cal);
  check('marcadores manuales a la derecha de la tarjeta, 24 cm', dm.heel.x > cal.x1 && Math.abs(distanceCm(dm.heel, dm.toe, cal.S) - 24) < 0.01 && dm.heel.y < cal.outH && dm.toe.y > 0, `${distanceCm(dm.heel, dm.toe, cal.S).toFixed(2)} cm, x=${dm.heel.x.toFixed(0)}`);
  const dq = defaultQuadFor(card, 1200, 900);
  check('cuadrilátero inicial con proporción de tarjeta', Math.abs((dq[2][1] - dq[1][1]) / (dq[1][0] - dq[0][0]) - card.heightMm / card.widthMm) < 0.01);

  // Un folio A4 tiene una proporción parecida a la de una tarjeta vista en perspectiva:
  // la búsqueda puede proponerlo, pero al medir el pie junto a él sale ~90 cm y se descarta.
  const a4img = renderScene({ corners: projectPaper({ height: 760, tilt: 12, yaw: 4 }), footMm: 265, footOffset: [105 + 12 + 50, 0] });
  const a4small = downscale(a4img, 720);
  const a4det = detectCardFromPixels(a4small.data, a4small.width, a4small.height);
  const sxkA = a4img.width / a4small.width, sykA = a4img.height / a4small.height;
  const a4cands = a4det.found ? a4det.candidates.map((c) => ({
    corners: c.quad.map(([x, y]) => [(x + 0.5) * sxkA - 0.5, (y + 0.5) * sykA - 0.5]),
    confidence: c.confidence, score: c.score, dev: c.dev,
  })) : [];
  const a4pick = a4cands.length ? chooseCardCandidate(a4img, a4cands) : { found: false };
  check('un folio A4 no se acepta como tarjeta (lo delata el pie)', a4pick.found === false, `candidatos=${a4cands.length}`);

  // Sin pie junto a la tarjeta: no inventa medición.
  const emptyImg = renderScene({ corners, paper: card, footMm: 0, refStyle: 'dni' });
  const rectE = rectify(emptyImg, cal);
  check('sin pie junto al DNI no inventa medida', measureFloorFoot(rectE, cal).ok === false);
}

// ── Escenario 8: folio con el pie al lado (sin pisar el papel), 27,0 cm ──
{
  console.log('Escenario 8: A4 con el pie al lado (ortofoto ampliada), 27,0 cm');
  const footLen = 270;
  const footCx = 210 + 12 + 50; // a la derecha del folio
  const footCy = 297 / 2;
  const corners = projectPaper({ height: 900, tilt: 10, yaw: 5, lookAt: [150, 148.5] });
  const img = renderScene({ corners, footMm: footLen, footAngleDeg: -5, seed: 41, footOffset: [footCx - 105, 0] });
  const cal = computeCalibration(corners, PAPER, { mode: 'beside', rotate: false });
  check('orto ampliada', cal.mode === 'beside' && cal.S === 3, `S=${cal.S}, ${cal.outW}×${cal.outH}`);
  const rect = rectify(img, cal);
  const mmToPx = (x, y) => ({ x: (x - cal.vx0) * cal.S, y: ((PAPER.heightMm - y) - cal.vy0) * cal.S });
  const ang = (-5 * Math.PI) / 180;
  const heel = mmToPx(footCx - Math.sin(ang) * footLen / 2, footCy + Math.cos(ang) * footLen / 2);
  const toe = mmToPx(footCx + Math.sin(ang) * footLen / 2, footCy - Math.cos(ang) * footLen / 2);
  const inside = (sign) => mmToPx(footCx + sign * Math.sin(ang) * (footLen / 2 - 6), footCy - sign * Math.cos(ang) * (footLen / 2 - 6));
  const px = (p) => { const o = (Math.round(p.y) * cal.outW + Math.round(p.x)) * 4; return [rect.data[o], rect.data[o + 1], rect.data[o + 2]]; };
  const ok = [px(inside(-1)), px(inside(1))].every(([r, g, b]) => r > 170 && g > 120 && g < 200 && r - g > 30);
  check('pie visible junto al folio', ok, `heel=${px(inside(-1))}, toe=${px(inside(1))}`);
  check('escala correcta: 27,0 cm', Math.abs(distanceCm(heel, toe, cal.S) - 27.0) < 0.05, `${distanceCm(heel, toe, cal.S).toFixed(2)} cm`);
  check('folio dentro de la vista', px(mmToPx(105, 148.5))[0] > 200, `center=${px(mmToPx(105, 148.5))}`);
  check('measureFoot no segmenta en modo al lado', measureFoot(rect, cal).ok === false);
  const auto = measureFloorFoot(rect, cal);
  check('pie al lado del folio detectado y medido solo', auto.ok && Math.abs(auto.lengthCm - 27.0) < 0.25, auto.ok ? `${auto.lengthCm.toFixed(2)} cm` : 'no detectado');
}

// ── Escenario 9: tarjeta bancaria azul oscuro sobre suelo claro + pie 24,8 cm ──
{
  console.log('Escenario 9: tarjeta azul oscuro sobre suelo claro, 24,8 cm');
  const card = CARD_REF;
  const footLen = 248;
  const footCx = card.widthMm + 14 + 50;
  const corners = projectPaper({ paper: card, height: 700, tilt: 9, yaw: -6, lookAt: [95, 43] });
  const img = renderScene({ corners, paper: card, footMm: footLen, footAngleDeg: 4, seed: 51, footOffset: [footCx - card.widthMm / 2, 0], floor: 'light', refStyle: 'blue' });
  const det = detectCardInImage(img);
  check('detecta la tarjeta azul oscuro', det.found);
  if (det.found) {
    const errs = cornerError(det.corners, corners);
    check('esquinas refinadas', det.refined && errs.every((e) => e < 2.2), `${errs.map((e) => e.toFixed(2)).join(', ')} px · ${det.ms.toFixed(1)} ms`);
  }
  const cal = computeCalibration(det.found ? det.corners : corners, card, { mode: 'card' });
  const rect = rectify(img, cal);
  const auto = measureFloorFoot(rect, cal);
  check('pie automático junto a la tarjeta oscura', auto.ok && Math.abs(auto.lengthCm - 24.8) < 0.25, auto.ok ? `${auto.lengthCm.toFixed(2)} cm` : 'no detectado');
}

// ── Escenario 10: tarjeta naranja tumbada (yaw 92°) sobre suelo gris, pie 27,2 cm ──
{
  console.log('Escenario 10: tarjeta naranja tumbada (yaw 92°) sobre suelo gris, 27,2 cm');
  const card = CARD_REF;
  const footLen = 272;
  // La tarjeta está girada 92° en la escena: en la foto su lado largo queda horizontal.
  // Con yaw 92° el conjunto tarjeta+pie (en coordenadas de la tarjeta) aterriza en world ≈ x∈[-180,93], w∈[-3,168].
  const corners = projectPaper({ paper: card, height: 760, tilt: 10, yaw: 92, lookAt: [-45, 85] });
  // El pie va pegado al lado largo de la tarjeta (a su derecha en coordenadas de la tarjeta).
  const off = [card.widthMm / 2 + 14 + 50, 0];
  const img = renderScene({ corners, paper: card, footMm: footLen, footAngleDeg: 0, seed: 61, footOffset: off, floor: 'gray', refStyle: 'red' });
  const det = detectCardInImage(img);
  check('detecta la tarjeta tumbada', det.found);
  if (det.found) {
    const errs = cornerError(det.corners, corners);
    check('esquinas a < 2,2 px', errs.every((e) => e < 2.2), `${errs.map((e) => e.toFixed(2)).join(', ')} px · ${det.ms.toFixed(1)} ms`);
  }
  const cal = computeCalibration(det.found ? det.corners : corners, card, { mode: 'card' });
  check('orientación deducida (tumbada)', cal.rotated === true, `rotated=${cal.rotated}`);
  const rect = rectify(img, cal);
  const auto = measureFloorFoot(rect, cal);
  check('pie automático con la tarjeta tumbada', auto.ok && Math.abs(auto.lengthCm - 27.2) < 0.35, auto.ok ? `${auto.lengthCm.toFixed(2)} cm` : 'no detectado');

  // Vista previa en directo (cámara a ~600 px de lado mayor): debe encontrarla y ser rápida.
  const live = downscale(img, 560);
  const t0 = performance.now();
  const ldet = detectCardFromPixels(live.data, live.width, live.height, card.heightMm / card.widthMm);
  const ms = performance.now() - t0;
  check('detección en vista previa (560 px)', ldet.found, `${ms.toFixed(1)} ms`);
  if (ldet.found) {
    const sx = img.width / live.width, sy = img.height / live.height;
    const lc = ldet.corners.map(([x, y]) => [(x + 0.5) * sx - 0.5, (y + 0.5) * sy - 0.5]);
    const errs = cornerError(lc, corners);
    check('esquinas en vista previa a < 6 px del original', errs.every((e) => e < 6), `${errs.map((e) => e.toFixed(1)).join(', ')} px`);
  }
}

// ── Escenario 11: pie cortado por el encuadre junto a la tarjeta → no inventa medida ──
{
  console.log('Escenario 11: pie cortado junto a la tarjeta');
  const card = CARD_REF;
  const corners = projectPaper({ paper: card, height: 680, tilt: 8, yaw: 3, f: 1000, lookAt: [95, 43] });
  // Pie desplazado a la derecha: la vista de la tarjeta (hasta ~224 mm) lo corta.
  const img = renderScene({ corners, paper: card, footMm: 266, footAngleDeg: 0, seed: 71, footOffset: [200, 0], refStyle: 'dni' });
  const cal = computeCalibration(corners, card, { mode: 'card' });
  const rect = rectify(img, cal);
  const auto = measureFloorFoot(rect, cal);
  check('pie cortado: no da medida automática', auto.ok === false, `ok=${auto.ok}`);
}
// ── Marcadores manuales por defecto: 24 cm entre talón y punta ──
{
  console.log('Marcadores manuales');
  const cal = computeCalibration([[300, 118], [880, 130], [956, 792], [236, 804]], PAPER);
  const m = defaultMarkers(cal);
  check('separación 24 cm', Math.abs(distanceCm(m.heel, m.toe, cal.S) - 24) < 0.01, `${distanceCm(m.heel, m.toe, cal.S).toFixed(2)} cm`);
  check('dentro del lienzo', [m.heel, m.toe].every((p) => p.x >= 0 && p.x <= cal.outW && p.y >= 0 && p.y <= cal.outH));
}

// ── Orientación de la referencia con perspectiva fuerte ──
{
  console.log('Orientación con perspectiva fuerte');
  // DNI con el lado largo apuntando a la cámara a 55°: en la foto el lado largo se ve más
  // corto que el corto, pero la orientación real debe deducirse por homografía (no por
  // comparar lados en la imagen, que daría escala ×1,585 y un pie de ~42 cm).
  for (const yaw of [0, 90]) {
    const img = renderRealisticScene({ cardStyle: 'dni', floor: 'wood', tilt: 55, yaw, height: 1000 });
    const info = cardOrientationInfo(img.corners, img.width, img.height, 85.6 / 54);
    const cal = computeCalibration(img.corners, CARD_REF, { mode: 'card', imgW: img.width, imgH: img.height });
    const m = measureFloorFoot(rectify(img, cal), cal);
    check(`tilt 55° yaw ${yaw}: orientación correcta`, info.rotated === (yaw === 90) && info.confident, `rotated=${info.rotated} ratio=${info.ratio.toFixed(2)}`);
    check(`tilt 55° yaw ${yaw}: pie ~26,6 cm`, m.ok && Math.abs(m.lengthCm - 26.6) < 0.6, m.ok ? `${m.lengthCm.toFixed(2)} cm` : JSON.stringify(m));
  }
}

// ── Incertidumbre de la medida ──
{
  console.log('Incertidumbre de la medida');
  const measure = (opts, paper, mode) => {
    const img = renderRealisticScene({ imgW: 1600, imgH: 1200, ...opts });
    const cal = computeCalibration(img.corners, paper, { mode, imgW: img.width, imgH: img.height });
    const m = measureFloorFoot(rectify(img, cal), cal);
    const mk = m.ok ? m : defaultMarkers(cal);
    return { cal, m, u: lengthUncertaintyCm(cal, mk.heel, mk.toe) };
  };
  // Mismo pie y misma tarjeta: junto (12 mm) vs lejos (al otro lado del encuadre).
  const near = measure({ cardStyle: 'dni', floor: 'wood', tilt: 15, foot: { len: 265, angleDeg: 5, gap: 12 } }, CARD_REF, 'card');
  const far = measure({ cardStyle: 'dni', floor: 'wood', tilt: 18, height: 900, lookAt: [150, 45], footCenter: [54 + 150 + 45, 62], foot: { len: 266, angleDeg: 82, gap: 0 } }, CARD_REF, 'card');
  const a4 = measure({ cardStyle: 'paper', paper: PAPER, floor: 'wood', tilt: 15, foot: { len: 265, angleDeg: 5, gap: 12 } }, PAPER, 'beside');
  check('σ DNI junto ~0,1–0,8 cm', near.m.ok && near.u.sigmaCm > 0.1 && near.u.sigmaCm < 0.8, `${near.u.sigmaCm.toFixed(2)} cm`);
  check('σ DNI lejos > 1 cm', far.m.ok && far.u.sigmaCm > 1, `${far.u.sigmaCm.toFixed(2)} cm`);
  check('σ folio A4 < 0,3 cm', a4.m.ok && a4.u.sigmaCm < 0.3, `${a4.u.sigmaCm.toFixed(2)} cm`);
}

// ── Guía de tallas ──
{
  console.log('Guía de tallas');
  const ranges = guideRanges(SIZE_GUIDE);
  let contiguous = true;
  for (let i = 1; i < ranges.length; i++) {
    if (Math.abs(ranges[i].min - ranges[i - 1].max) > 1e-9) contiguous = false;
  }
  check('rangos contiguos', contiguous);
  check('26,5 → 42', sizeForLength(26.5).size === 42);
  check('27,1 → 43', sizeForLength(27.1).size === 43);
  check('22,0 → 35', sizeForLength(22.0).size === 35);
  check('31,8 → 50', sizeForLength(31.8).size === 50);
}

console.log(failures ? `\n${failures} comprobación(es) fallida(s)` : '\nTodo correcto');
process.exit(failures ? 1 : 0);
