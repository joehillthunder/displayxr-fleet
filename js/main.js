// Smart Fleet 3D: OBD-II telematics over multi-profile eSIM (concept demo). App shell.
//
// One three.js renderer on one persistent <canvas> for the life of the page. In the DisplayXR
// Browser on a 3D display the canvas is an inline-3D window: the runtime owns the eyes (a display
// rig, 0.12 m tall), each frame draws once per eye into its half of the double-width buffer, and
// the page moves the CONTENT, never a camera. Anywhere else it renders a 2D preview with a little
// mouse parallax. The render/XR plumbing follows displayxr-datarobot / displayxr-flight-lines,
// which are panel-verified.
//
// Flow: build the fleet (js/sim/*) -> warm-up run so the AI's models and the coverage map start
// trained -> step the sim in real time x speed -> the city scene (js/scene/fleetscene.js) and the
// panel (js/ui.js) read its live state.

import * as THREE from 'three';
import { createInline3D } from '@displayxr/inline3d';
import { EyeCamera, EdgeFeather, DepthCursor, raycastHitTest } from '@displayxr/inline3d/three';
import { Fleet } from './sim/fleet.js';
import { COMPONENTS } from './sim/ai.js';
import { CARRIERS, EDITION } from './sim/city.js';
import { FleetScene } from './scene/fleetscene.js';
import { loadModels } from './scene/models.js';
import { LENS_TEXT, legendHtml, renderStory, renderFleetNow, setupFeed, addFeed, renderVehicle, clock } from './ui.js';

const VIRTUAL_DISPLAY_HEIGHT = 0.12;
const LENSES = ['health', 'network', 'data'];
const WARMUP_S = 900;

const $ = (id) => document.getElementById(id);
const canvas = $('stage');
const cover = $('cover');
const statusEl = $('status');
const hoverEl = $('hover');
const params = new URLSearchParams(location.search);
document.body.dataset.brand = EDITION;
if (EDITION === 'generic') document.title = 'Smart Fleet 3D: OBD-II telematics over eSIM (DisplayXR concept)';

// ---- renderer --------------------------------------------------------------------------------
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
renderer.setClearColor(0x000000, 1);
renderer.setPixelRatio(1);              // getViewport() is in buffer pixels
renderer.autoClear = false;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
scene.add(new THREE.HemisphereLight(0xdfeaff, 0x1a2333, 1.6));
const sun = new THREE.DirectionalLight(0xffffff, 2.0);
sun.position.set(0.3, 0.8, 1);
scene.add(sun);
const root = new THREE.Group();
scene.add(root);
const zoomG = new THREE.Group();   // wheel / pinch zoom
root.add(zoomG);

const eye = new EyeCamera(THREE);
const feather = new EdgeFeather(THREE, { px: 24 });
const monoCam = new THREE.PerspectiveCamera(40, 16 / 9, 0.005, 10);
const monoDist = VIRTUAL_DISPLAY_HEIGHT / 2 / Math.tan(THREE.MathUtils.degToRad(20));
monoCam.position.set(0, 0, monoDist);

// ---- state -----------------------------------------------------------------------------------
const seed = Number.parseInt(params.get('seed') || '7', 10) || 7;
const fleet = new Fleet(seed);
let city = null;               // FleetScene, built after the warm-up
const st = {
  lens: LENSES.includes(params.get('lens')) ? params.get('lens') : 'health',
  speed: [1, 5, 20, 60].includes(+params.get('speed')) ? +params.get('speed') : 20,
  paused: params.has('paused'),
  sway: !params.has('nosway'),
  selected: -1,
};
let simAcc = 0;

