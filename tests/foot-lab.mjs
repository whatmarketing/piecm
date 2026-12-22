// Laboratorio: escenas sintéticas en el PLANO DEL SUELO (ortofoto) para depurar el
// segmentador del pie con sombras, patas, calcetines, juntas, etc. Sin cámara.
import { measureFloorFoot } from '../js/vision.js';

export const CARD_W = 54, CARD_H = 85.6;

// Estilos de suelo
function makeFloor(kind, x, y) {
  switch (kind) {
    case 'wood': {
      const plank = Math.floor((x + 13) / 110) % 2;
      const base = [150 + 16 * Math.sin(y / 40 + plank), 110 + 12 * Math.sin(y / 37 + plank), 78 + 8 * Math.sin(y / 33)];
      const seam = ((x + 13) % 110) < 1.6 ? 0.72 : 1;
      return base.map((v) => v * seam);
    }
    case 'tile': {
      const fx = ((x % 300) + 300) % 300, fy = ((y % 300) + 300) % 300;
      const c = fx < 2.4 || fy < 2.4 ? [162, 160, 154] : [206, 205, 200];
      const g = 4 * Math.sin(x / 23 + y / 17);
      return [c[0] + g, c[1] + g, c[2] + g];
    }
    case 'beige': return [184 + 8 * Math.sin(y / 50), 165 + 7 * Math.sin(y / 50), 140 + 5 * Math.sin(y / 50)];
    case 'gray': return [152, 153, 154];
    case 'light': return [196, 192, 184];
    case 'dark': return [74, 72, 70];
    case 'white': return [236, 235, 232];
    case 'carpet': return [122 + 10 * Math.sin(x / 3.1 + y / 4.3), 120 + 10 * Math.sin(x / 3.3), 117];
    case 'skintone': return [218, 172, 142]; // suelo parecido a la piel
    case 'blue': return [60, 92, 140];
    default: return [128, 108, 86];
  }
}

const STYLES = {
  skin: [221, 170, 138], light: [236, 192, 160], dark: [150, 102, 72],
  sockW: [240, 240, 236], sockK: [40, 40, 44], sockG: [152, 154, 157],
};

function footInside(s, t, len) {
  if (s < 0 || s > len) return false;
  const rCap = 34;
  let cap = 1;
  if (s < rCap) cap = Math.sqrt(Math.max(0, 1 - ((rCap - s) / rCap) ** 2));
  else if (s > len - 26) cap = Math.sqrt(Math.max(0, 1 - ((s - (len - 26)) / 26) ** 2));
  const width = 60 + 38 * Math.exp(-(((s / len - 0.74) / 0.105) ** 2));
  return Math.abs(t) <= (width / 2) * cap;
}

/**
 * Genera una ortofoto sintética con la referencia (tarjeta) y un pie.
 * view: { w, h } en mm. opts: floor, card { x, y, w, h }, foot { cx, cy, len, angleDeg, style },
 * shadow: { dx, dy, dim, blur } (sombra proyectada del pie), leg: { extra, width0, width1 } (pata),
 * lighting: [gx, gy], noise, seed.
 */
