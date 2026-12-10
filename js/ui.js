/* The DOM side: the story cards under the stage, the fleet summary, the event feed and the selected
   vehicle's card (live PIDs, the AI's evidence and forecast, the eSIM's profiles). Everything is
   read from the simulation's live state; nothing here invents a number. */

import { CARRIERS, DISTRICTS, RSRP_USABLE, EDITION, CURRENCY } from './sim/city.js';
import { COMPONENTS } from './sim/ai.js';
import { FAULTS, FAULT_TYPES } from './sim/obd.js';
import { LEVEL_COLOR } from './scene/fleetscene.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export const clock = (s) => { s = Math.max(0, Math.floor(s)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = s % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0'); };
const pct = (x, d = 1) => (x * 100).toFixed(d) + '%';
const money = (usd) => `${CURRENCY.sym}${(usd * CURRENCY.k).toFixed(2)}`;
const ms = (x) => x == null ? '–' : x >= 1000 ? (x / 1000).toFixed(1) + ' s' : Math.round(x) + ' ms';
const HOME = CARRIERS[0].name;
const SPARK = EDITION === 'etisalat' ? '#3b3e48' : '#5fb4ff';
const bar = (label, frac, color, value) => `<div><span>${label}</span><span class="t"><i style="width:${Math.max(0, Math.min(100, frac * 100)).toFixed(1)}%;background:${color}"></i></span><span class="v">${value}</span></div>`;

export const LENS_TEXT = {
  health: ['Vehicle health', `<p>Every vehicle stands on its <b>AI risk</b>: the taller the column, the closer it comes to you. The AI learns what a healthy engine reads at each operating point, and each vehicle's own normal, then watches for drift in four systems: charging, cooling, ignition and fuel trim.</p>
    <p>It flags a fault, forecasts when the ECU's limit will be hit, and sends the vehicle to a depot <b>before</b> the trouble code sets. The dashed line is its route.</p>`],
  network: ['eSIM network', `<p>Every modem scans all three networks and reports in. The coloured ground is the <b>coverage map the fleet learned</b> from those scans: the best carrier per 250 m cell. ${EDITION === 'etisalat' ? 'Grey' : 'Red'} cells are dead for all three. Masts are cell sites.</p>
    <p>Vehicles show their active eSIM profile. When the learned map says the road ahead goes dark on a carrier, the fleet's eIM <b>switches profile before the drop</b>. It also leaves the pricey roaming profile once a cheaper one is solid.</p>
    <p>Orange rings mark <b>congested cells</b> (an event, a shift change). Vehicles the AI has flagged ride a <b>priority network slice</b> on ${HOME}, so their alert data doesn't queue there. The domes over the depots are <b>private 5G</b>, where each vehicle unloads its full trip log at no cellular cost.</p>`],
  data: ['Data flow', `<p>Column height is each vehicle's live uplink rate. A healthy vehicle sends a <b>sparse heartbeat</b>. The AI's watch and alert levels raise the rate for the implicated PIDs only, and a trouble code sends a freeze frame.</p>
    <p>With no signal, data waits in a store-and-forward buffer and flushes on reconnect (the blue packets). Each packet flies to a site of the carrier it actually went out on.</p>`],
};

export function legendHtml(lens) {
  if (lens === 'network') return CARRIERS.map((c) => `<i style="background:${c.color}"></i>${EDITION === 'etisalat' ? c.name : c.id + ' ' + c.role}`).join('') + '<i style="background:#fff"></i>switching<i style="background:#64748b"></i>no service<i style="background:var(--congest)"></i>congested cell<i style="background:var(--slice)"></i>priority slice';
  if (lens === 'data') return '<i style="background:#5eead4"></i>heartbeat<i style="background:#fbbf24"></i>watch<i style="background:#fb7185"></i>alert<i style="background:#60a5fa"></i>buffer flush';
  return `<i style="background:${LEVEL_COLOR.ok}"></i>healthy<i style="background:${LEVEL_COLOR.watch}"></i>watch<i style="background:${LEVEL_COLOR.alert}"></i>alert<i style="background:${LEVEL_COLOR.service}"></i>in service`;
}

