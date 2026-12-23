// PieCm — controlador de la interfaz: cámara, ajuste de esquinas, medición y guía de tallas.
import {
  PAPER_PRESETS, CARD_REF, detectPaperQuad, detectCardQuad, detectCardFromPixels, defaultQuadFor,
  computeCalibration, rectify, measureFoot, measureFloorFoot, defaultMarkers, distanceCm, lengthUncertaintyCm,
  chooseCardCandidate, cardOrientationInfo,
} from './vision.js';
import { orderQuad, isConvexQuad, polygonArea, dist, applyH } from './geometry.js';
import { SIZE_GUIDE, guideRanges, sizeForLength, formatCm, formatRange } from './sizes.js';

const $ = (id) => document.getElementById(id);
const MAX_SIDE = 2400;

const els = {
  body: document.body,
  modeGroup: $('modeGroup'), modeNote: $('modeNote'), paperBlock: $('paperBlock'),
  placementBlock: $('placementBlock'), placementGroup: $('placementGroup'), placementNote: $('placementNote'),
  cardHint: $('cardHint'), presetGroup: $('presetGroup'), presetNote: $('presetNote'),
  btnCamera: $('btnCamera'), btnUploadHome: $('btnUploadHome'), btnGuide: $('btnGuide'),
  btnShoe: $('btnShoe'), shoeDialog: $('shoeDialog'), shoeGrid: $('shoeGrid'), shoeResult: $('shoeResult'), btnCloseShoe: $('btnCloseShoe'),
  video: $('video'), cameraUi: $('cameraUi'), camHint: $('camHint'), btnCloseCam: $('btnCloseCam'),
  camOverlay: $('camOverlay'), camStatus: $('camStatus'), camStatusText: $('camStatusText'),
  btnTorch: $('btnTorch'), guideTag: $('guideTag'), camGuide: $('camGuide'), btnFlip: $('btnFlip'), btnShutter: $('btnShutter'),
  btnUploadCam: $('btnUploadCam'), cameraLoading: $('cameraLoading'), cameraError: $('cameraError'),
  camErrTitle: $('camErrTitle'), camErrText: $('camErrText'), btnCamRetry: $('btnCamRetry'),
  btnUploadErr: $('btnUploadErr'), btnCamBack: $('btnCamBack'),
  btnAdjustBack: $('btnAdjustBack'), adjustTitle: $('adjustTitle'), adjustSub: $('adjustSub'), adjustBanner: $('adjustBanner'),
  adjustStageWrap: $('adjustStageWrap'), adjustWrap: $('adjustWrap'), adjustCanvas: $('adjustCanvas'),
  quadPoly: $('quadPoly'), loupe: $('loupe'), loupeCanvas: $('loupeCanvas'), orientGroup: $('orientGroup'),
  measureStageWrap: $('measureStageWrap'), measureLoupe: $('measureLoupe'), measureLoupeCanvas: $('measureLoupeCanvas'),
  btnRedetect: $('btnRedetect'), btnProcess: $('btnProcess'),
  btnMeasureBack: $('btnMeasureBack'), measureTitle: $('measureTitle'), resCm: $('resCm'),
  resSize: $('resSize'), resRange: $('resRange'), resConfidence: $('resConfidence'),
  resConfidenceText: $('resConfidenceText'), resPreset: $('resPreset'), measureBanner: $('measureBanner'),
  resUnc: $('resUnc'), precisionNote: $('precisionNote'),
  measureWrap: $('measureWrap'), measureCanvas: $('measureCanvas'),
  handleHeel: $('handleHeel'), handleToe: $('handleToe'),
  btnRotatePaper: $('btnRotatePaper'), btnRestart: $('btnRestart'), btnStraight: $('btnStraight'),
  measureBackLabel: $('measureBackLabel'), rotatePaperLabel: $('rotatePaperLabel'),
  guideTable: $('guideTable'), guideNote: $('guideNote'),
  fileInput: $('fileInput'), toast: $('toast'), guideDialog: $('guideDialog'),
  btnCloseGuide: $('btnCloseGuide'), guideDialogTable: $('guideDialogTable'),
};

const state = {
  screen: 'home',
  presetId: 'a4',        // papel: 'a4' | 'carta' | 'a3'
  useCard: false,        // true = referencia tarjeta/DNI (sin folio)
  beside: false,         // true = pie en el suelo, al lado del folio
  guide: SIZE_GUIDE,
  shoeSize: null,
  source: null,          // { canvas, data, w, h }
  corners: null,         // 4 puntos [x, y] en px de la imagen original
  detectFound: false,
  rotateExplicit: null,  // null = automático; true = folio tumbado; false = vertical
  cal: null,
  rect: null,
  baseCanvas: null,      // ortofoto + regla cacheada
  measure: null,         // resultado de measureFoot
  measureInfo: null,     // último resultado (incluye motivo si no se detectó el pie)
  markers: null,         // { heel:{x,y}, toe:{x,y} } en px de la ortofoto
  manual: false,
  cam: {
    stream: null, facing: 'environment', torchOn: false, torchAvailable: false, starting: false,
    liveOn: false, liveTimer: null, liveCanvas: null, liveCtx: null, liveNorm: null,
  },
  drag: null,
  dragMarker: null,
  straightDrag: false,   // true = al arrastrar un punto, la línea solo se alarga/acorta
  dragLine: null,        // dirección fija de la recta durante el arrastre
};

let cornerEls = [];
let toastTimer = 0;

// ───────────────────────────── Utilidades ─────────────────────────────

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const nextPaint = () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));

/** Referencia métrica activa: un papel o una tarjeta/DNI. */
function reference() {
  return state.useCard ? CARD_REF : (PAPER_PRESETS[state.presetId] || PAPER_PRESETS.a4);
}

/** Modo de ortofoto: 'on' (pie sobre folio), 'beside' (pie al lado del folio) o 'card' (tarjeta). */
function placementMode() {
  return state.useCard ? 'card' : state.beside ? 'beside' : 'on';
}

function referenceLabel() {
  if (state.useCard) return 'Tarjeta / DNI';
  return state.beside ? `Papel ${reference().name} · al lado` : `Papel ${reference().name}`;
}

function loadStoredPrefs() {
  try {
    const p = localStorage.getItem('piecm.preset');
    if (p && PAPER_PRESETS[p]) state.presetId = p;
    state.useCard = localStorage.getItem('piecm.useCard') === '1';
    state.beside = localStorage.getItem('piecm.beside') === '1';
  } catch { /* almacenamiento no disponible */ }
}
function storePrefs() {
  try {
    localStorage.setItem('piecm.preset', state.presetId);
    localStorage.setItem('piecm.useCard', state.useCard ? '1' : '0');
    localStorage.setItem('piecm.beside', state.beside ? '1' : '0');
  } catch { /* ignora */ }
}

function toast(message) {
  const el = els.toast;
  el.textContent = message;
  el.hidden = false;
  requestAnimationFrame(() => el.classList.add('is-on'));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove('is-on');
    setTimeout(() => { if (!el.classList.contains('is-on')) el.hidden = true; }, 220);
  }, 2600);
}

function showBanner(el, html, tone = 'warn') {
  if (!html) { el.hidden = true; el.innerHTML = ''; return; }
  el.innerHTML = html;
  el.classList.toggle('is-info', tone === 'info');
  el.hidden = false;
}

/** Sincroniza textos y controles dependientes de la referencia activa (inicio y cámara). */
function syncReferenceUI() {
  const ref = reference();
  syncPressed(els.modeGroup, 'data-use-card', state.useCard);
  syncPressed(els.presetGroup, 'data-preset', state.presetId);
  syncPressed(els.placementGroup, 'data-beside', state.beside);
  els.paperBlock.hidden = state.useCard;
  els.placementBlock.hidden = state.useCard;
  els.cardHint.hidden = !state.useCard;
  els.presetNote.textContent = (PAPER_PRESETS[state.presetId] || PAPER_PRESETS.a4).note;
  els.modeNote.textContent = state.useCard ? 'Sin folio · tarjeta 54 × 85,6 mm' : (state.beside ? 'Folio con el pie al lado' : 'Folio de papel');
  els.placementNote.textContent = state.beside ? 'Pie en el suelo, junto al folio (donde quieras)' : 'Pie encima del folio';
  els.guideTag.textContent = state.useCard ? 'DNI o tarjeta' : `Folio ${ref.name}`;
  els.camGuide.classList.toggle('guide--small', state.useCard);
  els.camGuide.style.aspectRatio = `${ref.widthMm} / ${ref.heightMm}`;
  els.camHint.textContent = state.useCard
    ? 'Encuadra el DNI junto al pie (cuanto más cerca, mejor)'
    : (state.beside ? `Encuadra el folio ${ref.name} y el pie juntos` : `Coloca el folio ${ref.name} vertical dentro de la guía`);
  els.measureBackLabel.textContent = state.useCard ? 'Ajustar tarjeta' : 'Ajustar folio';
  els.rotatePaperLabel.textContent = state.useCard ? 'Girar 90°' : 'Girar folio 90°';
  if (!state.useCard) stopLiveDetect();
}