export function renderOrtho(scene) {
  const { viewW = 600, viewH = 520, S = 2,     floor = 'wood', card = { x: 40, y: 220 }, cardRot = false,
    foot = { cx: 300, cy: 260, len: 266, angleDeg: 5 }, shadow = null, leg = null,
    lighting = [0.1, -0.1], noise = 6, seed = 1, cut = null, extra = null,
    ao = 0, sockShade = 0, extraFeet = [] } = scene;
  const W = Math.round(viewW * S), H = Math.round(viewH * S);
  const data = new Uint8ClampedArray(W * H * 4);
  const truth = new Uint8Array(W * H);
  const cardW = cardRot ? CARD_H : CARD_W, cardH = cardRot ? CARD_W : CARD_H;
  const cw = foot ? (STYLES[foot.style] || STYLES.skin) : [0, 0, 0];
  const ang = foot ? (foot.angleDeg * Math.PI) / 180 : 0;
  const ca = Math.cos(ang), sa = Math.sin(ang);
  let a = seed >>> 0;
  const rnd = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const inFoot = (x, y) => {
    if (!foot) return false;
    const dx = x - foot.cx, dy = y - foot.cy;
    const s = dx * sa - dy * ca + foot.len / 2;
    const t = dx * ca + dy * sa;
    return footInside(s, t, foot.len);
  };
  const inLeg = (x, y) => {
    if (!foot || !leg) return false;
    // pata que sale del talón (s<0) a lo largo del eje -s
    const dx = x - foot.cx, dy = y - foot.cy;
    const s = dx * sa - dy * ca + foot.len / 2;
    const t = dx * ca + dy * sa;
    if (s > 8 || s < -leg.extra) return false;
    const u = Math.min(1, Math.max(0, -s / leg.extra));
    const w = leg.width0 + (leg.width1 - leg.width0) * u;
    return Math.abs(t) <= w / 2;
  };
  const inShadow = (x, y) => {
    if (!shadow) return false;
    const xs = x - shadow.dx, ys = y - shadow.dy;
    return inFoot(xs, ys) || inLeg(xs, ys);
  };
  const shBlur = shadow && shadow.blur ? shadow.blur : 0;
  // Oclusión ambiental suave: máscara del pie/pierna difuminada (radio ao mm).
  let aoField = null;
  if (ao > 0) {
    const fm = new Float32Array(W * H);
    for (let py = 0; py < H; py++) for (let px = 0; px < W; px++) {
      const x = (px + 0.5) / S, y = (py + 0.5) / S;
      if (inFoot(x, y) || (leg && inLeg(x, y))) fm[py * W + px] = 1;
    }
    const rad = Math.max(1, Math.round(ao * S));
    const tmp = new Float32Array(W * H);
    for (let y = 0; y < H; y++) {
      let acc = 0;
      for (let x = -rad; x <= rad; x++) acc += fm[y * W + Math.min(W - 1, Math.max(0, x))];
      for (let x = 0; x < W; x++) {
        tmp[y * W + x] = acc / (2 * rad + 1);
        acc += fm[y * W + Math.min(W - 1, x + rad + 1)] - fm[y * W + Math.max(0, x - rad)];
      }
    }
    aoField = new Float32Array(W * H);
    for (let x = 0; x < W; x++) {
      let acc = 0;
      for (let y = -rad; y <= rad; y++) acc += tmp[Math.min(H - 1, Math.max(0, y)) * W + x];
      for (let y = 0; y < H; y++) {
        aoField[y * W + x] = acc / (2 * rad + 1);
        acc += tmp[Math.min(H - 1, y + rad + 1) * W + x] - tmp[Math.max(0, y - rad) * W + x];
      }
    }
  }
  for (let py = 0; py < H; py++) {
    for (let px = 0; px < W; px++) {
      const x = (px + 0.5) / S, y = (py + 0.5) / S;
      let [r, g, b] = makeFloor(floor, x, y);
      // luz desigual + viñeteo
      const lx = (x / viewW - 0.5) * 2, ly = (y / viewH - 0.5) * 2;
      let light = 1 + lighting[0] * lx + lighting[1] * ly;
      light *= 1 - 0.18 * Math.hypot(lx, ly);
      // sombra proyectada (borde blando si blur)
      if (shadow) {
        let k = 1;
        if (!shBlur) { if (inShadow(x, y)) k = shadow.dim; }
        else {
          let acc = 0, cnt = 0;
          for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) {
            acc += inShadow(x + ox * shBlur, y + oy * shBlur) ? 1 : 0; cnt++;
          }
          // aproximación de penumbra: 0..1 → mezcla dim..1
          const hard = inShadow(x, y) ? 1 : 0;
          const soft = (acc / cnt) * 0.6 + hard * 0.4;
          k = 1 - (1 - shadow.dim) * soft;
        }
        const tint = shadow.tint || [1, 1, 1];
        r *= 1 - (1 - k) * tint[0];
        g *= 1 - (1 - k) * tint[1];
        b *= 1 - (1 - k) * tint[2];
      }
      // tarjeta
      const inCard = x >= card.x && x <= card.x + cardW && y >= card.y && y <= card.y + cardH;
      if (inCard) { r = 224; g = 230; b = 238; }
      // pata
      if (leg && inLeg(x, y)) {
        const ls = leg.colorScale ?? 1;
        r = cw[0] * ls; g = cw[1] * ls; b = cw[2] * ls;
      }
      // pie (con sombreado lateral opcional estilo calcetín y oclusión ambiental)
      if (inFoot(x, y)) {
        const sh = 0.94 + 0.06 * Math.cos((x - foot.cx) / 30);
        r = cw[0] * sh; g = cw[1] * sh; b = cw[2] * sh;
        if (sockShade) {
          // oscurecer los bordes laterales del pie (sensación de volumen)
          const dx = x - foot.cx, dy = y - foot.cy;
          const t = dx * ca + dy * sa;
          const edge = Math.min(1, Math.abs(t) / 48);
          const k = 1 - sockShade * edge * edge;
          r *= k; g *= k; b *= k;
        }
      }
      // oclusión ambiental suave en el suelo alrededor del pie/pierna (sombra de contacto)
      if (aoField && !inFoot(x, y) && !(leg && inLeg(x, y))) {
        const k = 1 - 0.34 * aoField[py * W + px];
        r *= k; g *= k; b *= k;
      }
      if (extra && extra.fn(x, y)) { const c = extra.fn(x, y); r = c[0]; g = c[1]; b = c[2]; }
      r *= light; g *= light; b *= light;
      const n = (rnd() - 0.5) * 2 * noise;
      const o = (py * W + px) * 4;
      data[o] = r + n; data[o + 1] = g + n; data[o + 2] = b + n; data[o + 3] = 255;
      if (inFoot(x, y)) truth[py * W + px] = 1;
    }
  }
  // desenfoque [1 2 1] × 2 para simular cámara
  const blur1 = (src, w, h) => {
    const tmp = new Uint8ClampedArray(src.length);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4, aI = (y * w + Math.max(0, x - 1)) * 4, cI = (y * w + Math.min(w - 1, x + 1)) * 4;
      for (let c = 0; c < 3; c++) tmp[i + c] = (src[aI + c] + 2 * src[i + c] + src[cI + c]) >> 2;
      tmp[i + 3] = 255;
    }
    const out = new Uint8ClampedArray(src.length);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4, aI = (Math.max(0, y - 1) * w + x) * 4, cI = (Math.min(h - 1, y + 1) * w + x) * 4;
      for (let c = 0; c < 3; c++) out[i + c] = (tmp[aI + c] + 2 * tmp[i + c] + tmp[cI + c]) >> 2;
      out[i + 3] = 255;
    }
    return out;
  };
  let out = data;
  for (let k = 0; k < 2; k++) out = blur1(out, W, H);

  const cal = {
    mode: 'card', S, outW: W, outH: H, vx0: 0, vy0: 0, vw: viewW, vh: viewH,
    x0: card.x * S, y0: card.y * S, x1: (card.x + cardW) * S, y1: (card.y + cardH) * S,
    refW: cardW, refH: cardH, dynamic: true,
  };
  return { rect: { data: out, width: W, height: H, valid: new Uint8Array(W * H).fill(1) }, cal, truth, W, H };
}