// ---- picking ---------------------------------------------------------------------------------
// One camera at the midpoint between the eyes, never an eye camera.
const pickCam = new THREE.PerspectiveCamera();
pickCam.matrixAutoUpdate = false;
let havePickCam = false;
const _a = new THREE.Matrix4(), _b = new THREE.Matrix4(), _pa = new THREE.Vector3(), _pb = new THREE.Vector3();
function setPickCam(eyes) {
  _a.fromArray(eyes[0].xf); _b.fromArray(eyes[eyes.length - 1].xf);
  _pa.setFromMatrixPosition(_a).add(_pb.setFromMatrixPosition(_b)).multiplyScalar(0.5);
  _a.setPosition(_pa);
  pickCam.matrixWorld.copy(_a);
  pickCam.matrixWorldInverse.copy(_a).invert();
  pickCam.projectionMatrix.fromArray(eyes[0].proj);
  pickCam.projectionMatrixInverse.copy(pickCam.projectionMatrix).invert();
  havePickCam = true;
}
const camera = () => (sbs ? (havePickCam ? pickCam : null) : monoCam);
const raycaster = new THREE.Raycaster();
function pick(ndc) {
  const cam = camera();
  if (!cam || !city) return null;
  raycaster.setFromCamera(ndc, cam);
  return raycaster.intersectObjects(city.pickables, false)[0] || null;
}
const cursorTargets = [];

// ---- controls ----------------------------------------------------------------------------------
function setLens(name) {
  st.lens = name;
  for (const n of LENSES) $('l-' + n).setAttribute('aria-pressed', String(n === name));
  for (const b of document.querySelectorAll('#fill-bar [data-lens]')) b.setAttribute('aria-pressed', String(b.dataset.lens === name));
  $('lens-h').textContent = LENS_TEXT[name][0];
  $('lens-text').innerHTML = LENS_TEXT[name][1];
  $('legend').innerHTML = legendHtml(name);
  city?.setLens(name);
}
function setSpeed(x) {
  st.speed = x;
  for (const b of document.querySelectorAll('#speeds button')) b.setAttribute('aria-pressed', String(+b.dataset.speed === x));
}
function setPaused(on) { st.paused = on; $('pause').setAttribute('aria-pressed', String(on)); $('pause').firstChild.textContent = on ? 'Resume ' : 'Pause '; }
function setSway(on) { st.sway = on; $('sway').setAttribute('aria-pressed', String(on)); }
function setFill(on) { document.body.classList.toggle('fill', on); $('fill').setAttribute('aria-pressed', String(on)); }
function select(i) {
  st.selected = i;
  city?.select(i);
  renderVehicle(fleet, i, handlers);
}
function inject(i, type) {
  const v = i >= 0 ? fleet.vehicles[i] : null;
  const pool = fleet.vehicles.filter((x) => !x.fault && x.mission === 'job');
  const target = v && !v.fault && v.mission === 'job' ? v : pool[Math.floor(Math.random() * pool.length)];
  if (!target) { setStatus('Every vehicle already has a fault or is at a depot.', 'warn'); return; }
  // A presenter's fault develops about twice as fast as a scheduled one.
  fleet.injectFault(target, type, 1 / 420);
  fleet.log({ kind: 'inject', v: target.idx, sev: 0, text: `Presenter injected a ${target.fault.type} fault on ${target.name}. The AI isn't told; watch it find it from the PIDs.` });
  if (st.selected < 0 || i < 0) select(target.idx);
}
const handlers = { select, inject, depot: (i) => { const v = fleet.vehicles[i]; fleet.dispatch(v, 'Sent by the dispatcher.'); renderVehicle(fleet, i, handlers); } };

for (const n of LENSES) $('l-' + n).onclick = () => setLens(n);
for (const b of document.querySelectorAll('#fill-bar [data-lens]')) b.onclick = () => setLens(b.dataset.lens);
for (const b of document.querySelectorAll('#speeds button')) b.onclick = () => setSpeed(+b.dataset.speed);
$('pause').onclick = () => setPaused(!st.paused);
$('inject').onclick = () => inject(st.selected);
$('depth').oninput = (e) => { root.scale.z = +e.target.value; };
$('sway').onclick = () => setSway(!st.sway);
$('fill').onclick = () => setFill(!document.body.classList.contains('fill'));
$('exit-fill').onclick = () => setFill(false);
if (params.has('fill')) setFill(true);
addEventListener('keydown', (e) => {
  if (e.target.closest?.('select, input')) return;
  if (e.key >= '1' && e.key <= '3') setLens(LENSES[+e.key - 1]);
  else if (e.key === 'f' || e.key === 'F') setFill(!document.body.classList.contains('fill'));
  else if (e.key === 's' || e.key === 'S') setSway(!st.sway);
  else if (e.key === 'i' || e.key === 'I') inject(st.selected);
  else if (e.key === ' ') { e.preventDefault(); setPaused(!st.paused); }
  else if (e.key === 'Escape') { if (document.body.classList.contains('fill')) setFill(false); else select(-1); }
});
setupFeed((i) => select(i));

