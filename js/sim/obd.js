/* Vehicles: driving on the road graph and the engine behind the OBD-II port. Each sim-second a
   vehicle produces the standard SAE J1979 mode-01 PIDs a plug-in dongle reads (speed, RPM, load,
   throttle, coolant, control-module voltage, short/long-term fuel trim, MAF, fuel level), plus crank
   roughness (RPM sigma within the second, from 10 Hz sampling) for misfire detection.

   Faults develop gradually, as real ones do, and the ECU raises a DTC only when a hard limit is
   crossed. The AI (ai.js) never sees `fault`: it sees only the PIDs. */

import { gauss, clamp } from './rng.js';
import { ROAD } from './city.js';

export const FAULTS = {
  charging: { name: 'Charging system', part: 'alternator', dtc: 'P0562', dtcText: 'System voltage low', fix: 'alternator replaced' },
  cooling: { name: 'Cooling system', part: 'thermostat / fan', dtc: 'P0217', dtcText: 'Engine coolant over temperature', fix: 'thermostat and fan relay replaced' },
  misfire: { name: 'Ignition (misfire)', part: 'coil / plug', dtc: 'P0300', dtcText: 'Random/multiple cylinder misfire', fix: 'ignition coil and plugs replaced' },
  lean: { name: 'Air/fuel (lean)', part: 'intake vacuum leak', dtc: 'P0171', dtcText: 'System too lean, bank 1', fix: 'intake gasket replaced' },
};
export const FAULT_TYPES = Object.keys(FAULTS);

const TYPES = [
  { kind: 'van', prefix: 'VAN', n: 14, cargo: 0.5 },
  { kind: 'truck', prefix: 'TRK', n: 6, cargo: 1.0 },
  { kind: 'car', prefix: 'SVC', n: 4, cargo: 0.1 },
];

export function makeVehicles(city, rand, total = 24) {
  const out = [];
  let k = 0;
  for (const t of TYPES) {
    for (let i = 0; i < t.n && out.length < total; i++, k++) {
      const e = city.live[Math.floor(rand() * city.live.length)];
      const fwd = rand() < 0.5;
      const v = {
        idx: out.length, name: `${t.prefix}-${String(i + 1).padStart(2, '0')}`, kind: t.kind, cargo: t.cargo,
        aggro: 0.85 + rand() * 0.35,
        from: fwd ? e.a : e.b, to: fwd ? e.b : e.a, edge: e.id, s: rand() * e.len, planned: -1,
        v: 30, a: 0, stopT: 0, route: null, mission: 'job', serviceT: 0, depot: null,
        x: 0, y: 0, heading: 0,
        // Engine state.
        coolant: 88 + rand() * 3, soc: 1, ltft: gauss(rand) * 2.2, ltftBias: gauss(rand) * 2.2, loadSlow: 35,
        fuel: 35 + rand() * 60, odo: 20000 + Math.floor(rand() * 140000), misWindow: [],
        fault: null, dtcs: [], harsh: 0, idleS: 0, driveS: 0,
        pid: { speed: 0, rpm: 760, load: 20, throttle: 0, coolant: 88, volt: 14.2, stft: 0, ltft: 0, maf: 3, fuel: 50, rough: 6, accel: 0 },
      };
      out.push(v);
    }
  }
  return out;
}

const edgeOf = (city, v) => city.edges[v.edge];

function pickNext(city, v, rand) {
  const node = city.nodes[v.to];
  if (v.route && v.route.length) {
    const nxt = v.route[0] === v.to ? v.route[1] : v.route[0];
    if (nxt != null && node.adj.some((a) => a.to === nxt)) return nxt;
  }
  const opts = node.adj.filter((a) => a.to !== v.from);
  const list = opts.length ? opts : node.adj;
  // Prefer keeping to faster roads a little, so traffic looks like traffic.
  let tot = 0;
  const w = list.map((a) => { const k = city.edges[a.e].kind; const x = k === 'highway' ? 1.6 : k === 'arterial' ? 1.3 : 1; tot += x; return x; });
  let r = rand() * tot;
  for (let i = 0; i < list.length; i++) { r -= w[i]; if (r <= 0) return list[i].to; }
  return list[list.length - 1].to;
}

