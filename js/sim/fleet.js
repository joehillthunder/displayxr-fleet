/* The fleet: 24 vehicles, the AI, the eSIM manager and the dispatcher, stepped one sim-second at a
   time. Faults are injected on a schedule (or by the presenter), develop gradually, and are found
   and acted on only through what the OBD-II port and the modem report.

   Everything shown as a result (lead times, uptime, data saved) is counted here as it happens; no
   figure on the page is hard-coded. */

import { mulberry32 } from './rng.js';
import { buildCity, route, CARRIERS } from './city.js';
import { makeVehicles, drive, engine, lookahead, setRoute, FAULTS, FAULT_TYPES } from './obd.js';
import { FleetAI, COMPONENTS } from './ai.js';
import { CoverageMap, initModem, modemStep, PAYLOAD } from './esim.js';
import { Telco } from './telco.js';

const SERVICE_S = 240;
const ALERT_HOLD_S = 12;
export const MONTH_S = 10 * 3600 * 22;       // a working month: 10 h a day, 22 days

export class Fleet {
  constructor(seed = 7) {
    this.seed = seed;
    this.rand = mulberry32(seed * 7919 + 1);
    this.city = buildCity(seed);
    this.vehicles = makeVehicles(this.city, this.rand);
    this.ai = new FleetAI();
    this.coverage = new CoverageMap();
    this.telco = new Telco(mulberry32(seed * 104729 + 17));   // its own stream, so the fleet sim is unchanged
    for (const v of this.vehicles) { this.ai.init(v); initModem(v, this.rand); v.alertT = 0; v.flagged = false; v.watched = false; v.episode = null; }
    this.simT = 0;
    this.live = false;
    this.events = [];
    this.packets = [];               // drained by the scene for packet sprites
    this.episodes = [];
    this.falseAlarms = 0;
    this.nextFaultT = 0;
    this.faultCycle = [];
    this.listeners = [];
    // Map cells that hold road: the denominator for "how much of the road network the fleet has mapped".
    this.roadCells = new Set();
    for (const e of this.city.live) {
      const A = this.city.nodes[e.a], B = this.city.nodes[e.b], n = Math.ceil(e.len / 0.05);
      for (let k = 0; k <= n; k++) this.roadCells.add(this.coverage.idx(A.x + (B.x - A.x) * k / n, A.y + (B.y - A.y) * k / n));
    }
  }

  ahead(v) { return lookahead(this.city, v); }
  onEvent(fn) { this.listeners.push(fn); }

  log(e) {
    if (!this.live) return;
    e.t = this.simT;
    this.events.push(e);
    if (this.events.length > 300) this.events.shift();
    for (const fn of this.listeners) fn(e);
  }

  /** Run without faults so the AI's expectation models and the coverage map start trained. */
  preroll(seconds) {
    for (let i = 0; i < seconds; i++) this.step();
    for (const v of this.vehicles) {
      const m = v.modem;
      m.bytes = [0, 0, 0]; m.naiveBytes = 0; m.upS = 0; m.singleUpS = 0; m.s = 0; m.switches = { predictive: 0, reactive: 0, cost: 0, slice: 0 };
      v.harsh = 0; v.idleS = 0; v.driveS = 0; v.lastUploadT = undefined;
    }
    this.telco.resetCounters();
    this.t0 = this.simT;
    this.live = true;
    this.nextFaultT = this.simT + 45;
  }

  injectFault(v, type, rate) {
    if (v.fault || v.mission !== 'job') return false;
    type = type || this.pickType();
    v.fault = { type, sev: 0, rate: rate ?? 1 / (650 + this.rand() * 500), t0: this.simT };
    v.episode = { vid: v.idx, name: v.name, type, startT: this.simT, flagT: null, cause: null, dtcT: null, dispatchT: null, repairT: null };
    this.episodes.push(v.episode);
    return true;
  }
  pickType() {
    if (!this.faultCycle.length) this.faultCycle = [...FAULT_TYPES].sort(() => this.rand() - 0.5);
    return this.faultCycle.pop();
  }