export function renderStory(s) {
  const caught = s.faults ? `${s.flagged} of ${s.faults}` : '–';
  $('k-caught').textContent = caught;
  $('k-caught-vs').innerHTML = s.faults
    ? `<b>${s.prevented}</b> fixed before any DTC · <b>${s.missed}</b> missed · diagnosis right <b>${s.correct}/${s.flagged || 0}</b>${s.leadAvg != null ? ` · warning <b>${s.leadAvg.toFixed(1)} min</b> ahead of the DTC (avg of ${s.leadN})` : ''} · false alarms <b>${s.falseAlarms}</b>`
    : 'The first fault is injected about 45 sim-seconds in.';
  $('k-up').textContent = pct(s.uptime);
  $('k-up-bars').innerHTML = bar('Smart eSIM', s.uptime, 'var(--ok)', pct(s.uptime)) + bar('Single carrier', s.singleUptime, '#64748b', pct(s.singleUptime));
  $('k-mb').textContent = `${s.mbMonth.toFixed(1)} MB`;
  const mx = Math.max(s.naiveMbMonth, 1e-6);
  $('k-mb-bars').innerHTML = bar('Adaptive', s.mbMonth / mx, 'var(--ok)', money(s.costMonth)) + bar('Always-on 1 Hz', 1, '#64748b', money(s.naiveCostMonth))
    + `<div style="grid-template-columns:1fr"><span>${pct(s.saved, 0)} less data than streaming every PID each second; cost uses illustrative per-MB rates</span></div>`;
  const t = s.telco;
  $('k-lat').textContent = t.n ? ms(t.p95) : '–';
  const lm = Math.max(t.p95 || 0, t.p95be || 0, 1);
  $('k-lat-bars').innerHTML = t.n ? bar('Priority slice', (t.p95 || 0) / lm, 'var(--slice)', ms(t.p95)) + bar('Best effort', (t.p95be || 0) / lm, 'var(--neutral-data)', ms(t.p95be)) : '';
  $('k-lat-vs').innerHTML = t.n
    ? `p95 over the last <b>${t.n}</b> alert and freeze-frame packets, <b>${t.sliced}</b> on the slice, <b>${t.congestedPk}</b> from congested cells. Over 1 s: <b>${t.over1}</b> vs <b>${t.over1be}</b> best effort. Latency model illustrative.`
    : 'Starts with the first AI alert: flagged vehicles get a priority slice.';
  const tot = s.switches.predictive + s.switches.reactive + s.switches.cost + s.switches.slice;
  $('k-sw').textContent = String(tot);
  $('k-sw-vs').innerHTML = `<b>${s.switches.predictive}</b> predictive · <b>${s.switches.reactive}</b> fallback · <b>${s.switches.cost}</b> cost-saving · <b>${s.switches.slice}</b> to the slice<br>Coverage learned on <b>${pct(s.cells / Math.max(1, s.cellsTotal), 0)}</b> of road cells from ${s.reports.toLocaleString('en-US')} modem scans`;
}

export function renderFleetNow(s) {
  $('fleet-now').innerHTML = `
    <div><dt>On jobs</dt><dd class="big">${s.onJob}<span class="muted" style="font-size:13px;font-weight:400"> / ${s.n}</span></dd></div>
    <div><dt>To depot · in service</dt><dd class="big">${s.toDepot} · ${s.inService}</dd></div>
    <div><dt>Risk</dt><dd><span class="dot" style="background:${LEVEL_COLOR.ok}"></span>${s.levels.ok} <span class="dot" style="background:${LEVEL_COLOR.watch};margin-left:6px"></span>${s.levels.watch} <span class="dot" style="background:${LEVEL_COLOR.alert};margin-left:6px"></span>${s.levels.alert}</dd></div>
    <div><dt>Active profile</dt><dd>${CARRIERS.map((c, i) => `<span class="dot" style="background:${c.color};margin-left:${i ? 6 : 0}px"></span>${s.onCarrier[i]}`).join(' ')}</dd></div>
    <div><dt>Queued offline</dt><dd>${s.bufferKB.toFixed(1)} KB</dd></div>
    <div><dt>Priority slice · congested cells</dt><dd><span class="dot" style="background:var(--slice)"></span>${s.sliceOn} · <span class="dot" style="background:var(--congest)"></span>${s.telco.congestedNow}</dd></div>
    <div><dt>Depot private 5G</dt><dd>${s.telco.p5gMB.toFixed(1)} MB · ${s.telco.p5gVisits} visits</dd></div>
    <div><dt>Sim time</dt><dd>${clock(s.simT)}</dd></div>`;
}

let feedFilter = 'all';
const feedItems = [];
export function setupFeed(onPick) {
  for (const b of document.querySelectorAll('#feed-filter button')) b.onclick = () => {
    feedFilter = b.dataset.f;
    for (const x of document.querySelectorAll('#feed-filter button')) x.setAttribute('aria-pressed', String(x === b));
    redrawFeed();
  };
  $('feed').onclick = (e) => { const li = e.target.closest('li'); if (li && +li.dataset.v >= 0) onPick(+li.dataset.v); };
}
const NET = new Set(['esim', 'congest', 'p5g']);
const passes = (e) => feedFilter === 'all' || (feedFilter === 'net' ? NET.has(e.kind) : feedFilter === 'agent' ? e.kind === 'agent' : !NET.has(e.kind) && e.kind !== 'agent');
function li(e, t0) { return `<li data-k="${e.kind}" data-v="${e.v}"><span class="t">${clock(e.t - t0)}</span>${esc(e.text)}</li>`; }
let feedT0 = 0;
export function addFeed(e, t0) {
  feedT0 = t0;
  feedItems.unshift(e); if (feedItems.length > 120) feedItems.pop();
  if (!passes(e)) return;
  const ul = $('feed');
  ul.insertAdjacentHTML('afterbegin', li(e, t0));
  while (ul.children.length > 60) ul.lastElementChild.remove();
}
function redrawFeed() { $('feed').innerHTML = feedItems.filter(passes).slice(0, 60).map((e) => li(e, feedT0)).join(''); }

