/* Connectivity: a multi-profile eSIM (eUICC) in every vehicle, managed the way GSMA SGP.32 IoT remote
   provisioning allows: the fleet's own server (the eIM) tells a device which installed profile to
   enable.

   What makes it smart:
   - Crowd-learned coverage. Each modem scans all three networks every 5 s and reports the results.
     The fleet builds its own coverage map from those reports. Nobody hands it a coverage map.
   - Predictive switching. Before a vehicle drives into a stretch where the learned map says its
     current carrier fails, the eIM switches it to a carrier the map says will hold.
   - Reactive fallback, when the signal drops somewhere the map hasn't learned yet.
   - Cost-aware. It leaves the pricey roaming profile as soon as a cheaper one is solid again.
   - Slice-aware. A vehicle the AI has flagged gets a priority slice, which exists only on the home
     network, so the eIM steers it back to the home profile wherever that profile is solid.
   - Adaptive telemetry. Healthy vehicles send a sparse heartbeat; the AI's risk level raises the
     rate for the implicated PIDs only. Anything sent with no link waits in a store-and-forward
     buffer.

   Byte sizes are a payload model (compact binary records plus about 40 B of transport overhead),
   stated in the README. */

import { CARRIERS, RSRP_USABLE, MAP, rsrp } from './city.js';
import { gauss } from './rng.js';

export const SWITCH_S = 6;          // profile enable + network attach
const COOLDOWN_S = 75;
const OVERHEAD = 40;
export const PAYLOAD = {
  gps: 56, heartbeat: 210, watch: 104, alert: 128, freeze: 480, scan: 28,
  naive: 260,                       // the "always-on" alternative: every PID + GPS once per second
};

export class CoverageMap {
  constructor(cell = 0.25) {
    this.cell = cell;
    this.gx = Math.ceil(MAP.w / cell); this.gy = Math.ceil(MAP.h / cell);
    this.sum = CARRIERS.map(() => new Float32Array(this.gx * this.gy));
    this.cnt = CARRIERS.map(() => new Uint16Array(this.gx * this.gy));
    this.reports = 0;
    this.version = 0;
  }
  idx(x, y) {
    const i = Math.floor((x + MAP.w / 2) / this.cell), j = Math.floor((y + MAP.h / 2) / this.cell);
    if (i < 0 || j < 0 || i >= this.gx || j >= this.gy) return -1;
    return j * this.gx + i;
  }
  add(x, y, values) {
    const k = this.idx(x, y);
    if (k < 0) return;
    values.forEach((v, c) => { if (this.cnt[c][k] < 60000) { this.sum[c][k] += v; this.cnt[c][k]++; } });
    this.reports++; this.version++;
  }
  get(x, y, c) {
    const k = this.idx(x, y);
    if (k < 0 || this.cnt[c][k] < 2) return null;
    return this.sum[c][k] / this.cnt[c][k];
  }
  cellsKnown() { let n = 0; for (const v of this.cnt[0]) if (v >= 2) n++; return n; }
}

export function initModem(v, rand) {
  v.modem = {
    active: 0, state: 'up', switchT: 0, lowT: 0, cheapT: 0, lastSwitch: -1e9,
    rsrp: [-90, -90, -90], scans: [], buffer: 0, bufferPk: 0,
    bytes: [0, 0, 0], naiveBytes: 0, upS: 0, singleUpS: 0, s: 0,
    switches: { predictive: 0, reactive: 0, cost: 0, slice: 0 },
    iccidTail: String(Math.floor(rand() * 1e6)).padStart(6, '0'),
    eidTail: Math.floor(rand() * 0xffff).toString(16).toUpperCase().padStart(4, '0'),
  };
}