  dispatch(v, reason) {
    if (v.mission !== 'job') return;
    let best = null;
    for (const d of this.city.depots) {
      const r = route(this.city, v.to, d.node);
      const km = r.km + (this.city.edges[v.edge].len - v.s);
      if (!best || km < best.km) best = { d, r, km };
    }
    setRoute(v, best.r.nodes);
    v.mission = 'to-depot'; v.depot = best.d; v.stopT = 0;
    if (v.episode) v.episode.dispatchT = this.simT;
    const etaMin = best.km / 45 * 60;
    this.log({ kind: 'dispatch', v: v.idx, sev: 2, text: `${v.name} → ${best.d.name}: ${best.km.toFixed(1)} km by road, ~${Math.max(1, Math.round(etaMin))} min. ${reason}` });
    this.agent(v, best.d, etaMin);
  }

  /** The fleet agent's follow-up actions after a dispatch, all taken from live state. It uses the
      AI's diagnosis (never the injected fault) to pick the part. */
  agent(v, depot, etaMin) {
    let cover = null, cd = 1e9;
    for (const o of this.vehicles) {
      if (o === v || o.mission !== 'job' || o.ai.level !== 'ok') continue;
      const d = Math.hypot(o.x - v.x, o.y - v.y) + (o.kind === v.kind ? 0 : 3);
      if (d < cd) { cd = d; cover = o; }
    }
    const bay = this.vehicles.filter((o) => o.depot === depot).length;
    const cause = v.ai.cause >= 0 ? COMPONENTS[v.ai.cause].fault : null;
    const home = CARRIERS[0].name;
    const slice = !v.slice ? '' : v.modem.active === 0 ? ` Priority slice on ${home} holding until the repair.` : ` Priority slice set; the eIM moves it back to ${home} as soon as the signal there is solid.`;
    const actions = [
      `booked bay ${bay} at ${depot.name} for ~${Math.max(1, Math.round(etaMin))} min`,
      cause ? `reserved a ${FAULTS[cause].part} from depot stock` : 'booked a diagnostic slot',
      cover ? `handed ${v.name}'s open jobs to ${cover.name} (${Math.hypot(cover.x - v.x, cover.y - v.y).toFixed(1)} km away, healthy)` : 'queued its open jobs: no healthy vehicle free',
      'sent the driver the route and the customers new ETAs',
    ];
    this.log({ kind: 'agent', v: v.idx, sev: 1, text: `Fleet agent · ${v.name}: ${actions.join('; ')}.${slice}` });
  }