export function runLab(name, scene) {
  const { rect, cal, truth, W, H } = renderOrtho(scene);
  const t0 = performance.now();
  const m = measureFloorFoot(rect, cal);
  const ms = performance.now() - t0;
  let truthPx = 0; for (let i = 0; i < truth.length; i++) truthPx += truth[i];
  const truthLen = scene.foot ? scene.foot.len : 0;
  if (m && m.ok) {
    console.log(`${m.ok && Math.abs(m.lengthCm * 10 - truthLen) < 12 ? 'ok  ' : 'WRONG'} ${name}: ${m.lengthCm.toFixed(2)} cm (real ${(truthLen / 10).toFixed(1)}) · ${m.confidence} · área ${m.areaCm2.toFixed(0)} · asp ${m.aspect.toFixed(2)} · ${ms.toFixed(0)}ms`);
  } else {
    console.log(`NOAUTO ${name}: ${JSON.stringify(m)} · ${ms.toFixed(0)}ms`);
  }
  return m;
}

if (import.meta.main) {
  const base = { floor: 'wood', card: { x: 40, y: 220 }, foot: { cx: 320, cy: 262, len: 266, angleDeg: 5 } };
  runLab('base skin/wood', base);
  runLab('base skin/beige', { ...base, floor: 'beige' });
  runLab('base skin/tile', { ...base, floor: 'tile' });
  runLab('base skin/gray', { ...base, floor: 'gray' });
  runLab('base skin/carpet', { ...base, floor: 'carpet' });
  // sombras proyectadas
  for (const dim of [0.8, 0.65, 0.5]) {
    runLab(`sombra dx=50 dim=${dim}`, { ...base, shadow: { dx: 50, dy: 14, dim } });
    runLab(`sombra dx=50 dim=${dim} blur`, { ...base, shadow: { dx: 50, dy: 14, dim, blur: 8 } });
  }
  runLab('sombra dim=0.45 (sol)', { ...base, floor: 'tile', shadow: { dx: 28, dy: 20, dim: 0.45, blur: 4 } });
  runLab('sombra dim=0.6 + AO', { ...base, floor: 'tile', shadow: { dx: 40, dy: 10, dim: 0.6, blur: 6 }, ao: 10 });
  runLab('sombra dim=0.5 suelo oscuro', { ...base, floor: 'dark', foot: { ...base.foot, style: 'light' }, shadow: { dx: 45, dy: 12, dim: 0.55, blur: 5 } });
  // pie junto a la tarjeta
  runLab('pie pegado a la tarjeta (gap 5mm)', { ...base, foot: { cx: 40 + 54 + 5 + 133, cy: 262, len: 266, angleDeg: 0 } });
  runLab('pie pegado a la tarjeta (gap 0mm)', { ...base, foot: { cx: 40 + 54 + 133, cy: 262, len: 266, angleDeg: 0 } });
  // pata realista (mismo color de piel)
  runLab('pata 150mm piel', { ...base, leg: { extra: 150, width0: 72, width1: 100 } });
  runLab('pata 60mm piel (tobillo)', { ...base, leg: { extra: 60, width0: 72, width1: 82 } });
  runLab('pata 150mm + sombra', { ...base, leg: { extra: 150, width0: 72, width1: 100 }, shadow: { dx: 50, dy: 14, dim: 0.6, blur: 6 } });
  runLab('pata calcetín blanco sobre tarima', { ...base, foot: { ...base.foot, style: 'sockW' }, leg: { extra: 150, width0: 72, width1: 96 } });
  // otros estilos
  runLab('calcetín blanco sobre blanco', { ...base, floor: 'white', foot: { ...base.foot, style: 'sockW' } });
  runLab('calcetín blanco sombreado + AO sobre blanco', { ...base, floor: 'white', foot: { ...base.foot, style: 'sockW' }, sockShade: 0.12, ao: 8 });
  runLab('calcetín negro sobre blanco', { ...base, floor: 'white', foot: { ...base.foot, style: 'sockK' } });
  runLab('calcetín gris sombreado sobre gris', { ...base, floor: 'gray', foot: { ...base.foot, style: 'sockG' }, sockShade: 0.14, ao: 8 });
  runLab('piel sobre suelo color piel', { ...base, floor: 'skintone' });
  runLab('piel oscura sobre tarima', { ...base, floor: 'wood', foot: { ...base.foot, style: 'dark' } });
  runLab('pie hacia abajo (rotado 180°)', { ...base, foot: { ...base.foot, angleDeg: 185 } });
  runLab('pie en diagonal 45°', { ...base, foot: { ...base.foot, angleDeg: 48 } });
  runLab('pie infantil 20 cm', { ...base, foot: { ...base.foot, len: 200, cx: 330, cy: 250 } });
  runLab('pie muy grande 30 cm', { ...base, foot: { ...base.foot, len: 300, cx: 310, cy: 250 } });
  // pie cortado por el borde
  runLab('pie cortado por borde', { ...base, viewW: 480 });
  runLab('pie tocando borde derecho', { ...base, foot: { cx: 430, cy: 262, len: 266, angleDeg: 0 } });
}
