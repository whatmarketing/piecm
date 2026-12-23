// Estrés del detector de tarjeta/DNI con escenas tipo foto de móvil.
// Ejecutar: bun tests/stress.mjs [índice]
import { CARD_REF, detectCardFromPixels, refineQuadGradient, refineCardQuad, computeCalibration, rectify, measureFloorFoot, chooseCardCandidate, cardOrientationInfo } from '../js/vision.js';
import { dist } from '../js/geometry.js';
import { renderRealisticScene, downscale, A4 } from './synth-real.mjs';

const want = CARD_REF.heightMm / CARD_REF.widthMm;

export const SCENES = [
  { name: 'DNI anverso, tarima, inclinación 15°', opts: { cardStyle: 'dni', floor: 'wood', tilt: 15 } },
  { name: 'DNI anverso, baldosa clara con juntas, 24°', opts: { cardStyle: 'dni', floor: 'tile', tilt: 24, yaw: 8, height: 780 } },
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
  { name: 'DNI descentrado + pie al otro lado del encuadre — dinámico', opts: { cardStyle: 'dni', floor: 'wood', tilt: 18, height: 900, lookAt: [150, 45], footCenter: [54 + 150 + 45, 62], foot: { len: 266, angleDeg: 82, gap: 0 } } },
  { name: 'DNI con pie en calcetín blanco sobre tarima — dinámico', opts: { cardStyle: 'dni', floor: 'wood', tilt: 16, footStyle: 'sockW' } },
  { name: 'DNI con pie en calcetín negro sobre baldosa — dinámico', opts: { cardStyle: 'dni', floor: 'tile', tilt: 18, height: 780, footStyle: 'sockK' } },
  { name: 'Tarjeta girada 35° (roll cámara), pie hacia arriba — dinámico', opts: { cardStyle: 'blue', floor: 'gray', tilt: 14, roll: 35, height: 820, footCenter: [27, -80], foot: { len: 266, angleDeg: 90, gap: 26 } } },
  { name: 'DNI con piel oscura sobre baldosa clara — dinámico', opts: { cardStyle: 'dni', floor: 'tile', tilt: 16, height: 780, footStyle: 'dark' } },
  { name: 'DNI con sombra proyectada fuerte del pie (dim 0.6) — dinámico', opts: { cardStyle: 'dni', floor: 'tile', tilt: 16, height: 780, footShadow: { dx: 42, dy: 14, dim: 0.6, blur: 6 } } },
  { name: 'DNI con tobillo de 6 cm unido al talón — dinámico', opts: { cardStyle: 'dni', floor: 'wood', tilt: 15, leg: { extra: 60, width0: 72, width1: 82 } } },
  { name: 'DNI con pierna larga (15 cm) unida al talón — dinámico', opts: { cardStyle: 'dni', floor: 'wood', tilt: 15, leg: { extra: 150, width0: 72, width1: 100 } } },
  { name: 'DNI con pierna y sombra proyectada — dinámico', opts: { cardStyle: 'dni', floor: 'tile', tilt: 16, height: 780, leg: { extra: 120, width0: 72, width1: 96 }, footShadow: { dx: 40, dy: 12, dim: 0.62, blur: 5 } } },
  { name: 'DNI pegado al pie (separación 2 mm) — dinámico', opts: { cardStyle: 'dni', floor: 'gray', tilt: 14, foot: { len: 266, angleDeg: 0, gap: 2 } } },
  { name: 'DNI con calcetín gris sobre suelo gris (mismo color) — dinámico', opts: { cardStyle: 'dni', floor: 'gray', tilt: 14, footStyle: 'sockG' } },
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
      const rr = refineCardQuad(img, corners, cand.sideDirs || null);
      if (rr.refined) { corners = rr.corners; refined = true; }
    }
    cands.push({ corners, refined, score: cand.score + (refined ? 0.05 : 0), confidence: refined && cand.confidence === 'alta' ? 'alta' : 'media', geometry: cand });
  }
  cands.sort((a, b) => b.score - a.score);
  return { found: true, corners: cands[0].corners, refined: cands[0].refined, det, ms, candidates: cands };
}

function cornerErrors(detected, truth) {
  // El renderizador sintético da las esquinas en coordenadas continuas (píxel i → i+0,5);
  // el detector trabaja en índices de píxel (centro = índice). Se suma 0,5 a las
  // detectadas para comparar en el mismo sistema.
  return truth.map((c) => Math.min(...detected.map((d) => dist(c, [d[0] + 0.5, d[1] + 0.5]))));
}

export function runScene(scene, opts = {}) {
  const img = renderRealisticScene(scene.opts);
  const det = detectCardInImage(img, opts);
  // Mismo camino que la app: elegir el candidato coherente con el pie junto a la tarjeta.
  const pick = det.found ? chooseCardCandidate(img, det.candidates) : null;
  const chosen = pick && pick.found ? pick.candidate : det.found ? det.candidates[0] : null;
  const corners = chosen ? chosen.corners : null;
  const errs = corners ? cornerErrors(corners, img.corners) : null;
  let foot = null, orientOk = null;
  if (corners) {
    const ref = scene.opts.paper || CARD_REF;
    const cal = computeCalibration(corners, ref, { mode: 'card', imgW: img.width, imgH: img.height });
    const rect = rectify(img, cal);
    foot = measureFloorFoot(rect, cal);
    const aspect = Math.max(ref.widthMm, ref.heightMm) / Math.min(ref.widthMm, ref.heightMm);
    const truthOrient = cardOrientationInfo(img.corners, img.width, img.height, aspect).rotated;
    orientOk = cal.rotated === truthOrient;
  }
  return { img, det, chosen, picked: pick, errs, foot, orientOk };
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
    const hasFoot = sc.opts.foot !== null;
    if (isTrap) {
      status = r.picked && r.picked.found ? 'FALSO POSITIVO' : 'ok (rechazada)';
      detail = `candidatos ${r.det.candidates.length}`;
    } else if (r.det.found) {
      const maxErr = Math.max(...r.errs);
      const footOk = !hasFoot || (r.foot && r.foot.ok && Math.abs(r.foot.lengthCm - (sc.opts.foot?.len ?? 266) / 10) < 1.2);
      const selOk = !hasFoot || (r.picked && r.picked.found && r.picked.verified);
      const orientOk = r.orientOk !== false;
      status = maxErr < 2.5 && footOk && selOk && orientOk ? 'ok' : (maxErr < 3.2 ? 'ok?' : 'FALLO');
      detail = `error máx ${maxErr.toFixed(2)} px [${r.errs.map((e) => e.toFixed(1)).join(', ')}] · ref=${r.det.refined} · ${r.det.ms.toFixed(0)} ms${orientOk ? '' : ' · ORIENTACIÓN MAL'}`;
      if (r.foot && r.foot.ok) detail += ` · pie ${r.foot.lengthCm.toFixed(1)} cm`;
      else if (r.foot) detail += ' · pie no auto';
      const truthFoot = sc.opts.foot?.len ?? 266;
      if (hasFoot && r.foot && r.foot.ok) detail += ` (real ${(truthFoot / 10).toFixed(1)})`;
    }
    total++;
    if (status.startsWith('ok')) ok++;
    console.log(`${String(i + 1).padStart(2)}. [${status}] ${sc.name}\n      ${detail}  (escena ${totalMs.toFixed(0)} ms)`);
  }
  console.log(`\n${ok}/${total} escenas correctas`);
}