  step() {
    const T = ++this.simT;
    for (const e of this.telco.step(T)) {
      this.log({ kind: 'congest', v: -1, sev: 1, text: `${this.telco.names[e.site]}: ${e.cause} pushes cell load to ${Math.round(e.u * 100)}% for ~${Math.round(e.dur / 60)} min. Best-effort traffic queues here; a priority slice is not affected.` });
    }
    if (this.live && T >= this.nextFaultT) {
      const active = this.vehicles.filter((v) => v.fault).length;
      const free = this.vehicles.filter((v) => !v.fault && v.mission === 'job' && T - (v.repairedT || -1e9) > 600);
      if (active < 4 && free.length) this.injectFault(free[Math.floor(this.rand() * free.length)]);
      this.nextFaultT = T + 150 + Math.floor(this.rand() * 170);
    }
    for (const v of this.vehicles) {
      const arrived = drive(this.city, v, this.rand);
      if (arrived && v.mission === 'to-depot') {
        v.mission = 'service'; v.serviceT = SERVICE_S;
        this.log({ kind: 'service', v: v.idx, sev: 1, text: `${v.name} arrived at ${v.depot.name}. Technician pre-briefed with the AI diagnosis and freeze-frame data.` });
        if (this.live) {
          const b = this.telco.depotUpload(v, T, this.t0, PAYLOAD.naive + 40);
          this.log({ kind: 'p5g', v: v.idx, sev: 0, text: `${v.name} · ${v.depot.name} private 5G: uploaded its full 1 Hz trip log (${(b / 1e6).toFixed(1)} MB) for the AI to retrain on. No cellular data used.` });
        }
      }
      const dtc = engine(v, this.rand, T);
      const ai = this.ai.step(v, !this.live);
      const ep = v.episode;
      if (dtc) {
        const f = FAULTS[v.fault.type];
        const lead = ep && ep.flagT != null ? (T - ep.flagT) / 60 : null;
        if (ep) ep.dtcT = T;
        this.log({ kind: 'dtc', v: v.idx, sev: 3, text: `${v.name} set DTC ${dtc} (${f.dtcText}). ${lead != null ? `The AI flagged it ${lead.toFixed(1)} min earlier.` : 'The AI had not flagged it.'}` });
      }
      // AI: watch, then alert after a hold.
      if (v.mission === 'job') {
        if (ai.level !== 'ok' && !v.watched && ai.cause >= 0) {
          v.watched = true;
          const c = COMPONENTS[ai.cause], k = ai.cause;
          this.log({ kind: 'watch', v: v.idx, sev: 1, text: `${v.name} · watching ${c.what}: ${v.pid[c.pid].toFixed(c.digits)} ${c.unit} vs ${ai.exp[k].toFixed(c.digits)} expected (z ${ai.z[k] >= 0 ? '+' : ''}${ai.z[k].toFixed(1)}). Telemetry raised for these PIDs only.` });
        }
        v.alertT = ai.level === 'alert' ? v.alertT + 1 : 0;
        if (v.alertT === ALERT_HOLD_S && !v.flagged) {
          v.flagged = true;
          const c = COMPONENTS[ai.cause];
          if (ep) { ep.flagT = T; ep.cause = c.fault; } else this.falseAlarms++;
          v.slice = true;
          const eta = ai.eta != null ? (ai.eta < 1 ? ' DTC threshold imminent.' : ` Forecast: ${c.what} reaches ${c.limit} ${c.unit} in ~${Math.round(ai.eta)} min.`) : '';
          this.log({ kind: 'ai', v: v.idx, sev: 2, text: `${v.name} · ${c.label}, risk ${Math.round(ai.risk)}: ${c.what} ${v.pid[c.pid].toFixed(c.digits)} ${c.unit} vs ${ai.exp[ai.cause].toFixed(c.digits)} expected.${eta}` });
        }
        if (v.flagged && this.live && (ai.risk >= 85 || (ai.eta != null && ai.eta < 30))) {
          const c = COMPONENTS[ai.cause];
          this.dispatch(v, `Predicted ${c.label.toLowerCase()} failure${ai.eta != null ? ` within ~${Math.max(1, Math.round(ai.eta))} min` : ''}.`);
        }
      }
      if (v.serviceT > 0 && --v.serviceT === 0) this.repair(v);

      // Telemetry the vehicle wants to send this second.
      const send = [];
      if ((T + v.idx) % 10 === 0) send.push('gps');
      if ((T + v.idx * 7) % 60 === 0) send.push('heartbeat');
      if (v.mission !== 'service') {
        if (ai.level === 'watch' && (T + v.idx) % 5 === 0) send.push('watch');
        if (ai.level === 'alert') send.push('alert');
      }
      if (dtc) send.push('freeze');
      const mev = modemStep(this, v, send, this.rand, T);
      if (this.live) this.telco.measure(v, send);
      for (const e of mev) {
        if (e.kind === 'packet') { if (this.live) this.packets.push({ v: v.idx, c: v.modem.active, type: e.type }); continue; }
        const word = { predictive: 'Predictive switch', reactive: 'Fallback switch', cost: 'Cost switch', slice: 'Slice switch' }[e.why];
        this.log({ kind: 'esim', v: v.idx, sev: e.why === 'reactive' ? 1 : 0, why: e.why, text: `${v.name} · ${word} ${CARRIERS[e.from].id} → ${CARRIERS[e.to].id} (${e.detail}). eIM enabled the profile over the air.` });
      }
    }
    if (this.packets.length > 400) this.packets.splice(0, this.packets.length - 400);
  }