function nearestDistrict(v) {
  let best = null, bd = 1e9;
  for (const d of DISTRICTS) { const x = Math.hypot(d.x - v.x, d.y - v.y); if (x < bd) { bd = x; best = d; } }
  return best.name.charAt(0) + best.name.slice(1).toLowerCase();
}

function spark(canvas, data, color, ref) {
  const dpr = devicePixelRatio || 1, w = canvas.clientWidth * dpr, h = canvas.clientHeight * dpr;
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const g = canvas.getContext('2d');
  g.clearRect(0, 0, w, h);
  if (data.length < 2) return;
  let lo = Math.min(...data), hi = Math.max(...data);
  if (ref != null) { lo = Math.min(lo, ref); hi = Math.max(hi, ref); }
  const pad = (hi - lo) * 0.15 || 0.5; lo -= pad; hi += pad;
  const Y = (v) => h - (v - lo) / (hi - lo) * h;
  if (ref != null) { g.strokeStyle = 'rgba(141,155,181,0.45)'; g.setLineDash([3 * dpr, 3 * dpr]); g.lineWidth = dpr; g.beginPath(); g.moveTo(0, Y(ref)); g.lineTo(w, Y(ref)); g.stroke(); g.setLineDash([]); }
  g.strokeStyle = color; g.lineWidth = 1.5 * dpr; g.beginPath();
  data.forEach((v, i) => { const x = i / (data.length - 1) * w; if (i) g.lineTo(x, Y(v)); else g.moveTo(x, Y(v)); });
  g.stroke();
}