function syncPressed(group, attr, value) {
  group.querySelectorAll(`[${attr}]`).forEach((btn) => {
    btn.setAttribute('aria-checked', String(btn.getAttribute(attr) === String(value)));
  });
}

/** Navegación con flechas dentro de un grupo de botones tipo radio. */
function bindRadioArrows(group) {
  group.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    const btns = [...group.querySelectorAll('[role="radio"]')];
    const i = btns.indexOf(document.activeElement);
    if (i < 0) return;
    e.preventDefault();
    const next = btns[(i + (e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1) + btns.length) % btns.length];
    next.focus();
    next.click();
  });
}

// ───────────────────────────── Navegación ─────────────────────────────

function showScreen(name, { push = true, replace = false } = {}) {
  const prev = state.screen;
  const prevEl = document.querySelector(`.screen[data-screen="${prev}"]`);
  if (name === prev && prevEl?.classList.contains('is-active')) return;

  if (prev === 'camera' && name !== 'camera') stopCamera();

  if (push && name !== prev) {
    try {
      if (replace) history.replaceState({ screen: name }, '');
      else history.pushState({ screen: name }, '');
    } catch { /* historial no disponible */ }
  }

  state.screen = name;
  document.querySelectorAll('.screen').forEach((s) => {
    s.classList.toggle('is-active', s.dataset.screen === name);
  });
  els.body.classList.toggle('is-camera', name === 'camera');
  window.scrollTo(0, 0);

  if (name === 'adjust') els.adjustTitle.focus({ preventScroll: true });
  if (name === 'measure') {
    els.measureTitle.focus({ preventScroll: true });
    scrollGuideToActive();
  }
  if (name === 'camera') ensureCameraStream();
}

function goHome({ replace = false } = {}) {
  showScreen('home', { replace: replace || state.screen === 'camera' });
}

// ───────────────────────────── Guía de tallas ─────────────────────────────

function buildGuideTable(container, activeSize = null) {
  const table = document.createElement('table');
  table.className = 'guide-table';
  const thead = document.createElement('thead');
  const hr = document.createElement('tr');
  const th1 = document.createElement('th');
  th1.scope = 'col'; th1.textContent = 'Talla EU';
  const th2 = document.createElement('th');
  th2.scope = 'col'; th2.textContent = 'Longitud del pie';
  hr.append(th1, th2); thead.append(hr);
  const tbody = document.createElement('tbody');
  for (const r of guideRanges(state.guide)) {
    const tr = document.createElement('tr');
    tr.dataset.size = String(r.size);
    if (activeSize === r.size) tr.className = 'is-active';
    const a = document.createElement('td');
    a.textContent = String(r.size);
    const b = document.createElement('td');
    b.textContent = `${formatRange(r)} cm`;
    tr.append(a, b); tbody.append(tr);
  }
  table.append(thead, tbody);
  container.replaceChildren(table);
}

function highlightGuideRow(size, { scroll = false } = {}) {
  els.guideTable.querySelectorAll('tr[data-size]').forEach((tr) => {
    tr.classList.toggle('is-active', Number(tr.dataset.size) === size);
  });
  if (scroll) scrollGuideToActive();
}

/** Desplaza solo el contenedor de la tabla (nunca la página) para dejar visible la fila activa. */
function scrollGuideToActive() {
  const sc = els.guideTable;
  const row = sc.querySelector('tr.is-active');
  if (!row) return;
  const sr = sc.getBoundingClientRect();
  const rr = row.getBoundingClientRect();
  if (!sr.height) return; // pantalla aún oculta
  const head = sc.querySelector('thead')?.getBoundingClientRect().height || 0;
  if (rr.top < sr.top + head) sc.scrollTop -= sr.top + head - rr.top + 4;
  else if (rr.bottom > sr.bottom) sc.scrollTop += rr.bottom - sr.bottom + 4;
}

function openGuideDialog() {
  const active = state.cal && state.screen === 'measure'
    ? sizeForLength(distanceCm(state.markers.heel, state.markers.toe, state.cal.S), state.guide).size
    : null;
  buildGuideTable(els.guideDialogTable, active);
  if (typeof els.guideDialog.showModal === 'function') els.guideDialog.showModal();
  else els.guideDialog.setAttribute('open', '');
}

// Zapato que ya va bien: la etiqueta de talla del zapato → longitud de pie equivalente.
function buildShoeGrid() {
  els.shoeGrid.replaceChildren(...guideRanges(state.guide).map((r) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.size = String(r.size);
    b.textContent = String(r.size);
    b.setAttribute('aria-pressed', 'false');
    b.setAttribute('aria-label', `Talla ${r.size}`);
    return b;
  }));
}

function selectShoeSize(size) {
  const row = guideRanges(state.guide).find((r) => r.size === size);
  if (!row) return;
  state.shoeSize = size;
  els.shoeGrid.querySelectorAll('button').forEach((b) => {
    b.setAttribute('aria-pressed', String(Number(b.dataset.size) === size));
  });
  els.shoeResult.innerHTML = `<strong>Talla ${row.size}</strong> → pie de <strong>${formatRange(row)} cm</strong> (≈ ${formatCm(row.cm)} cm). Tu talla es ${row.size}.`;
}

function openShoeDialog() {
  state.shoeSize = null;
  buildShoeGrid();
  els.shoeResult.textContent = 'Elige una talla para ver cuánto mide tu pie.';
  if (typeof els.shoeDialog.showModal === 'function') els.shoeDialog.showModal();
  else els.shoeDialog.setAttribute('open', '');
}

// ───────────────────────────── Cámara ─────────────────────────────

function stopCamera() {
  stopLiveDetect();
  const s = state.cam.stream;
  if (s) s.getTracks().forEach((t) => t.stop());
  state.cam.stream = null;
  state.cam.torchOn = false;
  state.cam.torchAvailable = false;
  els.video.srcObject = null;
  els.btnTorch.hidden = true;
  els.btnTorch.setAttribute('aria-pressed', 'false');
}

function showCameraError(title, message) {
  els.camErrTitle.textContent = title;
  els.camErrText.textContent = message;
  els.cameraError.hidden = false;
  els.cameraLoading.hidden = true;
  els.cameraUi.classList.add('is-hidden');
}

function ensureCameraStream() {
  if (state.cam.stream || state.cam.starting) { startLiveDetect(); return; }
  startCamera();
}

async function startCamera() {
  if (state.cam.starting) return;
  state.cam.starting = true;
  stopCamera();
  els.cameraError.hidden = true;
  els.cameraLoading.hidden = false;
  els.cameraUi.classList.add('is-hidden');
  syncReferenceUI();

  try {
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      const err = new Error('unsupported');
      err.name = 'Unsupported';
      throw err;
    }
    const facing = state.cam.facing;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: facing === 'user' ? 'user' : { ideal: 'environment' },
        width: { ideal: 1920 },
        height: { ideal: 1080 },
      },
    });
    state.cam.stream = stream;
    els.video.srcObject = stream;
    await els.video.play().catch(() => {});
    const track = stream.getVideoTracks()[0];
    const caps = (track && track.getCapabilities && track.getCapabilities()) || {};
    state.cam.torchAvailable = !!caps.torch && facing !== 'user';
    els.btnTorch.hidden = !state.cam.torchAvailable;
    syncReferenceUI();
    els.cameraLoading.hidden = true;
    els.cameraUi.classList.remove('is-hidden');
    startLiveDetect();
    track?.addEventListener('ended', () => {
      if (state.screen === 'camera' && state.cam.stream === stream) {
        stopCamera();
        showCameraError('Cámara detenida', 'La cámara se ha detenido. Vuelve a intentarlo o usa una foto.');
      }
    });
  } catch (err) {
    const name = err?.name || '';
    let title = 'No se puede abrir la cámara';
    let msg = 'No se ha podido iniciar la cámara. Revisa los permisos del navegador e inténtalo de nuevo.';
    if (name === 'Unsupported' || !window.isSecureContext) {
      title = 'Hace falta una conexión segura';
      msg = 'El navegador solo permite usar la cámara en páginas HTTPS (o en localhost). Abre la app desde su dirección https o usa una foto.';
    } else if (name === 'NotAllowedError' || name === 'SecurityError') {
      title = 'Permiso de cámara denegado';
      msg = 'Permite el acceso a la cámara en los ajustes del navegador y vuelve a intentarlo. También puedes usar una foto.';
    } else if (name === 'NotFoundError' || name === 'OverconstrainedError') {
      title = 'No se ha encontrado cámara';
      msg = 'Este dispositivo no tiene una cámara disponible. Puedes continuar con una foto del pie sobre el folio.';
    } else if (name === 'NotReadableError' || name === 'AbortError') {
      msg = 'La cámara está ocupada por otra aplicación. Ciérrala y vuelve a intentarlo.';
    }
    showCameraError(title, msg);
  } finally {
    state.cam.starting = false;
  }
}