/** One sim-second of connectivity. `send` is the list of payload kinds the vehicle wants to send now. */
export function modemStep(fleet, v, send, rand, simT) {
  const m = v.modem, events = [];
  for (let c = 0; c < 3; c++) m.rsrp[c] = rsrp(c, v.x, v.y) + gauss(rand) * 1.8;
  m.s++;
  if (m.rsrp[0] >= RSRP_USABLE) m.singleUpS++;          // the counterfactual: a single-carrier SIM on A

  if (m.state === 'switching') {
    if (--m.switchT <= 0) m.state = 'up';
  } else {
    const cur = m.active, r = m.rsrp;
    m.lowT = r[cur] < RSRP_USABLE ? m.lowT + 1 : 0;
    const cool = simT - m.lastSwitch > COOLDOWN_S;
    let target = -1, why = null, detail = '';
    // 1. Predictive: the learned map says the road ahead fails on this carrier.
    if (cool) {
      const pts = fleet.ahead(v);
      const learned = pts.map((p) => [0, 1, 2].map((c) => fleet.coverage.get(p.x, p.y, c)));
      const dipAt = learned.findIndex((L) => L[cur] != null && L[cur] < RSRP_USABLE - 2);
      if (dipAt >= 0) {
        let best = -1, bestMin = -1e9;
        for (let c = 0; c < 3; c++) {
          if (c === cur) continue;
          const vals = learned.map((L) => L[c]).filter((x) => x != null);
          if (vals.length < learned.length * 0.7) continue;
          const mn = Math.min(...vals) - (c === 2 ? 3 : 0);      // a small bias against the roaming profile
          if (mn > bestMin) { bestMin = mn; best = c; }
        }
        if (best >= 0 && bestMin >= RSRP_USABLE + 7) {
          target = best; why = 'predictive';
          detail = `learned map: ${CARRIERS[cur].id} falls to ${Math.round(learned[dipAt][cur])} dBm ${((dipAt + 1) * 0.2).toFixed(1)} km ahead`;
        }
      }
    }
    // 2. Reactive: the link is failing right now.
    if (target < 0 && m.lowT >= 3) {
      let best = -1;
      for (let c = 0; c < 3; c++) if (c !== cur && r[c] >= RSRP_USABLE + 3 && (best < 0 || r[c] - (c === 2 ? 3 : 0) > r[best] - (best === 2 ? 3 : 0))) best = c;
      if (best >= 0) { target = best; why = 'reactive'; detail = `${CARRIERS[cur].id} at ${Math.round(r[cur])} dBm for ${m.lowT} s`; }
    }
    // 3. Cost: off the roaming profile once a cheaper one is solid, and the road ahead agrees.
    if (target < 0 && cur === 2) {
      const cheap = r[0] >= -103 ? 0 : r[1] >= -103 ? 1 : -1;
      m.cheapT = cheap >= 0 ? m.cheapT + 1 : 0;
      if (cheap >= 0 && m.cheapT >= 20 && cool) {
        const pts = fleet.ahead(v);
        const ok = pts.every((p) => { const L = fleet.coverage.get(p.x, p.y, cheap); return L == null || L >= RSRP_USABLE + 3; });
        if (ok) { target = cheap; why = 'cost'; detail = `${CARRIERS[cheap].id} at ${Math.round(r[cheap])} dBm, ${(CARRIERS[2].ratePerMB / CARRIERS[cheap].ratePerMB).toFixed(1)}× cheaper per MB`; }
      }
    } else m.cheapT = 0;
    // 4. Slice: a flagged vehicle belongs on the home network, where its priority slice lives.
    if (target < 0 && v.slice && cur !== 0 && r[0] >= RSRP_USABLE + 8 && simT - m.lastSwitch > 20) {
      const pts = fleet.ahead(v);
      const ok = pts.every((p) => { const L = fleet.coverage.get(p.x, p.y, 0); return L == null || L >= RSRP_USABLE + 3; });
      if (ok) { target = 0; why = 'slice'; detail = `${CARRIERS[0].id} at ${Math.round(r[0])} dBm; the priority slice is only on the home network`; }
    }
    if (target >= 0) {
      events.push({ kind: 'esim', why, from: cur, to: target, detail });
      m.active = target; m.state = 'switching'; m.switchT = SWITCH_S; m.lastSwitch = simT; m.lowT = 0; m.cheapT = 0;
      m.switches[why]++;
    }
  }
  const up = m.state === 'up' && m.rsrp[m.active] >= RSRP_USABLE;
  if (up) m.upS++;

  // Payloads.
  m.naiveBytes += PAYLOAD.naive + OVERHEAD;
  let bytes = 0;
  for (const k of send) bytes += PAYLOAD[k] + OVERHEAD;
  if (simT % 5 === 0) { const s = m.rsrp.slice(); s.pos = { x: v.x, y: v.y }; m.scans.push(s); bytes += PAYLOAD.scan; }
  if (up) {
    const flushed = m.buffer;
    m.bytes[m.active] += bytes + flushed;
    if (flushed > 0) events.push({ kind: 'packet', type: 'flush', bytes: flushed, n: m.bufferPk });
    m.buffer = 0; m.bufferPk = 0;
    for (const s of m.scans) fleet.coverage.add(s.pos.x, s.pos.y, s);
    m.scans.length = 0;
    for (const k of send) events.push({ kind: 'packet', type: k });
  } else {
    m.buffer += bytes; m.bufferPk += send.length;
    if (m.scans.length > 200) m.scans.shift();
  }
  m.up = up;
  return events;
}