  repair(v) {
    const f = v.fault, ep = v.episode;
    v.mission = 'job'; v.depot = null; v.repairedT = this.simT;
    if (f) {
      if (ep) ep.repairT = this.simT;
      this.log({ kind: 'repair', v: v.idx, sev: 0, text: `${v.name} back in service: ${FAULTS[f.type].fix}${ep && ep.dtcT == null ? ', before any DTC set' : ''}.${ep && ep.cause ? ` AI diagnosis ${ep.cause === f.type ? 'confirmed' : 'was wrong: ' + FAULTS[f.type].name.toLowerCase()}.` : ''}` });
    } else this.log({ kind: 'repair', v: v.idx, sev: 0, text: `${v.name} back in service: no fault found (a false alarm).` });
    v.fault = null; v.episode = null; v.dtcs = []; v.soc = 1; v.ltft = v.ltftBias; v.coolant = Math.min(v.coolant, 90); v.misWindow = [];
    v.flagged = false; v.watched = false; v.alertT = 0; v.slice = false;
    this.ai.resetVehicle(v);
  }

  stats() {
    const V = this.vehicles, n = V.length;
    let up = 0, single = 0, secs = 0, bytes = 0, naive = 0, cost = 0, buffer = 0;
    const sw = { predictive: 0, reactive: 0, cost: 0, slice: 0 }, onCarrier = [0, 0, 0];
    for (const v of V) {
      const m = v.modem;
      up += m.upS; single += m.singleUpS; secs += m.s; naive += m.naiveBytes; buffer += m.buffer;
      m.bytes.forEach((b, c) => { bytes += b; cost += b / 1e6 * CARRIERS[c].ratePerMB; });
      for (const k in sw) sw[k] += m.switches[k];
      onCarrier[m.active]++;
    }
    const per = secs > 0 ? MONTH_S / (secs / n) / n : 0;   // scale to one vehicle-month
    const eps = this.episodes;
    const flagged = eps.filter((e) => e.flagT != null);
    const withDtc = flagged.filter((e) => e.dtcT != null && e.dtcT > e.flagT);
    const missed = eps.filter((e) => e.dtcT != null && (e.flagT == null || e.flagT > e.dtcT));
    const prevented = eps.filter((e) => e.repairT != null && e.dtcT == null);
    const correct = flagged.filter((e) => e.cause === e.type);
    const leadMin = withDtc.map((e) => (e.dtcT - e.flagT) / 60);
    const levels = { ok: 0, watch: 0, alert: 0 };
    for (const v of V) if (v.mission !== 'service') levels[v.ai.level]++;
    return {
      simT: this.simT - (this.t0 || 0), n,
      onJob: V.filter((v) => v.mission === 'job').length, toDepot: V.filter((v) => v.mission === 'to-depot').length, inService: V.filter((v) => v.mission === 'service').length,
      levels, faults: eps.length, flagged: flagged.length, prevented: prevented.length, missed: missed.length, correct: correct.length, falseAlarms: this.falseAlarms,
      leadAvg: leadMin.length ? leadMin.reduce((a, b) => a + b, 0) / leadMin.length : null, leadN: leadMin.length,
      uptime: secs ? up / secs : 1, singleUptime: secs ? single / secs : 1,
      mbMonth: bytes * per / 1e6, naiveMbMonth: naive * per / 1e6, costMonth: cost * per, naiveCostMonth: naive * per / 1e6 * CARRIERS[0].ratePerMB,
      saved: naive ? 1 - bytes / naive : 0, switches: sw, onCarrier, bufferKB: buffer / 1000,
      telco: this.telco.stats(),
      sliceOn: V.filter((v) => v.slice).length,
      cells: [...this.roadCells].filter((k) => this.coverage.cnt[0][k] >= 2).length, cellsTotal: this.roadCells.size, reports: this.coverage.reports,
    };
  }
}