// ---- pointer: drag to turn, hover to read, click to pick, pinch / wheel to zoom ----------------------
const pointers = new Map();
let dragged = false, hoverNdc = null, downX = 0, downY = 0, pinch0 = 0, zoom0 = 1;
const st2 = { zoom: 1, zoomTarget: 1 };
const ZOOM_MIN = 0.7, ZOOM_MAX = 1.9;
const ndcOf = (e) => { const r = canvas.getBoundingClientRect(); return new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1); };
const spread = () => { const [a, b] = [...pointers.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
canvas.addEventListener('pointerdown', (e) => {
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size === 1) { dragged = false; downX = e.clientX; downY = e.clientY; }
  if (pointers.size === 2) { dragged = true; pinch0 = spread(); zoom0 = st2.zoomTarget; }
});
canvas.addEventListener('pointermove', (e) => {
  if (e.pointerType === 'mouse') hoverNdc = ndcOf(e);
  const p = pointers.get(e.pointerId);
  if (!p) return;
  const slop = e.pointerType === 'mouse' ? 4 : 10;
  if (!dragged && Math.hypot(e.clientX - downX, e.clientY - downY) > slop) { dragged = true; canvas.classList.add('dragging'); }
  if (pointers.size === 1 && dragged && city) city.userYaw += (e.clientX - p.x) * 0.004;
  p.x = e.clientX; p.y = e.clientY;
  if (pointers.size === 2 && pinch0 > 0) st2.zoomTarget = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom0 * spread() / pinch0));
});
function endPointer(e) {
  const had = pointers.delete(e.pointerId);
  if (pointers.size < 2) pinch0 = 0;
  if (pointers.size) return;
  canvas.classList.remove('dragging');
  if (!had || dragged) return;
  const ndc = ndcOf(e);
  if (e.pointerType !== 'mouse') hoverNdc = ndc;   // a tap is a sticky hover
  const hit = pick(ndc);
  select(hit ? hit.object.userData.idx : -1);
}
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', (e) => { pointers.delete(e.pointerId); pinch0 = 0; if (!pointers.size) canvas.classList.remove('dragging'); });
canvas.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') hoverNdc = null; });
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  st2.zoomTarget = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, st2.zoomTarget * Math.exp(-e.deltaY * 0.0012)));
}, { passive: false });

// 2D only: a little parallax so depth reads on a flat screen (mouse on a desktop, tilt on a tablet).
const parallax = { x: 0, y: 0, tx: 0, ty: 0 };
addEventListener('pointermove', (e) => {
  if (e.pointerType !== 'mouse') return;
  parallax.tx = (e.clientX / innerWidth - 0.5) * 0.03;
  parallax.ty = (e.clientY / innerHeight - 0.5) * -0.018;
});
let tilt0 = null;
addEventListener('deviceorientation', (e) => {
  if (e.beta == null || e.gamma == null) return;
  const ang = (screen.orientation?.angle ?? window.orientation ?? 0) | 0;
  let x = e.gamma, y = e.beta;
  if (ang === 90) { x = e.beta; y = -e.gamma; } else if (ang === -90 || ang === 270) { x = -e.beta; y = e.gamma; } else if (ang === 180) { x = -e.gamma; y = -e.beta; }
  if (!tilt0) tilt0 = { x, y };
  tilt0.x += (x - tilt0.x) * 0.01; tilt0.y += (y - tilt0.y) * 0.01;
  const clampD = (v) => Math.max(-20, Math.min(20, v)) / 20;
  parallax.tx = clampD(x - tilt0.x) * 0.02;
  parallax.ty = clampD(y - tilt0.y) * 0.012;
});

