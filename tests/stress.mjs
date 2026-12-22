// Estrés del detector de tarjeta/DNI con escenas tipo foto de móvil.
// Ejecutar: bun tests/stress.mjs [índice]
import { CARD_REF, detectCardFromPixels, refineQuadGradient, computeCalibration, rectify, measureFloorFoot, chooseCardCandidate } from '../js/vision.js';
import { dist } from '../js/geometry.js';
import { renderRealisticScene, downscale, A4 } from './synth-real.mjs';

const want = CARD_REF.heightMm / CARD_REF.widthMm;

export const SCENES = [
  { name: 'DNI anverso, tarima, inclinación 15°', opts: { cardStyle: 'dni', floor: 'wood', tilt: 15 } },
  { name: 'DNI anverso, baldosa clara con juntas, 24°', opts: { cardStyle: 'dni', floor: 'tile', tilt: 24, yaw: 8 } },
  { name: 'DNI anverso, suelo beige, inclinación 31° (perspectiva fuerte)', opts: { cardStyle: 'dni', floor: 'beige', tilt: 31, yaw: -10 } },
  { name: 'DNI anverso, moqueta, brillo especular sobre una esquina', opts: { cardStyle: 'dni', floor: 'carpet', tilt: 12, glare: { u: 0.85, v: 0.12, ru: 0.32, rv: 0.14, k: 0.55 } } },
  { name: 'DNI reverso (claro, código de barras), suelo beige', opts: { cardStyle: 'dniBack', floor: 'beige', tilt: 18, yaw: 5 } },
  { name: 'Tarjeta azul, gris, retrato 900×1200, 20°', opts: { cardStyle: 'blue', floor: 'gray', tilt: 20, imgW: 900, imgH: 1200, yaw: -6 } },
  { name: 'Tarjeta azul, suelo oscuro, 10°', opts: { cardStyle: 'blue', floor: 'dark', tilt: 10 } },
  { name: 'DNI tumbado (yaw 90°), tarima, 18°', opts: { cardStyle: 'dni', floor: 'wood', tilt: 18, yaw: 90 } },
  { name: 'Solo DNI sin pie, tarima, 15°', opts: { cardStyle: 'dni', floor: 'wood', tilt: 15, foot: null } },
  { name: 'DNI, moqueta ruidosa (ruido 16), 14°', opts: { cardStyle: 'dni', floor: 'carpet', tilt: 14, noise: 16 } },
  { name: 'DNI con banda de sombra (mano), tarima 13°', opts: { cardStyle: 'dni', floor: 'wood', tilt: 13, shadowBand: { x0: 0.0, x1: 0.62, y0: 0.38, y1: 0.66, dim: 0.74 } } },
  { name: 'Tarjeta blanca sobre baldosa blanca, 16°', opts: { cardStyle: 'white', floor: 'white', tilt: 16, yaw: 4 } },
  { name: 'Folio A4 (trampa: no debe aceptarse como DNI)', opts: { paper: A4, cardStyle: 'paper', floor: 'wood', tilt: 15, foot: { len: 265, angleDeg: 5, gap: 12 }, cardStyleOverride: 'paper' } },
];

export function detectCardInImage(img, opts = {}) {
  const maxSide = opts.maxSide || 1100;
  const small = downscale(img, maxSide);
  const t0 = performance.now();
  const det = detectCardFromPixels(small.data, small.width, small.height, want, opts);
  const ms = performance.now() - t0;
  if (!det.found) return { found: false, ms, det, candidates: [] };
  const sxk = img.width / small.width, syk = img.height / small.height;
  const toSrc = (p) => [(p[0] + 0.5) * sxk - 0.5, (p[1] + 0.5) * syk - 0.5];
  const scale = Math.max(sxk, syk);
  // Mismo camino que detectCardQuad (app): refinar cada candidato con su dirección de color.
  const cands = [];
  for (const cand of det.candidates.slice(0, 4)) {
    let corners = cand.quad.map(toSrc);
    let refined = false;
    if (opts.refine !== false) {
      const band = Math.max(5, Math.min(11, Math.round(3.0 * scale + 2)));
      const rOpts = cand.sideDirs ? { dirs: cand.sideDirs } : {};
      let r = refineQuadGradient(img, corners, band, rOpts);
      if (r) {
        const r2 = refineQuadGradient(img, r, 2.5, rOpts);
        if (r2) r = r2;
        const r3 = refineQuadGradient(img, r, 1.5, rOpts);
        if (r3) r = r3;
        corners = r;
        refined = true;
      }
    }
    cands.push({ corners, refined, score: cand.score + (refined ? 0.05 : 0), confidence: refined && cand.confidence === 'alta' ? 'alta' : 'media', geometry: cand });
  }
  cands.sort((a, b) => b.score - a.score);
  return { found: true, corners: cands[0].corners, refined: cands[0].refined, det, ms, candidates: cands };
}

function cornerErrors(detected, truth) {
  return truth.map((c) => Math.min(...detected.map((d) => dist(c, d))));
}

export function runScene(scene, opts = {}) {
  const img = renderRealisticScene(scene.opts);
  const det = detectCardInImage(img, opts);
  // Mismo camino que la app: elegir el candidato coherente con el pie junto a la tarjeta.
  const pick = det.found ? chooseCardCandidate(img, det.candidates) : null;
  const chosen = pick && pick.found ? pick.candidate : det.found ? det.candidates[0] : null;
  const corners = chosen ? chosen.corners : null;
  const errs = corners ? cornerErrors(corners, img.corners) : null;
  let foot = null;
  if (corners) {
    const cal = computeCalibration(corners, scene.opts.paper || CARD_REF, { mode: 'card' });
    const rect = rectify(img, cal);
    foot = measureFloorFoot(rect, cal);
  }
  return { img, det, chosen, picked: pick, errs, foot };
}

// Ejecución directa
if (import.meta.main) {
  const only = process.argv[2] ? Number(process.argv[2]) : null;
  let ok = 0, total = 0;
  for (let i = 0; i < SCENES.length; i++) {
    if (only !== null && i !== only) continue;
    const sc = SCENES[i];
    const t0 = performance.now();
    const r = runScene(sc);
    const totalMs = performance.now() - t0;
    let status = 'FALLO';
    let detail = 'no detectada';
    const isTrap = sc.opts.paper && sc.opts.paper.widthMm > 100;
    if (isTrap) {
      status = r.det.found ? 'FALSO POSITIVO' : 'ok (rechazada)';
    } else if (r.det.found) {
      const maxErr = Math.max(...r.errs);
      status = maxErr < 2.5 ? 'ok' : 'ok?';
      detail = `error máx ${maxErr.toFixed(2)} px [${r.errs.map((e) => e.toFixed(1)).join(', ')}] · ref=${r.det.refined} · ${r.det.ms.toFixed(0)} ms`;
      if (r.foot && r.foot.ok) detail += ` · pie ${r.foot.lengthCm.toFixed(1)} cm`;
      else if (r.foot) detail += ' · pie no auto';
    }
    total++;
    if (status.startsWith('ok')) ok++;
    console.log(`${String(i + 1).padStart(2)}. [${status}] ${sc.name}\n      ${detail}  (escena ${totalMs.toFixed(0)} ms)`);
  }
  console.log(`\n${ok}/${total} escenas correctas`);
}