async function toggleTorch() {
  const track = state.cam.stream?.getVideoTracks?.()[0];
  if (!track || !state.cam.torchAvailable) return;
  const next = !state.cam.torchOn;
  try {
    await track.applyConstraints({ advanced: [{ torch: next }] });
    state.cam.torchOn = next;
    els.btnTorch.setAttribute('aria-pressed', String(next));
  } catch {
    toast('La linterna no está disponible en esta cámara');
  }
}

async function flipCamera() {
  state.cam.facing = state.cam.facing === 'environment' ? 'user' : 'environment';
  stopCamera();
  startCamera();
}

// ─────────────────── Detección en directo (solo modo tarjeta/DNI) ───────────────────

const LIVE_MAX_SIDE = 640;   // lado mayor de la miniatura analizada
const LIVE_INTERVAL = 170;   // ms entre análisis (si el análisis acaba antes)

function stopLiveDetect() {
  const cam = state.cam;
  if (cam.liveTimer) { clearTimeout(cam.liveTimer); cam.liveTimer = null; }
  cam.liveOn = false;
  cam.liveFoot = null;
  cam.liveFootAt = 0;
  cam.liveFootHist = [];
  setLiveDetection(null);
}

function startLiveDetect() {
  const cam = state.cam;
  if (!state.useCard || cam.liveOn || !cam.stream) return;
  cam.liveOn = true;
  cam.liveFoot = null;
  cam.liveFootAt = 0;
  cam.liveTimer = setTimeout(liveDetectTick, 140);
}

function liveDetectTick() {
  const cam = state.cam;
  cam.liveTimer = null;
  if (!cam.liveOn || state.screen !== 'camera' || !cam.stream) return;
  const t0 = performance.now();
  let norm = null;
  let foot = null;
  try {
    const v = els.video;
    if (v.videoWidth && v.readyState >= 2 && cam.facing !== 'user') {
      const k = Math.min(1, LIVE_MAX_SIDE / Math.max(v.videoWidth, v.videoHeight));
      const pw = Math.max(48, Math.round(v.videoWidth * k));
      const ph = Math.max(48, Math.round(v.videoHeight * k));
      if (!cam.liveCanvas) {
        cam.liveCanvas = document.createElement('canvas');
        cam.liveCtx = cam.liveCanvas.getContext('2d', { willReadFrequently: true });
      }
      if (cam.liveCanvas.width !== pw) cam.liveCanvas.width = pw;
      if (cam.liveCanvas.height !== ph) cam.liveCanvas.height = ph;
      cam.liveCtx.drawImage(v, 0, 0, pw, ph);
      const { data } = cam.liveCtx.getImageData(0, 0, pw, ph);
      const res = detectCardFromPixels(data, pw, ph, CARD_REF.heightMm / CARD_REF.widthMm, { live: true });
      if (res.found && res.confidence === 'alta') {
        norm = res.corners.map(([x, y]) => [(x + 0.5) / pw, (y + 0.5) / ph]);
        // Detección del pie en directo (cada ~500 ms): se calibra con la tarjeta, se
        // rectifica la foto entera (ventana amplia y resolución suficiente para que el
        // perfil de anchos recorte pierna/tobillo) y se mide el pie con el mismo
        // segmentador invariante a sombras; el contorno se dibuja sobre el vídeo.
        const now = performance.now();
        if (!cam.liveFootAt || now - cam.liveFootAt > 500) {
          cam.liveFootAt = now;
          foot = null;
          try {
            const cal = computeCalibration(res.corners, CARD_REF, {
              mode: 'card', imgW: pw, imgH: ph, S: 1.25, minS: 1.25, maxPx: 900000, pad: 650, minLong: 0,
            });
            const rect = rectify({ data, width: pw, height: ph }, cal);
            const m = measureFloorFoot(rect, cal);
            if (m.ok && m.contour && m.contour.length >= 3) {
              const toNorm = (p) => {
                const [ix, iy] = applyH(cal.H, p[0], p[1]);
                return [(ix + 0.5) / pw, (iy + 0.5) / ph];
              };
              // Mediana de las últimas 5 pasadas: el cuadro de la tarjeta tiembla ±1 px y
              // con el DNI lejos del pie eso mueve la escala varios mm; la mediana estabiliza
              // el número sin retrasar apenas la vista previa.
              const hist = cam.liveFootHist;
              hist.push(m.lengthCm);
              if (hist.length > 5) hist.shift();
              const sorted = hist.slice().sort((a, b) => a - b);
              const med = sorted[(sorted.length - 1) >> 1];
              foot = {
                contour: m.contour.map(toNorm),
                heel: toNorm([m.heel.x, m.heel.y]),
                toe: toNorm([m.toe.x, m.toe.y]),
                lengthCm: med,
                confidence: m.confidence,
                trimmed: !!m.trimmed,
                at: now,
              };
            }
          } catch { foot = null; }
          // Si esta pasada falla (p. ej. una esquina de la tarjeta saltó), mantener la
          // última detección 1,2 s para que el contorno no parpadee.
          if (!foot && cam.liveFoot && now - (cam.liveFoot.at || 0) < 1200) foot = cam.liveFoot;
        } else {
          foot = cam.liveFoot || null;
        }
      }
    }
  } catch { norm = null; foot = null; }
  setLiveDetection(norm, foot);
  const elapsed = performance.now() - t0;
  if (cam.liveOn) cam.liveTimer = setTimeout(liveDetectTick, Math.max(70, LIVE_INTERVAL - elapsed));
}

function setLiveDetection(norm, foot = null) {
  const cam = state.cam;
  const was = !!cam.liveNorm;
  cam.liveNorm = norm;
  cam.liveFoot = norm ? foot : null;
  if (!norm) cam.liveFootHist = [];
  const on = !!norm;
  if (was !== on) {
    els.camStatus.hidden = !on;
    els.cameraUi.classList.toggle('is-locked', on);
  }
  if (on) {
    els.camStatusText.textContent = cam.liveFoot
      ? `Pie detectado · ${formatCm(cam.liveFoot.lengthCm)} cm`
      : 'Tarjeta detectada';
  }
  drawLiveOverlay();
}

/** Dibuja el contorno de la tarjeta detectada sobre el vídeo (object-fit: cover). */
function drawLiveOverlay() {
  const canvas = els.camOverlay;
  const stage = els.video.parentElement;
  const r = stage.getBoundingClientRect();
  if (!r.width || !r.height) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const cw = Math.round(r.width * dpr), ch = Math.round(r.height * dpr);
  if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, cw, ch);
  const norm = state.cam.liveNorm;
  const v = els.video;
  if (!norm || !v.videoWidth || !v.videoHeight) return;
  const scale = Math.max(r.width / v.videoWidth, r.height / v.videoHeight);
  const dw = v.videoWidth * scale, dh = v.videoHeight * scale;
  const ox = (r.width - dw) / 2, oy = (r.height - dh) / 2;
  const pts = norm.map(([nx, ny]) => [ox + nx * dw, oy + ny * dh]);
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.lineJoin = 'round';
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
  ctx.fillStyle = 'rgba(255, 107, 61, 0.16)';
  ctx.fill();
  ctx.lineWidth = 4.5;
  ctx.strokeStyle = 'rgba(8, 10, 8, 0.55)';
  ctx.stroke();
  ctx.lineWidth = 2.4;
  ctx.strokeStyle = '#ff6b3d';
  ctx.stroke();
  for (const [x, y] of pts) {
    ctx.fillStyle = '#0b0d0c';
    ctx.fillRect(x - 4.5, y - 4.5, 9, 9);
    ctx.fillStyle = '#ff6b3d';
    ctx.fillRect(x - 3, y - 3, 6, 6);
  }
  // Contorno del pie detectado (mint) + línea talón–punta y puntos.
  const foot = state.cam.liveFoot;
  if (foot && foot.contour && foot.contour.length >= 3) {
    const fpts = foot.contour.map(([nx, ny]) => [ox + nx * dw, oy + ny * dh]);
    ctx.beginPath();
    fpts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
    ctx.fillStyle = 'rgba(127, 227, 192, 0.14)';
    ctx.fill();
    ctx.lineWidth = 4.5;
    ctx.strokeStyle = 'rgba(8, 10, 8, 0.55)';
    ctx.stroke();
    ctx.lineWidth = 2.4;
    ctx.strokeStyle = '#7fe3c0';
    ctx.stroke();
    const heel = [ox + foot.heel[0] * dw, oy + foot.heel[1] * dh];
    const toe = [ox + foot.toe[0] * dw, oy + foot.toe[1] * dh];
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = 'rgba(8, 10, 8, 0.55)';
    ctx.beginPath();
    ctx.moveTo(heel[0], heel[1]);
    ctx.lineTo(toe[0], toe[1]);
    ctx.stroke();
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = '#f1efe6';
    ctx.stroke();
    for (const [p, col] of [[heel, '#ff6b3d'], [toe, '#f1efe6']]) {
      ctx.beginPath();
      ctx.arc(p[0], p[1], 5.5, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(8, 10, 8, 0.72)';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(p[0], p[1], 3.8, 0, Math.PI * 2);
      ctx.fillStyle = col;
      ctx.fill();
    }
  }
  ctx.restore();
}