function hoverText(hit) {
  if (!hit) return null;
  const v = fleet.vehicles[hit.object.userData.idx], ai = v.ai, m = v.modem;
  const sys = ai.cause >= 0 ? `${COMPONENTS[ai.cause].label}, risk ${Math.round(ai.risk)}` : `healthy, risk ${Math.round(ai.risk)}`;
  return `${v.name} · ${Math.round(v.pid.speed)} km/h · ${sys} · ${CARRIERS[m.active].id} ${Math.round(m.rsrp[m.active])} dBm${m.up ? '' : ' (offline)'}${v.slice && m.active === 0 ? ' · priority slice' : ''} · click for details`;
}

// ---- frame ---------------------------------------------------------------------------------------
let last = 0, hoverClock = 0, panelClock = 0;
function tick(dt) {
  dt = Math.min(dt, 0.1);
  if (city && !st.paused) {
    simAcc += dt * st.speed;
    let n = 0;
    while (simAcc >= 1 && n < 120) { fleet.step(); simAcc -= 1; n++; }
    if (simAcc > 5) simAcc = 0;   // a slow device drops sim time rather than spiralling
  }
  st2.zoom += (st2.zoomTarget - st2.zoom) * (1 - Math.exp(-dt * 8));
  zoomG.scale.set(st2.zoom, st2.zoom, Math.min(st2.zoom, 1.15));   // zooming in must not push content far out of the glass
  if (city) {
    city.simSpeed = st.paused ? 0 : st.speed;
    city.update(dt, st.sway ? dt : 0);
  }
  hoverClock += dt;
  if (hoverClock > 0.1) {
    hoverClock = 0;
    const hit = hoverNdc && !(pointers.size && dragged) ? pick(hoverNdc) : null;
    city?.setHovered(hit?.object || null);
    const text = hoverText(hit);
    canvas.classList.toggle('hovering', !!hit);
    hoverEl.hidden = !text;
    if (text) hoverEl.textContent = text;
  }
  panelClock += dt;
  if (city && panelClock > 0.4) {
    panelClock = 0;
    const s = fleet.stats();
    renderStory(s); renderFleetNow(s);
    if (st.selected >= 0) renderVehicle(fleet, st.selected, handlers);
    $('clock').textContent = `Sim ${clock(s.simT)} · ${st.paused ? 'paused' : st.speed + '×'}`;
  }
}

function drawEye(cam, vp) {
  renderer.setViewport(vp.x, vp.y, vp.width, vp.height);
  renderer.setScissor(vp.x, vp.y, vp.width, vp.height);
  renderer.render(scene, cam);
  feather.render(renderer, vp);
}

function drawStereo(eyes) {
  renderer.setScissorTest(true);
  renderer.setViewport(0, 0, canvas.width, canvas.height);
  renderer.setScissor(0, 0, canvas.width, canvas.height);
  renderer.clear();
  for (const e of eyes) drawEye(eye.setFromMatrices(e.proj, e.xf), e.vp);
  renderer.setScissorTest(false);
}

function drawMono() {
  const w = canvas.width, h = canvas.height;
  renderer.setScissorTest(true);
  renderer.setViewport(0, 0, w, h);
  renderer.setScissor(0, 0, w, h);
  renderer.clear();
  if (sbs) {
    monoCam.aspect = (w / 2) / h; monoCam.updateProjectionMatrix();
    drawEye(monoCam, { x: 0, y: 0, width: w / 2, height: h });
    drawEye(monoCam, { x: w / 2, y: 0, width: w / 2, height: h });
  } else {
    monoCam.aspect = w / h; monoCam.updateProjectionMatrix();
    drawEye(monoCam, { x: 0, y: 0, width: w, height: h });
  }
  renderer.setScissorTest(false);
}