let builtFor = -1;
export function renderVehicle(fleet, idx, handlers) {
  const el = $('vehicle');
  if (idx < 0) { el.hidden = true; builtFor = -1; return; }
  const v = fleet.vehicles[idx], ai = v.ai, m = v.modem, p = v.pid;
  el.hidden = false;
  if (builtFor !== idx) {
    builtFor = idx;
    el.innerHTML = `<h2><span id="vc-name"></span><button class="x" id="vc-x" type="button">Close</button></h2>
      <div class="muted" id="vc-sub" style="font-size:13px;margin:-4px 0 8px"></div>
      <div class="pids">${COMPONENTS.map((c, k) => `<div class="pid">${esc(c.what)} <b id="vc-p${k}"></b><canvas id="vc-s${k}"></canvas></div>`).join('')}
        <div class="pid">Speed · RPM <b id="vc-spd"></b></div><div class="pid">Load · STFT · fuel <b id="vc-load"></b></div></div>
      <h2>AI evidence by system</h2><div class="risk" id="vc-risk"></div><div id="vc-fc"></div>
      <h2>eSIM · EID …<span id="vc-eid"></span></h2><div class="profiles" id="vc-prof"></div>
      <div class="muted" id="vc-tx" style="font-size:12.5px;margin-top:6px"></div>
      <div class="actions"><select id="vc-ft" aria-label="Fault type">${FAULT_TYPES.map((t) => `<option value="${t}">${esc(FAULTS[t].name)}</option>`).join('')}</select>
        <button type="button" id="vc-inj" class="warn">Inject fault here</button><button type="button" id="vc-dep">Send to depot</button></div>`;
    $('vc-x').onclick = () => handlers.select(-1);
    $('vc-inj').onclick = () => handlers.inject(idx, $('vc-ft').value);
    $('vc-dep').onclick = () => handlers.depot(idx);
  }
  const lvl = v.mission === 'service' ? 'service' : ai.level;
  $('vc-name').innerHTML = `<span class="dot" style="background:${LEVEL_COLOR[lvl]}"></span>${esc(v.name)} <span class="muted" style="text-transform:none;letter-spacing:0">${v.kind} · ${Math.round(v.odo).toLocaleString('en-US')} km</span>`;
  const mission = v.mission === 'job' ? 'on jobs' : v.mission === 'to-depot' ? `heading to ${v.depot.name}` : `in service at ${v.depot?.name}`;
  $('vc-sub').textContent = `${nearestDistrict(v)} · ${mission}${v.dtcs.length ? ' · DTC ' + v.dtcs.join(', ') : ' · no DTCs'}`;
  COMPONENTS.forEach((c, k) => {
    const val = p[c.pid];
    $('vc-p' + k).innerHTML = `${val.toFixed(c.digits)} <span class="muted" style="font-weight:400;font-size:12px">${c.unit} · expect ${ai.exp[k].toFixed(c.digits)}</span>`;
    spark($('vc-s' + k), ai.hist[k], ai.comp[k] > 0.3 ? LEVEL_COLOR.alert : ai.comp[k] > 0 ? LEVEL_COLOR.watch : SPARK, ai.exp[k]);
  });
  $('vc-spd').textContent = `${Math.round(p.speed)} km/h · ${Math.round(p.rpm)} rpm`;
  $('vc-load').textContent = `${Math.round(p.load)}% · ${p.stft >= 0 ? '+' : ''}${p.stft.toFixed(1)}% · ${Math.round(p.fuel)}%`;
  $('vc-risk').innerHTML = COMPONENTS.map((c, k) => {
    const s = ai.comp[k];
    return `<span>${esc(c.label)}</span><span class="t"><i style="width:${(s * 100).toFixed(0)}%;background:${s > 0.6 ? LEVEL_COLOR.alert : s > 0.25 ? LEVEL_COLOR.watch : LEVEL_COLOR.ok}"></i></span><span class="v">${ai.z[k] >= 0 ? '+' : ''}${ai.z[k].toFixed(1)}σ</span>`;
  }).join('') + `<span><b>Risk</b></span><span class="t"><i style="width:${ai.risk.toFixed(0)}%;background:${LEVEL_COLOR[ai.level]}"></i></span><span class="v"><b>${Math.round(ai.risk)}</b></span>`;
  let fc;
  if (v.mission === 'service') fc = `<div class="forecast ok">In service. The technician has the AI's diagnosis and the freeze frame, so the job starts from the part, not from a code scan.</div>`;
  else if (ai.cause >= 0) {
    const c = COMPONENTS[ai.cause];
    const eta = ai.eta == null ? 'No steady trend toward the limit yet.' : ai.eta < 1 ? `At the ECU limit (${c.limit} ${c.unit}) now.` : `At this trend, ${esc(c.what)} reaches the ECU limit (${c.limit} ${c.unit}) in <b>~${Math.round(ai.eta)} min</b>.`;
    fc = `<div class="forecast"><b>${esc(c.label)}</b>: ${esc(c.what)} is ${ai.z[ai.cause] >= 0 ? '+' : ''}${ai.z[ai.cause].toFixed(1)}σ from this vehicle's normal. ${eta}${v.mission === 'to-depot' ? ` Routed to ${esc(v.depot.name)}.` : ''}</div>`;
  } else fc = `<div class="forecast ok">All four systems are within this vehicle's normal.</div>`;
  $('vc-fc').innerHTML = fc;
  $('vc-eid').textContent = m.eidTail;
  $('vc-prof').innerHTML = CARRIERS.map((c, i) => {
    const r = m.rsrp[i], q = Math.max(0, Math.min(1, (r + 125) / 50));
    const on = i === m.active;
    const st = on ? (m.state === 'switching' ? 'enabling' : m.up ? 'enabled' : 'no signal') : 'disabled';
    return `<div class="${on ? 'on' : ''}"><span class="dot" style="background:${c.color}"></span><span>${c.name} <span class="muted">${st}</span></span><span class="t"><i style="width:${(q * 100).toFixed(0)}%;background:${r >= RSRP_USABLE ? c.color : '#64748b'}"></i></span><span class="v">${Math.round(r)} dBm</span></div>`;
  }).join('');
  const sent = (m.bytes[0] + m.bytes[1] + m.bytes[2]) / 1000;
  const mode = v.mission === 'service' ? 'parked' : ai.level === 'alert' ? 'alert stream, 1 Hz on the implicated PIDs' : ai.level === 'watch' ? 'watch, every 5 s on the implicated PIDs' : 'heartbeat every 60 s, GPS every 10 s';
  $('vc-tx').innerHTML = `Telemetry: ${mode}. Sent ${sent.toFixed(1)} KB (always-on would be ${(m.naiveBytes / 1000).toFixed(0)} KB). Switches ${m.switches.predictive}/${m.switches.reactive}/${m.switches.cost}/${m.switches.slice} (pred/fallback/cost/slice) · ${v.slice ? (m.active === 0 ? '<b style="color:var(--slice)">priority slice</b>' : `priority slice pending (on ${esc(CARRIERS[m.active].name)})`) : 'best effort'}${m.buffer ? ` · <b>${(m.buffer / 1000).toFixed(1)} KB queued</b>` : ''}.`;
}