function makeWorkCanvas(srcW, srcH, maxSide = MAX_SIDE) {
  const k = Math.min(1, maxSide / Math.max(srcW, srcH));
  const w = Math.max(1, Math.round(srcW * k));
  const h = Math.max(1, Math.round(srcH * k));
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  return { canvas, ctx, w, h };
}

function captureFromVideo() {
  const v = els.video;
  if (!v.videoWidth || !v.videoHeight) { toast('La cámara aún no está lista'); return; }
  const { canvas, ctx, w, h } = makeWorkCanvas(v.videoWidth, v.videoHeight);
  ctx.drawImage(v, 0, 0, w, h);
  stopCamera();
  acceptSource(canvas, w, h);
}

function acceptSource(canvas, w, h) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const data = ctx.getImageData(0, 0, w, h);
  state.source = { canvas, data, w, h };
  const fromCam = state.screen === 'camera';
  if (state.useCard) {
    // Detección de la tarjeta/DNI: contornos (bordes, Otsu, crominancia y fondo local) y
    // elección del candidato cuyo pie/plantilla junto a ella mide 11–38 cm.
    const det = detectCardQuad(canvas, w, h, data);
    const pick = det.found ? chooseCardCandidate(data, det.candidates) : null;
    if (pick && pick.found) {
      const cand = pick.candidate;
      const corners = cand.corners.map((p) => [p[0], p[1]]);
      state.corners = corners;
      state.detectFound = true;
      state.rotateExplicit = null;
      if (pick.verified) {
        // Flujo ágil: tarjeta detectada y pie medido solos → directo a medir.
        try {
          applyCalibration(undefined, { keepMarkers: false });
          if (state.measure) {
            showScreen('measure', { replace: fromCam });
            toast('DNI detectado y pie medido');
            return;
          }
        } catch (err) {
          console.warn('La medición directa falló; se abre el ajuste', err);
        }
      }
      enterAdjust({ det: { found: true, corners, confidence: cand.confidence, footFailed: true } });
      return;
    }
    // Sin tarjeta fiable: ajuste manual con un cuadrilátero inicial (y aviso).
    enterAdjust({ det: { found: false, corners: defaultQuadFor(CARD_REF, w, h), confidence: 'none' } });
    return;
  }
  // Folio (pie encima o al lado): si se detecta, se intenta medir el pie directamente.
  const det = detectPaperQuad(canvas, w, h, data);
  if (det.found) {
    state.corners = det.corners.map((p) => [p[0], p[1]]);
    state.detectFound = true;
    state.rotateExplicit = null;
    try {
      applyCalibration(undefined, { keepMarkers: false });
      if (state.measure) {
        showScreen('measure', { replace: fromCam });
        toast('Folio y pie detectados');
        return;
      }
    } catch (err) {
      console.warn('La medición directa falló; se abre el ajuste', err);
    }
    enterAdjust({ det });
    return;
  }
  enterAdjust({ autoDetect: true });
}

async function loadFile(file) {
  if (!file) return;
  try {
    let bitmap;
    try {
      bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      bitmap = await new Promise((resolve, reject) => {
        const img = new Image();
        const url = URL.createObjectURL(file);
        img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
        img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode')); };
        img.src = url;
      });
    }
    const sw = bitmap.width || bitmap.naturalWidth;
    const sh = bitmap.height || bitmap.naturalHeight;
    if (!sw || !sh) throw new Error('empty');
    const { canvas, ctx, w, h } = makeWorkCanvas(sw, sh);
    ctx.drawImage(bitmap, 0, 0, w, h);
    if (typeof bitmap.close === 'function') bitmap.close();
    if (state.screen === 'camera') stopCamera();
    acceptSource(canvas, w, h);
  } catch {
    toast('No se ha podido abrir la imagen. Prueba con otra foto (JPG o PNG).');
  }
}

// ───────────────────────────── Ajustar folio ─────────────────────────────

function autoRotate(corners) {
  const c = orderQuad(corners);
  if (state.source && state.source.w > 0 && state.source.h > 0) {
    const ref = reference();
    const aspect = Math.max(ref.widthMm, ref.heightMm) / Math.min(ref.widthMm, ref.heightMm);
    return cardOrientationInfo(c, state.source.w, state.source.h, aspect).rotated;
  }
  const horiz = dist(c[0], c[1]) + dist(c[3], c[2]);
  const vert = dist(c[0], c[3]) + dist(c[1], c[2]);
  return horiz > vert;
}

function effectiveRotate() {
  return state.rotateExplicit === null ? autoRotate(state.corners) : state.rotateExplicit;
}

function noDetectMessage() {
  return state.useCard
    ? '<strong>No se ha detectado la tarjeta automáticamente.</strong> Coloca las cuatro esquinas de la tarjeta o DNI a mano.'
    : '<strong>No se ha detectado el folio automáticamente.</strong> Coloca las cuatro esquinas del papel a mano.';
}

/** Detección automática de la referencia activa (folio o tarjeta). */
function detectReference(src) {
  const ref = reference();
  if (state.useCard) {
    const det = detectCardQuad(src.canvas, src.w, src.h, src.data);
    if (det.found) {
      const pick = chooseCardCandidate(src.data, det.candidates);
      if (pick && pick.found) {
        return { found: true, corners: pick.candidate.corners, confidence: pick.candidate.confidence };
      }
    }
    return { found: false, corners: defaultQuadFor(ref, src.w, src.h), confidence: 'none' };
  }
  return detectPaperQuad(src.canvas, src.w, src.h, src.data);
}

function enterAdjust({ autoDetect = false, det = null } = {}) {
  const src = state.source;
  if (!src) { goHome(); return; }

  state.cal = null;
  state.measure = null;
  state.measureInfo = null;

  if (det || autoDetect) {
    const d = det || detectReference(src);
    state.corners = d.corners.map((p) => [p[0], p[1]]);
    state.detectFound = d.found;
    state.rotateExplicit = null;
    let msg = null;
    if (!d.found) msg = noDetectMessage();
    else if (d.footFailed) msg = '<strong>Tarjeta detectada.</strong> El pie no se ha podido medir solo (sombra, pierna o borde de la foto). Revisa las esquinas y pulsa «Medir» para ajustar talón y punta a mano.';
    else if (state.useCard && d.confidence && d.confidence !== 'alta') msg = '<strong>Tarjeta detectada.</strong> Revisa que las cuatro esquinas caen en sus bordes y pulsa «Medir».';
    showBanner(els.adjustBanner, msg);
  }

  // Textos según la referencia activa.
  if (state.useCard) {
    els.adjustTitle.textContent = 'Coloca las esquinas de la tarjeta';
    els.adjustSub.textContent = 'Arrastra cada punto hasta una esquina de la tarjeta o DNI. Usa la lupa para afinar al píxel.';
  } else {
    els.adjustTitle.textContent = 'Coloca las esquinas del folio';
    els.adjustSub.textContent = state.beside
      ? 'Arrastra cada punto hasta una esquina del papel (el pie queda al lado). Usa la lupa para afinar.'
      : 'Arrastra cada punto hasta una esquina del papel. Usa la lupa para afinar al píxel.';
  }

  // Lienzo de ajuste (copia reducida para la vista; las coordenadas viven en la imagen original).
  const dk = Math.min(1, 1100 / Math.max(src.w, src.h));
  const dw = Math.max(1, Math.round(src.w * dk));
  const dh = Math.max(1, Math.round(src.h * dk));
  els.adjustCanvas.width = dw;
  els.adjustCanvas.height = dh;
  const actx = els.adjustCanvas.getContext('2d');
  actx.imageSmoothingQuality = 'high';
  actx.drawImage(src.canvas, 0, 0, dw, dh);

  buildCornerHandles();
  syncAdjustUI();
  showScreen('adjust');
}

function buildCornerHandles() {
  if (cornerEls.length) return;
  for (let i = 0; i < 4; i++) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'corner-handle';
    b.dataset.index = String(i);
    b.setAttribute('aria-label', `Esquina ${i + 1} del folio. Arrastra o usa las flechas del teclado para moverla.`);
    bindCornerEvents(b, i);
    els.adjustWrap.append(b);
    cornerEls.push(b);
  }
}

function pctAdjust(v, n) {
  return `${(((v + 0.5) / n) * 100).toFixed(3)}%`;
}

function syncAdjustUI() {
  const src = state.source;
  if (!src || !state.corners) return;
  const pts = [];
  cornerEls.forEach((el, i) => {
    const c = state.corners[i];
    const px = pctAdjust(c[0], src.w);
    const py = pctAdjust(c[1], src.h);
    el.style.left = px;
    el.style.top = py;
    pts.push(`${(((c[0] + 0.5) / src.w) * 100).toFixed(3)},${(((c[1] + 0.5) / src.h) * 100).toFixed(3)}`);
  });
  els.quadPoly.setAttribute('points', pts.join(' '));
  syncPressed(els.orientGroup, 'data-rotate', effectiveRotate());
}