let wall = null, handle = null, sbs = false, lastGood = null, cursor = null, frames = 0;

function onXRFrame(views, layer) {
  const now = performance.now();
  const dt = last ? (now - last) / 1000 : 1 / 60; last = now;
  tick(dt);
  frames++;
  // Validate BEFORE clearing: a short view list or a missing viewport replays the last good frame.
  let ok = views && views.length >= 2;
  const eyes = [];
  if (ok) {
    for (const v of views) {
      const vp = layer.getViewport(v);
      if (!vp) { ok = false; break; }
      eyes.push({ proj: Float32Array.from(v.projectionMatrix), xf: Float32Array.from(v.transform.matrix), vp: { x: vp.x, y: vp.y, width: vp.width, height: vp.height } });
    }
  }
  if (ok) {
    cursor?.update(views, { layer });
    lastGood = eyes;
    setPickCam(eyes);
    drawStereo(eyes);
  } else if (lastGood) drawStereo(lastGood);
  else drawMono();
}

function onMonoFrame(now) {
  if (sbs) return;
  requestAnimationFrame(onMonoFrame);
  const dt = last ? (now - last) / 1000 : 1 / 60; last = now;
  tick(dt);
  frames++;
  parallax.x += (parallax.tx - parallax.x) * 0.05;
  parallax.y += (parallax.ty - parallax.y) * 0.05;
  monoCam.position.set(parallax.x, parallax.y, monoDist);
  monoCam.lookAt(0, 0, 0);
  monoCam.updateMatrixWorld();
  drawMono();
}

// ---- sizing ----------------------------------------------------------------------------------------
// Inline-3D buffers are double width (left eye | right eye). Clamp to the GPU's limits and to the
// panel width, both axes by one factor, so the eye split stays at 50% of the real buffer.
const gl = renderer.getContext();
const glMax = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), gl.getParameter(gl.MAX_VIEWPORT_DIMS)[0]);
function sizeCanvas() {
  const dpr = devicePixelRatio || 1;
  let w = Math.round((canvas.clientWidth || 640) * dpr);
  let h = Math.round((canvas.clientHeight || 360) * dpr);
  const totalW = sbs ? w * 2 : w;
  const maxW = sbs ? Math.min(glMax, Math.round(screen.width * dpr)) : glMax;
  const s = Math.min(1, maxW / totalW, glMax / h);
  w = Math.floor(w * s); h = Math.floor(h * s);
  const bw = sbs ? w * 2 : w;
  if (canvas.width === bw && canvas.height === h) return;
  renderer.setSize(bw, h, false);
  if (sbs && lastGood) drawStereo(lastGood); else drawMono();
}
new ResizeObserver(sizeCanvas).observe(canvas);

function setStatus(text, kind) { statusEl.textContent = text; statusEl.dataset.kind = kind || ''; }

