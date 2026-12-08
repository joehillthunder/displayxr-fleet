/* The fleet AI: predictive maintenance from OBD-II PIDs alone.

   1. Fleet-wide expectation models, learned online by recursive least squares across every
      vehicle: what a healthy engine's voltage, coolant temperature, long-term fuel trim and crank
      roughness should be, given its operating point (RPM, idle, slow load, speed, acceleration).
      Outliers (|z| > 4) don't update the models, so a failing vehicle can't teach the fleet that
      failing is normal.
   2. Each vehicle's own normal: a slow per-vehicle offset on every residual (one van's fuel trims sit
      at +2 %, another's at -3 %), learned while the vehicle is healthy, so the AI watches for change
      in this vehicle rather than for difference from the fleet.
   3. Per-vehicle evidence: an exponentially weighted mean of each residual's z-score, so one noisy
      sample doesn't alarm but a steady drift does. Four components roll up into a 0-100 risk score
      whose largest share names the system at fault.
   4. Forecast: a least-squares trend over the last four sim-minutes of the implicated PID, extended
      to the ECU's hard limit, gives the time left before the DTC would set.

   Nothing here reads the simulator's hidden fault state. */

import { clamp } from './rng.js';

class RLS {
  constructor(d, lambda = 0.9995) {
    this.d = d; this.lambda = lambda;
    this.w = new Float64Array(d);
    this.P = new Float64Array(d * d);
    for (let i = 0; i < d; i++) this.P[i * d + i] = 100;
    this.Px = new Float64Array(d);
  }
  predict(x) { let s = 0; for (let i = 0; i < this.d; i++) s += this.w[i] * x[i]; return s; }
  update(x, y) {
    const d = this.d, P = this.P, Px = this.Px;
    let den = this.lambda;
    for (let i = 0; i < d; i++) { let s = 0; for (let j = 0; j < d; j++) s += P[i * d + j] * x[j]; Px[i] = s; den += x[i] * s; }
    const err = y - this.predict(x);
    for (let i = 0; i < d; i++) this.w[i] += (Px[i] / den) * err;
    for (let i = 0; i < d; i++) for (let j = 0; j < d; j++) P[i * d + j] = (P[i * d + j] - Px[i] * Px[j] / den) / this.lambda;
  }
}

export const COMPONENTS = [
  { key: 'volt', fault: 'charging', pid: 'volt', unit: 'V', dir: -1, sigma0: 0.06, limit: 12.0, digits: 2,
    label: 'Charging system', what: 'control-module voltage', feats: (p) => [1, p.idle ? 1 : 0, p.rpm / 3000] },
  { key: 'cool', fault: 'cooling', pid: 'coolant', unit: '°C', dir: 1, sigma0: 1.2, limit: 112, digits: 1,
    label: 'Cooling system', what: 'coolant temperature', feats: (p, v) => [1, v.loadSlow / 100, Math.min(p.speed, 70) / 100, p.idle ? 1 : 0] },
  { key: 'ltft', fault: 'lean', pid: 'ltft', unit: '%', dir: 1, sigma0: 2.5, limit: 20, digits: 1,
    label: 'Air/fuel (lean)', what: 'long-term fuel trim', feats: (p) => [1, p.load / 100] },
  { key: 'rough', fault: 'misfire', pid: 'rough', unit: 'rpm σ', dir: 1, sigma0: 3, limit: 60, digits: 0,
    label: 'Ignition (misfire)', what: 'crank roughness', feats: (p) => [1, p.idle ? 1 : 0, Math.abs(p.accel) / 5] },
];

const HIST = 120;      // samples kept per PID (every 2 sim-seconds = 4 minutes)
const EW = 1 / 30;     // evidence smoothing (about 30 sim-seconds)

export class FleetAI {
  constructor() {
    this.models = COMPONENTS.map((c) => new RLS(c.feats({ idle: 0, rpm: 0, load: 0, speed: 0, accel: 0 }, { loadSlow: 0 }).length));
    this.var = COMPONENTS.map((c) => c.sigma0 * c.sigma0);
    this.updates = 0;
  }

  init(v) {
    v.ai = { base: v.ai ? v.ai.base : [0, 0, 0, 0], ez: [0, 0, 0, 0], z: [0, 0, 0, 0], exp: [0, 0, 0, 0], comp: [0, 0, 0, 0], risk: 0, level: 'ok', hist: COMPONENTS.map(() => []), tick: 0, cause: -1, eta: null, flagT: null };
  }

  resetVehicle(v) { this.init(v); }

  /** Score one vehicle-second. `learning` = the fleet's warm-up, when vehicles are known healthy. */
  step(v, learning = false) {
    const ai = v.ai, p = v.pid;
    if (v.serviceT > 0) { ai.risk *= 0.9; return ai; }
    ai.tick++;
    COMPONENTS.forEach((c, k) => {
      const x = c.feats(p, v);
      const y = p[c.pid];
      const m = this.models[k];
      const expv = m.predict(x);
      const r = y - expv;
      // Learn this vehicle's offset: quickly during warm-up, then only very slowly and only while
      // it looks healthy, so a developing fault isn't learned away.
      if (learning) ai.base[k] += (r - ai.base[k]) / 200;
      else if (ai.level === 'ok' && Math.abs(ai.z[k]) < 1.5) ai.base[k] += (r - ai.base[k]) / 5000;
      const rb = r - ai.base[k];
      const sd = Math.sqrt(this.var[k]);
      const z = rb / sd;
      ai.exp[k] = expv + ai.base[k]; ai.z[k] = z;
      if (learning || Math.abs(z) < 3) {
        m.update(x, y - ai.base[k]);
        const rc = clamp(rb, -3 * sd, 3 * sd);
        this.var[k] += (rc * rc - this.var[k]) * 0.002;
        this.var[k] = Math.max(this.var[k], c.sigma0 * c.sigma0 * 0.25);
      }
      ai.ez[k] += (c.dir * z - ai.ez[k]) * EW;
      ai.comp[k] = clamp((ai.ez[k] - 1.3) / 3.2, 0, 1);
      if (ai.tick % 2 === 0) { const h = ai.hist[k]; h.push(y); if (h.length > HIST) h.shift(); }
    });
    this.updates++;
    let keep = 1, best = -1, bestV = 0;
    ai.comp.forEach((s, k) => { keep *= 1 - s; if (s > bestV) { bestV = s; best = k; } });
    ai.risk = 100 * (1 - keep);
    ai.cause = ai.risk >= 20 ? best : -1;
    ai.level = ai.risk >= 60 ? 'alert' : ai.risk >= 30 ? 'watch' : 'ok';
    ai.eta = ai.cause >= 0 ? this.forecast(v, ai.cause) : null;
    return ai;
  }

  /** Minutes until the implicated PID reaches its hard limit, from a least-squares trend; null if not heading there. */
  forecast(v, k) {
    const c = COMPONENTS[k], h = v.ai.hist[k];
    if (h.length < 30) return null;
    const n = h.length;
    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (let i = 0; i < n; i++) { sx += i; sy += h[i]; sxx += i * i; sxy += i * h[i]; }
    const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx);   // per sample (2 s)
    const intercept = (sy - slope * sx) / n;
    const now = intercept + slope * (n - 1);
    const toGo = (c.limit - now) * c.dir;
    if (toGo <= 0) return 0;
    if (slope * c.dir <= 1e-6) return null;
    const minutes = toGo / (slope * c.dir) * 2 / 60;
    return minutes > 240 ? null : minutes;
  }
}