function enterEdge(city, v, fromNode, toNode) {
  const a = city.nodes[fromNode].adj.find((x) => x.to === toNode);
  v.from = fromNode; v.to = toNode; v.edge = a.e; v.s = 0; v.planned = -1;
}

/** Advance one sim-second of driving. Returns 'arrived' when a routed vehicle reaches its goal. */
export function drive(city, v, rand) {
  let ev = null;
  const e = edgeOf(city, v);
  let vt;
  if (v.serviceT > 0) { v.v = 0; v.a = 0; place(city, v); return null; }
  if (v.stopT > 0) { v.stopT--; vt = 0; }
  else {
    vt = ROAD[e.kind].speed * v.aggro * (v.mission === 'to-depot' ? 0.95 : 1);
    if (e.len - v.s < 0.09) vt = Math.min(vt, 28);
  }
  let a = clamp(vt - v.v, vt === 0 && v.stopT > 0 ? -7 * v.aggro : -6, 4.5 * v.aggro);
  // Occasional harsh event for aggressive drivers.
  if (v.v > 25 && v.aggro > 1.08 && rand() < 0.0009 * (v.aggro - 1) * 40) { a = -13; v.harsh++; v.stopT = Math.max(v.stopT, 2); }
  v.a = a;
  v.v = Math.max(0, v.v + a);
  v.s += v.v / 3600;
  if (v.planned < 0 && v.serviceT <= 0) v.planned = pickNext(city, v, rand);
  if (v.s >= e.len) {
    const arrived = v.to;
    if (v.route && v.route[0] === arrived) v.route.shift();
    if (v.route && v.route.length === 0) { v.route = null; ev = 'arrived'; v.s = e.len; v.v = 0; }
    else {
      const nxt = v.route ? v.route[0] : v.planned >= 0 ? v.planned : pickNext(city, v, rand);
      enterEdge(city, v, arrived, nxt);
      if (e.kind !== 'highway' && rand() < 0.33) v.stopT = 4 + Math.floor(rand() * 28);   // traffic light
    }
  }
  place(city, v);
  return ev;
}

function place(city, v) {
  const E = edgeOf(city, v), A = city.nodes[v.from], B = city.nodes[v.to];
  const t = clamp(v.s / E.len, 0, 1);
  v.x = A.x + (B.x - A.x) * t; v.y = A.y + (B.y - A.y) * t;
  v.heading = Math.atan2(B.y - A.y, B.x - A.x);
}

/** Send a vehicle along a node path that starts at its current `to` node. */
export function setRoute(v, path) {
  v.route = path.slice(1);
  v.planned = v.route.length ? v.route[0] : -1;
}

/** Points ahead of the vehicle along its road (current edge remainder, then its planned next edge). */
export function lookahead(city, v, km = 1.6, step = 0.2) {
  const pts = [];
  const push = (A, B, s0, len) => {
    for (let s = s0; s <= len && pts.length * step < km; s += step) {
      const t = s / len; pts.push({ x: A.x + (B.x - A.x) * t, y: A.y + (B.y - A.y) * t });
    }
  };
  const E = edgeOf(city, v);
  push(city.nodes[v.from], city.nodes[v.to], v.s + step, E.len);
  if (v.planned >= 0) {
    const a = city.nodes[v.to].adj.find((x) => x.to === v.planned);
    if (a) push(city.nodes[v.to], city.nodes[v.planned], step / 2, city.edges[a.e].len);
  }
  return pts;
}