// ---- boot --------------------------------------------------------------------------------------------
async function boot() {
  sizeCanvas();
  setSpeed(st.speed); setPaused(st.paused);
  setLens(st.lens);

  // The 3D session starts first, so the panel weaves while the fleet warms up behind the cover.
  if (!params.has('mono')) {
    try { wall = await createInline3D({ lazy: false }); } catch (e) { console.warn('[fleet] inline-3D unavailable', e); }
  }
  let woven = null;
  if (wall?.supported) {
    sbs = true;
    sizeCanvas();
    cursor = new DepthCursor(THREE, { canvas, hitTest: raycastHitTest(THREE, cursorTargets), raysPerFrame: 3 });
    scene.add(cursor.object);
    handle = wall.addScene(canvas, onXRFrame, {
      virtualDisplayHeight: VIRTUAL_DISPLAY_HEIGHT,
      rectCover: 'auto',
      onLayerLost: () => {
        sbs = false; lastGood = null; havePickCam = false;
        if (cursor) { scene.remove(cursor.object); cursor.dispose(); cursor = null; }
        sizeCanvas(); requestAnimationFrame(onMonoFrame);
        setStatus('3D layer lost: showing 2D', 'warn');
      },
    });
    console.info('[fleet] inline-3D session live: addScene registered, waiting for the first woven frame');
    woven = handle.firstWoven.then((r) => {
      console.info(`[fleet] firstWoven woven=${r.woven} confirmed=${r.confirmed} reason=${r.reason} ms=${Math.round(r.ms)}`);
      return r;
    });
    setInterval(() => {
      const s = handle.stats?.();
      console.info(`[fleet] frames=${s?.frames ?? frames} monoFrames=${s?.monoFrames ?? 0} wovenState=${handle.wovenState ?? 'n/a'} buffer=${canvas.width}x${canvas.height}`);
    }, 5000);
  } else {
    console.info('[fleet] no inline-3D session: rendering 2D');
    requestAnimationFrame(onMonoFrame);
  }

  // Tripo models load while the fleet warms up; without them the scene keeps its procedural shapes.
  const modelsP = params.has('nomodels') ? Promise.resolve(null)
    : Promise.race([loadModels(THREE).catch((e) => { console.warn('[fleet] models unavailable', e); return null; }), new Promise((r) => setTimeout(() => r(null), 20000))]);

  // Warm-up: a quiet first quarter-hour so the AI's expectation models and the coverage map start
  // trained. Run in chunks so the cover's bar moves.
  const bar = $('cover-bar'), ctext = $('cover-text');
  const t0 = performance.now();
  for (let done = 0; done < WARMUP_S;) {
    const n = Math.min(60, WARMUP_S - done);
    for (let i = 0; i < n; i++) fleet.step();
    done += n;
    bar.style.width = (done / WARMUP_S * 100).toFixed(0) + '%';
    ctext.textContent = `Learning what healthy engines and the radio map look like… ${Math.round(done / WARMUP_S * 100)}%`;
    await new Promise((r) => setTimeout(r, 0));
  }
  fleet.preroll(0);
  console.info(`[fleet] warm-up ${WARMUP_S} sim-s in ${Math.round(performance.now() - t0)} ms; sigma ${fleet.ai.var.map((v) => Math.sqrt(v).toFixed(3)).join(' ')}; coverage reports ${fleet.coverage.reports}`);
  fleet.onEvent((e) => addFeed(e, fleet.t0));

  ctext.textContent = 'Loading the city and vehicles…';
  const models = await modelsP;
  city = new FleetScene(THREE, fleet, models);
  zoomG.add(city.group);
  cursorTargets.push(...city.pickables);
  setLens(st.lens);
  if (params.has('select')) select(Math.max(0, Math.min(fleet.vehicles.length - 1, +params.get('select'))));
  // Tests: fast-forward a number of sim-seconds right away.
  const ff = +params.get('ff') || 0;
  for (let i = 0; i < ff; i++) fleet.step();

  const r = woven ? await woven : null;
  cover.remove();
  if (r) setStatus(r.woven ? 'Glasses-free 3D on (DisplayXR). Move your head to look across the city.' : '3D window not woven: ' + r.reason, r.woven ? 'ok' : 'warn');
  else setStatus('2D preview. Open this page in the DisplayXR Browser on a 3D display for glasses-free depth.', '');

  // For automated checks.
  window.fleet = {
    st, sim: fleet, scene: city, select, setLens, inject,
    state: () => { const s = fleet.stats(); return { ready: true, edition: EDITION, telco: s.telco, lens: st.lens, sbs, simT: s.simT, faults: s.faults, flagged: s.flagged, prevented: s.prevented, missed: s.missed, falseAlarms: s.falseAlarms, uptime: +s.uptime.toFixed(4), singleUptime: +s.singleUptime.toFixed(4), saved: +s.saved.toFixed(3), switches: s.switches, selected: st.selected }; },
  };
}
boot().catch((e) => { console.error(e); setStatus('Could not start: ' + (e?.message || e), 'warn'); const t = $('cover-text'); if (t) t.textContent = 'Could not start: ' + (e?.message || e); });