function moveCornerToEvent(e) {
  const src = state.source;
  const r = els.adjustCanvas.getBoundingClientRect();
  if (!r.width || !r.height) return;
  const x = clamp(((e.clientX - r.left) / r.width) * src.w - 0.5, 0, src.w - 1);
  const y = clamp(((e.clientY - r.top) / r.height) * src.h - 0.5, 0, src.h - 1);
  state.corners[state.drag.index] = [x, y];
  syncAdjustUI();
}

function updateLoupe(e) {
  const src = state.source;
  const index = state.drag?.index;
  if (index === undefined) return;
  const c = state.corners[index];
  const wrapRect = els.adjustWrap.getBoundingClientRect();
  const stageRect = els.adjustStageWrap.getBoundingClientRect();
  if (!wrapRect.width) return;

  const lc = els.loupeCanvas;
  const lctx = lc.getContext('2d');
  // La lupa muestra ~30 px CSS alrededor del punto, con el zoom que haga falta.
  const halfSrc = Math.max(6, (15 * src.w) / wrapRect.width);
  lctx.imageSmoothingEnabled = true;
  lctx.fillStyle = '#0b0d0c';
  lctx.fillRect(0, 0, lc.width, lc.height);
  lctx.drawImage(src.canvas, c[0] - halfSrc, c[1] - halfSrc, halfSrc * 2, halfSrc * 2, 0, 0, lc.width, lc.height);

  const hxV = wrapRect.left + ((c[0] + 0.5) / src.w) * wrapRect.width;
  const hyV = wrapRect.top + ((c[1] + 0.5) / src.h) * wrapRect.height;
  const R = 84;
  let lxV = clamp(hxV, R + 4, window.innerWidth - R - 4);
  let lyV = hyV - 126;
  if (lyV - R < 8) lyV = hyV + 126;
  lyV = clamp(lyV, R + 6, window.innerHeight - R - 6);
  els.loupe.style.left = `${lxV - stageRect.left}px`;
  els.loupe.style.top = `${lyV - stageRect.top}px`;
  els.loupe.hidden = false;
}

function hideLoupe() {
  els.loupe.hidden = true;
}

function bindCornerEvents(el, index) {
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    e.preventDefault();
    el.setPointerCapture?.(e.pointerId);
    el.focus({ preventScroll: true });
    state.drag = { index };
    el.classList.add('is-dragging');
    moveCornerToEvent(e);
    updateLoupe(e);
  });
  el.addEventListener('pointermove', (e) => {
    if (state.drag?.index !== index) return;
    moveCornerToEvent(e);
    updateLoupe(e);
  });
  const end = () => {
    if (state.drag?.index !== index) return;
    state.drag = null;
    el.classList.remove('is-dragging');
    hideLoupe();
    syncAdjustUI();
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('lostpointercapture', end);
  el.addEventListener('keydown', (e) => {
    let dx = 0, dy = 0;
    if (e.key === 'ArrowLeft') dx = -1;
    else if (e.key === 'ArrowRight') dx = 1;
    else if (e.key === 'ArrowUp') dy = -1;
    else if (e.key === 'ArrowDown') dy = 1;
    else return;
    e.preventDefault();
    const unit = Math.max(2, Math.max(state.source.w, state.source.h) / 400) * (e.shiftKey ? 5 : 1);
    const c = state.corners[index];
    c[0] = clamp(c[0] + dx * unit, 0, state.source.w - 1);
    c[1] = clamp(c[1] + dy * unit, 0, state.source.h - 1);
    syncAdjustUI();
  });
}

function redetectPaper() {
  const src = state.source;
  if (!src) return;
  const det = detectReference(src);
  state.corners = det.corners.map((p) => [p[0], p[1]]);
  state.detectFound = det.found;
  state.rotateExplicit = null;
  syncAdjustUI();
  if (det.found) {
    showBanner(els.adjustBanner, null);
    toast(state.useCard ? 'Tarjeta detectada' : 'Folio detectado');
  } else {
    showBanner(els.adjustBanner, noDetectMessage());
  }
}

async function processPaper() {
  const src = state.source;
  if (!src) return;
  const corners = orderQuad(state.corners);
  const minFrac = state.useCard ? 0.003 : 0.025;
  if (!isConvexQuad(corners) || polygonArea(corners) < minFrac * src.w * src.h) {
    toast(state.useCard ? 'Las cuatro esquinas deben formar la tarjeta completa' : 'Las cuatro esquinas deben formar un folio completo');
    return;
  }
  els.btnProcess.disabled = true;
  await nextPaint();
  try {
    applyCalibration(state.rotateExplicit === null ? undefined : state.rotateExplicit, { keepMarkers: false });
    showScreen('measure');
  } catch (err) {
    console.error(err);
    toast('No se ha podido procesar la imagen');
  } finally {
    els.btnProcess.disabled = false;
  }
}

// ───────────────────────────── Medir ─────────────────────────────