/** One sim-second of engine: update hidden state and the PIDs. Returns a DTC code if one sets. */
export function engine(v, rand, simT) {
  const f = v.fault;
  if (f && v.serviceT <= 0) f.sev = Math.min(1, f.sev + f.rate);
  const sev = (type) => (f && f.type === type ? f.sev : 0);
  const idle = v.v < 2;
  if (idle) v.idleS++; else v.driveS++;
  const p = v.pid;
  const parked = v.serviceT > 0;

  // Speed, RPM (five-speed sawtooth), load.
  const g = Math.min(4, Math.floor(v.v / 22));
  let rpm = idle ? 760 : 1050 + (v.v - g * 22) * 52 + g * 70 + Math.max(v.a, 0) * 110;
  const ms = sev('misfire');
  const roughSd = 5 + 3.5 * Math.abs(v.a) + ms * ms * 120 * (idle ? 1.3 : 0.8) + Math.abs(gauss(rand)) * 2.5;
  rpm += gauss(rand) * roughSd * 0.6 - ms * 25;
  const load = clamp((idle ? 19 : 22 + v.v * 0.27 + Math.max(v.a, 0) * 9 + v.cargo * 8) + gauss(rand) * 2, 10, 100);
  v.loadSlow += (load - v.loadSlow) * 0.02;
  // Coolant: first-order toward an equilibrium; a failing thermostat/fan hurts most at low speed.
  const cs = sev('cooling');
  const teq = 86 + v.loadSlow * 0.09 + cs * 36 * (1 - Math.min(v.v, 70) / 120);
  v.coolant += (teq - v.coolant) * 0.02 + gauss(rand) * 0.08;
  // Charging: alternator output falls; once it can't carry the load the battery drains.
  const out = 1 - sev('charging') * 0.95;
  v.soc = clamp(v.soc - Math.max(0, 0.65 - out) * 0.0012 + (out > 0.8 ? 0.0005 : 0), 0, 1);
  const volt = parked ? 12.6 : 11.6 + v.soc + 1.6 * out - (idle ? 0.08 : 0) + gauss(rand) * 0.04;
  // Fuel trims: a vacuum leak leans out idle most; long-term trim learns it.
  const ls = sev('lean');
  const raw = v.ltftBias + ls * 30 * (1 - load / 130);
  v.ltft += (raw - v.ltft) * 0.004;
  const stft = raw - v.ltft + gauss(rand) * 1.6;
  const maf = rpm / 1000 * load / 100 * 30 + 1.2 + gauss(rand) * 0.25;
  v.fuel -= maf * 0.00011 + 0.0003;
  if (v.fuel < 10) v.fuel = 95;   // fuelled at the end of a shift
  v.odo += v.v / 3600;
  // Misfire counter, 30-second window (the ECU's monitor).
  const mis = ms > 0.15 ? Math.round(Math.max(0, gauss(rand) * ms * 2 + ms * ms * 5)) : 0;
  v.misWindow.push(mis); if (v.misWindow.length > 30) v.misWindow.shift();

  Object.assign(p, {
    speed: v.v, rpm: parked ? 0 : rpm, load: parked ? 0 : load, throttle: parked ? 0 : clamp(load * 0.8 - 6, 0, 100), coolant: v.coolant,
    volt, stft: parked ? 0 : stft, ltft: v.ltft, maf: parked ? 0 : maf, fuel: v.fuel, rough: parked ? 0 : roughSd, accel: v.a, idle,
  });

  // ECU monitors: hard limits, with persistence.
  if (!f || parked || v.dtcs.includes(FAULTS[f.type].dtc)) return null;
  const hit = (f.type === 'charging' && volt < 12.0) || (f.type === 'cooling' && v.coolant > 112) ||
    (f.type === 'lean' && v.ltft > 20) || (f.type === 'misfire' && v.misWindow.reduce((s, x) => s + x, 0) > 75);
  f.persist = hit ? (f.persist || 0) + 1 : 0;
  if (f.persist >= 12) { f.dtcT = simT; v.dtcs.push(FAULTS[f.type].dtc); return FAULTS[f.type].dtc; }
  return null;
}
