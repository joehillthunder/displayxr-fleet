/* Operator network services on top of the fleet. These are modelled on what etisalat describes
   publicly (see the README's sources): dynamic network slicing (etisalat AIO's "AI Connect"),
   private 5G at sites, and one platform for connected-SIM management. They run in both editions;
   only the names change.

   - Cell load. Every site carries background traffic with a slow daily-style swing, plus
     occasional local surges (an event, a shift change) that push it close to full. Best-effort
     traffic queues in a loaded cell.
   - Priority slice. When the AI raises an alert on a vehicle, the fleet's policy asks the network
     to put that vehicle's traffic on a priority slice until it is repaired. A slice exists only on
     the home network: on the partner or roaming profile the traffic stays best-effort.
   - For every alert and freeze-frame packet sent, the model computes the latency it got and the
     latency best effort would have given in the same cell at the same moment. The story card
     compares the two.
   - Depot private 5G. A vehicle logs every PID once a second on board. At a depot it uploads the
     whole log over the depot's private 5G, so the full-resolution data costs no cellular data.

   The latency model is illustrative: a base delay, a weak-signal retransmission term, and an M/M/1
   style queueing term u / (1 - u) with exponential jitter. It is labelled as such on the page. */

import { TOWERS, CARRIERS } from './city.js';

const CAUSES = ['stadium event', 'concert crowd', 'port shift change', 'school run', 'mall sale'];
const KEEP = 4000;

function siteNames() {
  const n = [0, 0, 0];
  return TOWERS.map((t) => `${CARRIERS[t.c].id} site ${++n[t.c]}`);
}

export class Telco {
  constructor(rand) {
    this.rand = rand;
    this.names = siteNames();
    this.sites = TOWERS.map((t) => ({ base: 0.3 + rand() * 0.18, phase: rand() * 6.28, u: 0.3, evT: 0, evU: 0, cause: '' }));
    this.lat = [];          // [actual, bestEffort] ms for each critical packet sent
    this.p5gBytes = 0;
    this.p5gVisits = 0;
    this.slicedPk = 0;
    this.congestedPk = 0;   // critical packets sent from a congested cell
  }

  /** Advance site load by one sim-second. Returns the congestion events that started. */
  step(simT) {
    const out = [];
    this.sites.forEach((s, i) => {
      const swing = 0.12 * Math.sin(simT / 2400 * 6.283 + s.phase);
      if (s.evT > 0) s.evT--;
      else if (this.rand() < 1 / 2600) {
        s.evT = 300 + Math.floor(this.rand() * 360); s.evU = 0.92 + this.rand() * 0.06;
        s.cause = CAUSES[Math.floor(this.rand() * CAUSES.length)];
        out.push({ site: i, cause: s.cause, u: s.evU, dur: s.evT });
      }
      const target = s.evT > 0 ? s.evU : s.base + swing;
      s.u += (target - s.u) * 0.08;
    });
    return out;
  }

  nearestSite(v, c) {
    let best = -1, bd = 1e9;
    TOWERS.forEach((t, i) => { if (t.c !== c) return; const d = Math.hypot(t.x - v.x, t.y - v.y); if (d < bd) { bd = d; best = i; } });
    return best;
  }

  congested(i) { return this.sites[i].u > 0.85; }

  /** Latency for the critical packets a connected vehicle sent this second. */
  measure(v, kinds) {
    const m = v.modem;
    const crit = kinds.filter((k) => k === 'alert' || k === 'freeze');
    if (!crit.length || !m.up) return;
    const site = this.nearestSite(v, m.active), u = Math.min(0.985, this.sites[site].u);
    const radio = Math.max(0, -98 - m.rsrp[m.active]) * 2.5;
    const sliced = v.slice && m.active === 0;
    for (const _ of crit) {
      const j = -Math.log(1 - this.rand() * 0.999);
      const be = 32 + radio + 22 * u / (1 - u) * j;
      const pr = 32 + radio + 6 * j;
      this.lat.push([sliced ? pr : be, be]);
      if (sliced) this.slicedPk++;
      if (u > 0.85) this.congestedPk++;
    }
    if (this.lat.length > KEEP) this.lat.splice(0, this.lat.length - KEEP);
  }

  /** A vehicle at a depot uploads its on-board 1 Hz log since its last upload. */
  depotUpload(v, simT, t0, bytesPerS) {
    const from = Math.max(t0, v.lastUploadT ?? t0);
    const bytes = Math.max(0, simT - from) * bytesPerS;
    v.lastUploadT = simT;
    this.p5gBytes += bytes; this.p5gVisits++;
    return bytes;
  }

  resetCounters() { this.lat = []; this.p5gBytes = 0; this.p5gVisits = 0; this.slicedPk = 0; this.congestedPk = 0; }

  stats() {
    const pct = (arr, q) => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
    const act = this.lat.map((x) => x[0]), be = this.lat.map((x) => x[1]);
    return {
      n: this.lat.length,
      p95: pct(act, 0.95), p95be: pct(be, 0.95),
      over1: act.filter((x) => x > 1000).length, over1be: be.filter((x) => x > 1000).length,
      sliced: this.slicedPk, congestedPk: this.congestedPk,
      congestedNow: this.sites.filter((s) => s.u > 0.85).length,
      p5gMB: this.p5gBytes / 1e6, p5gVisits: this.p5gVisits,
    };
  }
}