function drawRuler(ctx, cal) {
  const { S, x0, y0, x1, y1, vx0, vy0, vw, vh, mode, refW, refH, outW, outH } = cal;
  const accent = '#e85d31';
  const mono = 'ui-monospace, "SF Mono", "Cascadia Mono", Menlo, Consolas, monospace';
  ctx.save();
  // El lienzo se muestra escalado al ancho del móvil: los textos y trazos de la regla se
  // dimensionan con k (px de lienzo ~ 115 px visibles) para que sean legibles tanto en la
  // vista del folio como en la vista dinámica de toda la foto.
  const k = Math.max(S, outW / 115, outH / 115);

  if (mode === 'on') {
    // Cuadrícula de centímetros dentro del folio.
    ctx.lineWidth = 1;
    for (let mm = 10; mm < refH; mm += 10) {
      const y = Math.round(y0 + mm * S) + 0.5;
      ctx.strokeStyle = mm % 50 === 0 ? 'rgba(18,26,20,.17)' : 'rgba(18,26,20,.065)';
      ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x1, y); ctx.stroke();
    }
    for (let mm = 10; mm < refW; mm += 10) {
      const x = Math.round(x0 + mm * S) + 0.5;
      ctx.strokeStyle = mm % 50 === 0 ? 'rgba(18,26,20,.14)' : 'rgba(18,26,20,.055)';
      ctx.beginPath(); ctx.moveTo(x, y0); ctx.lineTo(x, y1); ctx.stroke();
    }
    // Borde del folio.
    ctx.strokeStyle = 'rgba(12,18,14,.32)';
    ctx.lineWidth = Math.max(1.5, 0.14 * k);
    ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
    // Regla vertical en centímetros (0 = borde superior del folio).
    const rx = x0 - 2.4 * k;
    ctx.strokeStyle = accent;
    ctx.lineWidth = Math.max(1.5, 0.15 * k);
    ctx.beginPath(); ctx.moveTo(rx, y0); ctx.lineTo(rx, y1); ctx.stroke();
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.font = `700 ${Math.round(k * 1.9)}px ${mono}`;
    for (let mm = 0; mm <= refH; mm += 10) {
      const y = y0 + mm * S;
      const major = mm % 50 === 0;
      ctx.lineWidth = major ? Math.max(1.6, 0.18 * k) : Math.max(1, 0.1 * k);
      ctx.beginPath(); ctx.moveTo(rx, y); ctx.lineTo(rx - (major ? 3 : 1.7) * k, y); ctx.stroke();
      if (major) {
        ctx.fillStyle = accent;
        ctx.fillText(String(mm / 10), rx - 3.6 * k, y + 0.3);
      }
    }
    ctx.textAlign = 'center';
    ctx.fillStyle = accent;
    ctx.font = `700 ${Math.round(k * 1.8)}px ${mono}`;
    ctx.fillText('cm', rx - 1.6 * k, y0 - 3.2 * k);
    ctx.restore();
    return;
  }

  // Vista de suelo (tarjeta/DNI o pie al lado del folio): puede abarcar toda la foto
  // (vista dinámica, ~1 m). La retícula se aclara si la vista es grande.
  const big = Math.max(vw, vh) > 420;
  const step = big ? 50 : 10;
  ctx.lineWidth = Math.max(1, 0.1 * k);
  const gx = Math.ceil(vx0 / step) * step;
  const gy = Math.ceil(vy0 / step) * step;
  for (let mm = gx; mm <= vx0 + vw; mm += step) {
    const x = Math.round((mm - vx0) * S) + 0.5;
    ctx.strokeStyle = mm % (step * 2) === 0 ? 'rgba(240,238,230,.2)' : 'rgba(240,238,230,.08)';
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, outH); ctx.stroke();
  }
  for (let mm = gy; mm <= vy0 + vh; mm += step) {
    const y = Math.round((mm - vy0) * S) + 0.5;
    ctx.strokeStyle = mm % (step * 2) === 0 ? 'rgba(240,238,230,.2)' : 'rgba(240,238,230,.08)';
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(outW, y); ctx.stroke();
  }
  // Contorno de la referencia.
  ctx.strokeStyle = accent;
  ctx.lineWidth = Math.max(2, 0.28 * k);
  ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
  // Etiqueta de la referencia debajo de su esquina inferior izquierda.
  const label = `${state.useCard ? 'Tarjeta/DNI' : `Folio ${reference().name}`} · ${String(refW).replace('.', ',')} × ${String(refH).replace('.', ',')} mm`;
  const fontPx = Math.round(k * 2.45);
  ctx.font = `700 ${fontPx}px ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  const tw = ctx.measureText(label).width;
  const pad = 1.4 * k;
  const lx = clamp(x0, 3 * k, outW - tw - pad * 2 - 3 * k);
  const ly = Math.min(outH - 7 * k, y1 + 2.2 * k);
  ctx.fillStyle = 'rgba(11,13,12,.86)';
  if (typeof ctx.roundRect === 'function') {
    ctx.beginPath(); ctx.roundRect(lx - pad, ly, tw + pad * 2, 5.1 * k, 1.8 * k); ctx.fill();
  } else {
    ctx.fillRect(lx - pad, ly, tw + pad * 2, 5.1 * k);
  }
  ctx.fillStyle = '#ff9a78';
  ctx.fillText(label, lx, ly + 2.55 * k);

  // Regla vertical en cm en el borde izquierdo, números hacia dentro.
  const rx = 2.2 * k;
  ctx.strokeStyle = accent;
  ctx.lineWidth = Math.max(1.5, 0.16 * k);
  ctx.beginPath(); ctx.moveTo(rx, 0); ctx.lineTo(rx, outH); ctx.stroke();
  ctx.textAlign = 'left';
  ctx.font = `700 ${Math.round(k * 1.9)}px ${mono}`;
  const tickStep = big ? 20 : 10;
  const labelStep = vh > 650 ? 100 : 50;
  const mm0 = Math.ceil(vy0 / tickStep) * tickStep;
  for (let mm = mm0; mm <= vy0 + vh; mm += tickStep) {
    const y = (mm - vy0) * S;
    const major = mm % labelStep === 0;
    ctx.lineWidth = major ? Math.max(1.6, 0.2 * k) : Math.max(1, 0.1 * k);
    ctx.beginPath(); ctx.moveTo(rx, y); ctx.lineTo(rx + (major ? 3.2 : 1.7) * k, y); ctx.stroke();
    if (major) {
      const txt = String(Math.round(mm / 10)).replace('-', '−');
      const tw2 = ctx.measureText(txt).width;
      ctx.fillStyle = 'rgba(11,13,12,.78)';
      ctx.fillRect(rx + 3.7 * k, y - 1.5 * k, tw2 + 1.3 * k, 3.0 * k);
      ctx.fillStyle = '#ff9a78';
      ctx.fillText(txt, rx + 4.3 * k, y + 0.2 * k);
    }
  }
  ctx.fillStyle = accent;
  ctx.font = `700 ${Math.round(k * 1.8)}px ${mono}`;
  const topY = clamp((mm0 - vy0) * S - 2.6 * k, 3.4 * k, outH - 3.4 * k);
  ctx.fillText('cm', rx + 4.3 * k, topY);
  ctx.restore();
}

function redrawMeasureOverlay() {
  const ctx = els.measureCanvas.getContext('2d');
  ctx.drawImage(state.baseCanvas, 0, 0);
  const { heel, toe } = state.markers;
  const S = state.cal.S;
  const dx = toe.x - heel.x, dy = toe.y - heel.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len, uy = dy / len;
  const nx = -uy, ny = ux;
  const ext = Math.max(12, Math.min(48, len * 0.08));
  ctx.save();
  ctx.lineCap = 'butt';
  // Prolongación recta (discontinua) más allá del talón y de la punta: la línea es una
  // recta perfecta y se ve por dónde se puede ampliar.
  ctx.setLineDash([Math.max(4, 0.6 * S), Math.max(4, 0.5 * S)]);
  ctx.strokeStyle = 'rgba(255,107,61,0.65)';
  ctx.lineWidth = Math.max(1.4, 0.42 * S);
  ctx.beginPath();
  ctx.moveTo(heel.x - ux * ext, heel.y - uy * ext);
  ctx.lineTo(heel.x, heel.y);
  ctx.moveTo(toe.x, toe.y);
  ctx.lineTo(toe.x + ux * ext, toe.y + uy * ext);
  ctx.stroke();
  ctx.setLineDash([]);
  // Marcas perpendiculares en talón y punta (como una cota).
  const tick = Math.max(7, 0.9 * S);
  ctx.strokeStyle = 'rgba(255,107,61,0.9)';
  ctx.lineWidth = Math.max(1.6, 0.5 * S);
  for (const p of [heel, toe]) {
    ctx.beginPath();
    ctx.moveTo(p.x - nx * tick, p.y - ny * tick);
    ctx.lineTo(p.x + nx * tick, p.y + ny * tick);
    ctx.stroke();
  }
  // Línea principal: recta perfecta entre talón y punta.
  ctx.strokeStyle = 'rgba(8,10,8,.5)';
  ctx.lineWidth = Math.max(4.5, 1.4 * S);
  ctx.beginPath(); ctx.moveTo(heel.x, heel.y); ctx.lineTo(toe.x, toe.y); ctx.stroke();
  ctx.strokeStyle = '#ff6b3d';
  ctx.lineWidth = Math.max(2.2, 0.68 * S);
  ctx.beginPath(); ctx.moveTo(heel.x, heel.y); ctx.lineTo(toe.x, toe.y); ctx.stroke();
  ctx.restore();
}

function pctRect(v, n) {
  return `${(((v + 0.5) / n) * 100).toFixed(3)}%`;
}

function positionMarkerEls() {
  const { cal, markers } = state;
  els.handleHeel.style.left = pctRect(markers.heel.x, cal.outW);
  els.handleHeel.style.top = pctRect(markers.heel.y, cal.outH);
  els.handleToe.style.left = pctRect(markers.toe.x, cal.outW);
  els.handleToe.style.top = pctRect(markers.toe.y, cal.outH);
  // Etiquetas: si el punto queda pegado a un borde, la etiqueta salta al otro lado.
  els.handleHeel.classList.toggle('is-flip', markers.heel.y < cal.outH * 0.14);
  els.handleToe.classList.toggle('is-flip', markers.toe.y > cal.outH * 0.86);
}

function currentReading() {
  const S = state.cal.S;
  const cm = distanceCm(state.markers.heel, state.markers.toe, S);
  const row = sizeForLength(cm, state.guide);
  return { cm, row };
}

function updateReadout({ scroll = false } = {}) {
  const { cm, row } = currentReading();
  els.resCm.textContent = formatCm(cm);
  els.resSize.textContent = String(row.size);
  els.resRange.textContent = `Pie ${formatRange(row)} cm`;
  els.resPreset.textContent = referenceLabel();
  els.resPreset.title = reference().note;

  // Incertidumbre de la medida: propagación de ±0,7 px por esquina de la referencia a
  // través de la homografía (crece con la distancia del pie a la referencia).
  let unc = null;
  try { unc = lengthUncertaintyCm(state.cal, state.markers.heel, state.markers.toe); } catch { unc = null; }
  const sigma = unc ? unc.sigmaCm : 0;
  if (sigma > 0) {
    els.resUnc.hidden = false;
    els.resUnc.textContent = `± ${formatCm(Math.max(0.1, sigma))} cm`;
    els.resUnc.title = 'Precisión estimada de la medida (1σ) según la perspectiva de la foto';
  } else {
    els.resUnc.hidden = true;
  }
  if (sigma > 2.5) {
    showBanner(
      els.precisionNote,
      `<strong>Medida poco fiable (± ${formatCm(sigma)} cm).</strong> El DNI está muy lejos del pie o la foto está muy escorzada. Acerca el DNI al pie o usa un <strong>folio A4</strong> (precisión ± 0,1–0,2 cm) y repite la foto.`,
    );
  } else if (sigma > 0.7) {
    showBanner(
      els.precisionNote,
      `<strong>Precisión ± ${formatCm(sigma)} cm.</strong> El DNI está lejos del pie: acércalo o usa un <strong>folio A4</strong> (precisión ± 0,1–0,2 cm).`,
    );
  } else {
    showBanner(els.precisionNote, '');
  }

  els.resConfidence.classList.remove('is-medium', 'is-manual');
  if (state.manual || !state.measure) {
    els.resConfidence.classList.add('is-manual');
    els.resConfidenceText.textContent = 'Ajuste manual de los puntos';
  } else if (state.measure.trimmed) {
    els.resConfidence.classList.add('is-medium');
    els.resConfidenceText.textContent = 'Detección automática · pierna ignorada, revisa el talón';
  } else if (state.measure.confidence === 'alta') {
    els.resConfidenceText.textContent = 'Detección automática · confianza alta';
  } else {
    els.resConfidence.classList.add('is-medium');
    els.resConfidenceText.textContent = 'Detección automática · revisa los puntos';
  }
  highlightGuideRow(row.size, { scroll });
}

function renderMeasure() {
  const { cal, rect } = state;
  hideMeasureLoupe();

  // Base cacheada: ortofoto + regla y cuadrícula (solo se redibuja la línea al arrastrar).
  const base = document.createElement('canvas');
  base.width = rect.width;
  base.height = rect.height;
  const bctx = base.getContext('2d');
  bctx.putImageData(new ImageData(rect.data, rect.width, rect.height), 0, 0);
  drawRuler(bctx, cal);
  state.baseCanvas = base;

  els.measureCanvas.width = rect.width;
  els.measureCanvas.height = rect.height;
  redrawMeasureOverlay();
  positionMarkerEls();
  updateReadout({ scroll: true });

  const cut = !state.measure && state.measureInfo && state.measureInfo.reason === 'cut';
  if (cal.mode === 'card') {
    if (state.measure && state.measure.trimmed) {
      showBanner(els.measureBanner, '<strong>Pie detectado.</strong> Se ha ignorado la pierna/tobillo que salía del talón. Revisa que «Talón» cae en el borde del pie; si no, arrástralo.', 'info');
    } else if (state.measure) {
      showBanner(els.measureBanner, '<strong>Todo automático.</strong> La tarjeta, el talón y la punta se han detectado solos. Revisa que los puntos caigan en los extremos del pie; si no, arrástralos.', 'info');
    } else if (cut) {
      showBanner(els.measureBanner, '<strong>El pie toca el borde de la foto y parece cortado.</strong> Arrastra «Talón» y «Punta» hasta los extremos reales del pie, o repite la foto con el pie completo dentro del encuadre.');
    } else {
      showBanner(els.measureBanner, '<strong>Tarjeta como escala.</strong> Arrastra «Talón» y «Punta» hasta los extremos del pie (o de la plantilla de un zapato que ya te vaya bien). La regla y la cuadrícula están en centímetros reales.', 'info');
    }
  } else if (cal.mode === 'beside') {
    if (state.measure && state.measure.trimmed) {
      showBanner(els.measureBanner, '<strong>Pie detectado junto al folio.</strong> Se ha ignorado la pierna/tobillo que salía del talón. Revisa que «Talón» cae en el borde del pie.', 'info');
    } else if (state.measure) {
      showBanner(els.measureBanner, '<strong>Pie detectado junto al folio.</strong> Revisa talón y punta; arrástralos si hace falta.', 'info');
    } else if (cut) {
      showBanner(els.measureBanner, '<strong>El pie toca el borde de la foto y parece cortado.</strong> Arrastra «Talón» y «Punta» hasta los extremos reales del pie, o repite la foto con el pie completo.');
    } else {
      showBanner(els.measureBanner, '<strong>Pie al lado del folio.</strong> Arrastra «Talón» y «Punta» hasta los extremos del pie: la ortofoto ya está a escala.', 'info');
    }
  } else if (!state.measure) {
    showBanner(els.measureBanner, '<strong>No se ha detectado el pie automáticamente.</strong> Arrastra «Talón» y «Punta» hasta los extremos del pie: el resultado se actualiza al momento.');
  } else if (state.measure.touchingEdge) {
    showBanner(els.measureBanner, '<strong>El pie llega al borde del folio.</strong> Si los dedos o el talón sobresalen, coloca el pie en diagonal, usa A3 o arrastra los puntos hasta la punta real.');
  } else {
    showBanner(els.measureBanner, null);
  }
  maybeWarnLength();
}

/** Aviso si la longitud medida es imposible para un pie: casi siempre indica que la
 * tarjeta/folio está girada 90° (escala ×1,585 o ×1,414) o que los puntos no están en el pie. */
function maybeWarnLength() {
  const { cm } = currentReading();
  if (cm > 34 || cm < 14) {
    showBanner(els.measureBanner, `<strong>La medida (${formatCm(cm)} cm) parece fuera de lo normal.</strong> Comprueba que «Talón» y «Punta» caen en los extremos del pie y que la referencia no está girada: pulsa «${state.useCard ? 'Girar 90°' : 'Girar folio 90°'}» o repite la foto desde arriba.`);
  }
}

function applyCalibration(rotate, { keepMarkers = false } = {}) {
  const ref = reference();
  const mode = placementMode();
  const opts = { mode, imgW: state.source.w, imgH: state.source.h };
  const measureWith = (cal) => {
    const rect = rectify(state.source.data, cal);
    // Segmentación automática del pie: sobre el folio, o en el suelo junto a la referencia.
    const m = cal.mode === 'on' ? measureFoot(rect, cal) : measureFloorFoot(rect, cal);
    return { rect, m };
  };
  const scoreOf = (mm) => (mm.ok ? (mm.confidence === 'alta' ? 2 : 1) + (mm.score || 0) : -1);
  let cal, rect, m;
  const aspect = Math.max(ref.widthMm, ref.heightMm) / Math.min(ref.widthMm, ref.heightMm);
  if (rotate === undefined) {
    // Orientación geométrica (perspectiva incluida). Si es dudosa o el pie no se mide con
    // ella, se prueba la otra orientación y se elige la que da una medición válida/mejor.
    const info = cardOrientationInfo(orderQuad(state.corners), state.source.w, state.source.h, aspect);
    cal = computeCalibration(state.corners, ref, { ...opts, rotate: info.rotated });
    ({ rect, m } = measureWith(cal));
    if (!m.ok || !info.confident) {
      const cal2 = computeCalibration(state.corners, ref, { ...opts, rotate: !info.rotated });
      const r2 = measureWith(cal2);
      if (r2.m.ok && (!m.ok || scoreOf(r2.m) > scoreOf(m))) { cal = cal2; rect = r2.rect; m = r2.m; }
    }
  } else {
    cal = computeCalibration(state.corners, ref, { ...opts, rotate });
    ({ rect, m } = measureWith(cal));
  }
  state.cal = cal;
  state.rect = rect;
  state.measure = m.ok ? m : null;
  state.measureInfo = m;
  state.rotateExplicit = rotate === undefined ? null : rotate;

  if (!keepMarkers) {
    if (m.ok) {
      state.markers = { heel: { x: m.heel.x, y: m.heel.y }, toe: { x: m.toe.x, y: m.toe.y } };
      state.manual = false;
    } else {
      state.markers = defaultMarkers(cal);
      state.manual = true;
    }
  } else {
    for (const key of ['heel', 'toe']) {
      state.markers[key].x = clamp(state.markers[key].x, 0, cal.outW - 1);
      state.markers[key].y = clamp(state.markers[key].y, 0, cal.outH - 1);
    }
  }
  renderMeasure();
}

function setManualAndRefresh() {
  state.manual = true;
  redrawMeasureOverlay();
  positionMarkerEls();
  updateReadout();
  maybeWarnLength();
}

function moveMarkerToEvent(e, which) {
  const cal = state.cal;
  if (!cal) return;
  const r = els.measureCanvas.getBoundingClientRect();
  if (!r.width || !r.height) return;
  const px = ((e.clientX - r.left) / r.width) * cal.outW - 0.5;
  const py = ((e.clientY - r.top) / r.height) * cal.outH - 0.5;
  if (state.straightDrag && state.dragLine) {
    // Modo recta: el punto se mueve solo a lo largo de la recta talón–punta, sin cambiar
    // su ángulo; la línea sigue siendo una recta perfecta y solo se alarga o acorta.
    const other = state.markers[which === 'heel' ? 'toe' : 'heel'];
    const { ux, uy } = state.dragLine;
    const t = (px - other.x) * ux + (py - other.y) * uy;
    const tt = Math.max(20 * cal.S, t); // 2 cm mínimo
    state.markers[which].x = clamp(other.x + ux * tt, 0, cal.outW - 1);
    state.markers[which].y = clamp(other.y + uy * tt, 0, cal.outH - 1);
  } else {
    state.markers[which].x = clamp(px, 0, cal.outW - 1);
    state.markers[which].y = clamp(py, 0, cal.outH - 1);
  }
  setManualAndRefresh();
}

/** Lupa de la pantalla de medición: muestra la ortofoto ampliada alrededor del punto que
 * se arrastra (talón o punta), con la línea de medición, para afinar en el borde del pie. */
function updateMeasureLoupe(which) {
  const cal = state.cal;
  if (!cal || !state.baseCanvas || !state.markers) return;
  const p = state.markers[which];
  const r = els.measureCanvas.getBoundingClientRect();
  const stageRect = els.measureStageWrap.getBoundingClientRect();
  if (!r.width || !r.height) return;
  const lc = els.measureLoupeCanvas;
  const lctx = lc.getContext('2d');
  // ~30 px CSS alrededor del punto, igual que la lupa de esquinas.
  const halfOrtho = Math.max(4, (15 * cal.outW) / r.width);
  lctx.imageSmoothingEnabled = true;
  lctx.fillStyle = '#0b0d0c';
  lctx.fillRect(0, 0, lc.width, lc.height);
  lctx.drawImage(state.baseCanvas, p.x - halfOrtho, p.y - halfOrtho, halfOrtho * 2, halfOrtho * 2, 0, 0, lc.width, lc.height);
  // Línea talón–punta y punto del marcador sobre la lupa.
  const other = state.markers[which === 'heel' ? 'toe' : 'heel'];
  const scale = lc.width / (halfOrtho * 2);
  const toL = (x, y) => [(x - (p.x - halfOrtho)) * scale, (y - (p.y - halfOrtho)) * scale];
  const [ox, oy] = toL(other.x, other.y);
  lctx.strokeStyle = 'rgba(255, 107, 61, 0.92)';
  lctx.lineWidth = 2;
  lctx.beginPath();
  lctx.moveTo(lc.width / 2, lc.height / 2);
  lctx.lineTo(ox, oy);
  lctx.stroke();
  lctx.fillStyle = '#ff6b3d';
  lctx.beginPath();
  lctx.arc(lc.width / 2, lc.height / 2, 3.5, 0, Math.PI * 2);
  lctx.fill();
  // Posición: encima del punto si cabe; si no, debajo; siempre dentro de la ventana.
  const hxV = r.left + ((p.x + 0.5) / cal.outW) * r.width;
  const hyV = r.top + ((p.y + 0.5) / cal.outH) * r.height;
  const R = 84;
  let lxV = clamp(hxV, R + 4, window.innerWidth - R - 4);
  let lyV = hyV - 126;
  if (lyV - R < 8) lyV = hyV + 126;
  lyV = clamp(lyV, R + 6, window.innerHeight - R - 6);
  els.measureLoupe.style.left = `${lxV - stageRect.left}px`;
  els.measureLoupe.style.top = `${lyV - stageRect.top}px`;
  els.measureLoupe.hidden = false;
}

let measureLoupeTimer = 0;
function hideMeasureLoupe() {
  els.measureLoupe.hidden = true;
}

function bindMarkerEvents(el, which) {
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    e.preventDefault();
    clearTimeout(measureLoupeTimer);
    el.setPointerCapture?.(e.pointerId);
    el.focus({ preventScroll: true });
    state.dragMarker = which;
    if (state.straightDrag) {
      const other = state.markers[which === 'heel' ? 'toe' : 'heel'];
      const cur = state.markers[which];
      const dx = cur.x - other.x, dy = cur.y - other.y;
      const len = Math.hypot(dx, dy) || 1;
      state.dragLine = { ux: dx / len, uy: dy / len };
    } else {
      state.dragLine = null;
    }
    el.classList.add('is-dragging');
    moveMarkerToEvent(e, which);
    updateMeasureLoupe(which);
  });
  el.addEventListener('pointermove', (e) => {
    if (state.dragMarker !== which) return;
    moveMarkerToEvent(e, which);
    updateMeasureLoupe(which);
  });
  const end = () => {
    if (state.dragMarker !== which) return;
    state.dragMarker = null;
    state.dragLine = null;
    el.classList.remove('is-dragging');
    hideMeasureLoupe();
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('lostpointercapture', end);
  el.addEventListener('keydown', (e) => {
    let dx = 0, dy = 0;
    if (e.key === 'ArrowLeft') dx = -1;
    else if (e.key === 'ArrowRight') dx = 1;
    else if (e.key === 'ArrowUp') dy = -1;
    else if (e.key === 'ArrowDown') dy = 1;
    else return;
    e.preventDefault();
    if (!state.cal) return;
    const step = state.cal.S * (e.shiftKey ? 5 : 1); // 1 mm (o 5 mm con Mayús)
    if (state.straightDrag) {
      const other = state.markers[which === 'heel' ? 'toe' : 'heel'];
      const cur = state.markers[which];
      const lx = cur.x - other.x, ly = cur.y - other.y;
      const len = Math.hypot(lx, ly) || 1;
      const ux = lx / len, uy = ly / len;
      const proj = (dx * ux + dy * uy) * step;
      const newLen = Math.max(20 * state.cal.S, len + proj);
      state.markers[which].x = clamp(other.x + ux * newLen, 0, state.cal.outW - 1);
      state.markers[which].y = clamp(other.y + uy * newLen, 0, state.cal.outH - 1);
    } else {
      state.markers[which].x = clamp(state.markers[which].x + dx * step, 0, state.cal.outW - 1);
      state.markers[which].y = clamp(state.markers[which].y + dy * step, 0, state.cal.outH - 1);
    }
    setManualAndRefresh();
    updateMeasureLoupe(which);
    clearTimeout(measureLoupeTimer);
    measureLoupeTimer = setTimeout(hideMeasureLoupe, 1200);
  });
}

function rotatePaper() {
  if (!state.cal || !state.source) return;
  const next = !state.cal.rotated;
  els.btnRotatePaper.disabled = true;
  nextPaint().then(() => {
    try {
      applyCalibration(next, { keepMarkers: false });
      toast(next ? 'Folio tumbado: ortofoto girada 90°' : 'Folio vertical: ortofoto sin girar');
    } finally {
      els.btnRotatePaper.disabled = false;
    }
  });
}

// ───────────────────────────── Eventos e inicio ─────────────────────────────

function bindEvents() {
  document.querySelectorAll('[data-action="home"]').forEach((b) => b.addEventListener('click', () => goHome()));

  bindRadioArrows(els.presetGroup);
  bindRadioArrows(els.orientGroup);
  bindRadioArrows(els.modeGroup);
  bindRadioArrows(els.placementGroup);

  // Referencia (folio o tarjeta/DNI) y colocación del pie
  els.modeGroup.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-use-card]');
    if (!btn) return;
    const v = btn.dataset.useCard === 'true';
    if (v === state.useCard) return;
    state.useCard = v;
    storePrefs();
    syncReferenceUI();
  });
  els.placementGroup.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-beside]');
    if (!btn) return;
    const v = btn.dataset.beside === 'true';
    if (v === state.beside) return;
    state.beside = v;
    storePrefs();
    syncReferenceUI();
  });

  // Papel
  els.presetGroup.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-preset]');
    if (!btn) return;
    const id = btn.dataset.preset;
    if (!PAPER_PRESETS[id] || id === state.presetId) return;
    state.presetId = id;
    storePrefs();
    syncReferenceUI();
    if (state.cam.stream) startCamera();
  });

  // Guía
  els.btnGuide.addEventListener('click', openGuideDialog);
  els.btnCloseGuide.addEventListener('click', () => els.guideDialog.close());
  els.guideDialog.addEventListener('click', (e) => { if (e.target === els.guideDialog) els.guideDialog.close(); });

  // Zapato que ya va bien
  els.btnShoe.addEventListener('click', openShoeDialog);
  els.btnCloseShoe.addEventListener('click', () => els.shoeDialog.close());
  els.shoeDialog.addEventListener('click', (e) => { if (e.target === els.shoeDialog) els.shoeDialog.close(); });
  els.shoeGrid.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-size]');
    if (btn) selectShoeSize(Number(btn.dataset.size));
  });

  // Inicio / archivo
  els.btnCamera.addEventListener('click', () => showScreen('camera'));
  els.btnUploadHome.addEventListener('click', () => els.fileInput.click());
  els.btnUploadCam.addEventListener('click', () => els.fileInput.click());
  els.btnUploadErr.addEventListener('click', () => els.fileInput.click());
  els.fileInput.addEventListener('change', () => {
    const f = els.fileInput.files?.[0];
    els.fileInput.value = '';
    if (f) loadFile(f);
  });

  // Cámara
  els.btnCloseCam.addEventListener('click', () => goHome({ replace: state.screen === 'camera' }));
  els.btnShutter.addEventListener('click', captureFromVideo);
  els.btnFlip.addEventListener('click', flipCamera);
  els.btnTorch.addEventListener('click', toggleTorch);
  els.btnCamRetry.addEventListener('click', () => startCamera());
  els.btnCamBack.addEventListener('click', () => showScreen('home', { replace: true }));

  // Ajustar folio
  els.btnAdjustBack.addEventListener('click', () => showScreen('camera'));
  els.btnRedetect.addEventListener('click', redetectPaper);
  els.btnProcess.addEventListener('click', processPaper);
  els.orientGroup.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-rotate]');
    if (!btn) return;
    state.rotateExplicit = btn.dataset.rotate === 'true';
    syncAdjustUI();
  });

  // Medir
  els.btnMeasureBack.addEventListener('click', () => enterAdjust({ autoDetect: false }));
  els.btnRestart.addEventListener('click', () => showScreen('camera'));
  els.btnRotatePaper.addEventListener('click', rotatePaper);
  els.btnStraight.addEventListener('click', () => {
    state.straightDrag = !state.straightDrag;
    els.btnStraight.setAttribute('aria-pressed', String(state.straightDrag));
    toast(state.straightDrag
      ? 'Ampliar en recta: arrastra Talón o Punta para alargar o acortar la línea sin cambiar su ángulo'
      : 'Arrastre libre de los puntos');
  });
  bindMarkerEvents(els.handleHeel, 'heel');
  bindMarkerEvents(els.handleToe, 'toe');

  window.addEventListener('popstate', (e) => {
    const name = e.state?.screen || 'home';
    showScreen(name, { push: false });
  });
}

function init() {
  loadStoredPrefs();
  syncReferenceUI();
  els.guideNote.textContent = `${state.guide.label}`;
  buildGuideTable(els.guideTable, null);
  buildGuideTable(els.guideDialogTable, null);
  buildShoeGrid();
  bindEvents();
  try { history.replaceState({ screen: 'home' }, ''); } catch { /* sin historial */ }

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }
}

init();
