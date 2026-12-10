/* The 3-D city table: the map tilted back like a tabletop, the vehicles on it, and data with depth.

   Depth carries meaning:
   - Health lens: each vehicle stands on a risk column, so the vehicles the AI is worried about
     rise toward you, out of the glass. Their labels float nearest.
   - Network lens: the coverage map the fleet has learned (best carrier per cell) lies on the
     ground, the carriers' sites stand as masts, and every vehicle is coloured by its active eSIM
     profile.
   - Data lens: column height is each vehicle's live uplink rate, and every packet flies to the
     cell site of the profile it went out on.

   Units are metres on a 0.12 m virtual display; z = 0 is the glass, +z toward the viewer. The map
   sits back (-z) so that columns at its near edge stay within about 2 cm of pop-out. */

import { MAP, CARRIERS, TOWERS, DISTRICTS, RSRP_USABLE, drawBase, EDITION, COLS, ROWS, riverY } from '../sim/city.js';
import { place } from './models.js';
import { COMPONENTS } from '../sim/ai.js';
import { label, disposeTree } from './common.js';

const S = 0.0158;               // metres per km
const TILT = 0.88;              // radians back from upright
const COL_MAX = 0.016;          // tallest column
const PACKET_S = 0.75;          // real seconds of packet flight
const POOL = 140;

// Status colours (tier 3). The etisalat edition's alert is the brand red: in its design language
// red means "act now", so it is kept for the moments that need action.
export const LEVEL_COLOR = EDITION === 'etisalat'
  ? { ok: '#17b26a', watch: '#f79009', alert: '#e10801', service: '#2e90fa' }
  : { ok: '#4ade80', watch: '#fbbf24', alert: '#f43f5e', service: '#60a5fa' };
export const SLICE_COLOR = EDITION === 'etisalat' ? 0x22d3ee : 0xf472b6;
export const DEAD_COLOR = EDITION === 'etisalat' ? 'rgba(120,124,135,0.55)' : 'rgba(244,63,94,0.55)';

export class FleetScene {
  constructor(THREE, fleet, models = null) {
    this.T = THREE; this.fleet = fleet;
    const M = this.models = models || {};
    this.group = new THREE.Group();
    this.group.position.set(0, -0.004, -0.036);
    this.tilt = new THREE.Group(); this.tilt.rotation.x = -TILT;
    this.spin = new THREE.Group();
    this.group.add(this.tilt); this.tilt.add(this.spin);
    this.pickables = [];
    this.userYaw = 0; this.swayT = 0;
    this.lens = 'health';
    this.selected = -1; this.hovered = -1;
    this._c = new THREE.Color();
    this._white = new THREE.Color(0xffffff);
    this.simSpeed = 20;            // set by the app; converts real dt to sim seconds

    // Ground: the base map, plus a coverage overlay just above it.
    const W = MAP.w * S, H = MAP.h * S;
    const base = document.createElement('canvas'); base.width = 2048; base.height = Math.round(2048 * MAP.h / MAP.w);
    drawBase(fleet.city, base.getContext('2d'), base.width, base.height);
    const baseTex = new THREE.CanvasTexture(base); baseTex.colorSpace = THREE.SRGBColorSpace; baseTex.anisotropy = 8;
    this.ground = new THREE.Mesh(new THREE.PlaneGeometry(W, H), new THREE.MeshBasicMaterial({ map: baseTex }));
    this.spin.add(this.ground);
    this.buildings = this.buildCity(THREE, fleet, M);
    // A thin edge frame, so the table reads as an object.
    const frame = new THREE.Mesh(new THREE.BoxGeometry(W + 0.002, H + 0.002, 0.0016), new THREE.MeshStandardMaterial({ color: 0x0e1626, roughness: 0.7, metalness: 0.2 }));
    frame.position.z = -0.0009; this.spin.add(frame);

    const cov = fleet.coverage;
    this.covCanvas = document.createElement('canvas'); this.covCanvas.width = cov.gx * 4; this.covCanvas.height = cov.gy * 4;
    this.covTex = new THREE.CanvasTexture(this.covCanvas); this.covTex.colorSpace = THREE.SRGBColorSpace;
    this.cov = new THREE.Mesh(new THREE.PlaneGeometry(cov.gx * cov.cell * S, cov.gy * cov.cell * S), new THREE.MeshBasicMaterial({ map: this.covTex, transparent: true, depthWrite: false }));
    this.cov.position.set((cov.gx * cov.cell - MAP.w) / 2 * S, -(cov.gy * cov.cell - MAP.h) / 2 * S, 0.0002);
    this.cov.renderOrder = 1;
    this.spin.add(this.cov);
    this.covVersion = -1; this.covClock = 0;

    // Cell sites.
    this.towers = TOWERS.map((t) => {
      const g = new THREE.Group();
      const col = new THREE.Color(CARRIERS[t.c].color);
      const h = t.c === 2 ? 0.012 : 0.008;
      if (M.mast) g.add(place(M.mast, h * 1.08, 'z'));
      else {
        const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.00025, 0.0006, h, 6), new THREE.MeshStandardMaterial({ color: 0x9fb0cc, roughness: 0.5 }));
        mast.rotation.x = Math.PI / 2; mast.position.z = h / 2; g.add(mast);
      }
      const top = new THREE.Mesh(new THREE.SphereGeometry(M.mast ? 0.0006 : 0.0009, 12, 8), new THREE.MeshBasicMaterial({ color: col }));
      top.position.z = h; g.add(top);
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.0016, 0.0022, 32), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.5, depthWrite: false }));
      ring.position.z = 0.0003; g.add(ring);
      const tag = label(THREE, CARRIERS[t.c].id, { height: 0.0038, color: CARRIERS[t.c].color });
      tag.position.z = h + 0.0028; g.add(tag);
      g.position.set(t.x * S, t.y * S, 0);
      g.userData = { ring, top: new THREE.Vector3(t.x * S, t.y * S, h), phase: Math.random() * 3, tag };
      this.spin.add(g);
      return g;
    });

    // Depots.
    this.domes = [];
    for (const d of fleet.city.depots) {
      const g = new THREE.Group();
      if (M.depot) { const dm = place(M.depot, 0.0078, 'y'); dm.rotation.z = -Math.PI / 2; g.add(dm); }
      else {
        const b = new THREE.Mesh(new THREE.BoxGeometry(0.0065, 0.0042, 0.0022), new THREE.MeshStandardMaterial({ color: 0x2a3b5c, emissive: 0x16243d, roughness: 0.6 }));
        b.position.z = 0.0011; g.add(b);
        const roof = new THREE.Mesh(new THREE.BoxGeometry(0.0067, 0.0044, 0.0003), new THREE.MeshBasicMaterial({ color: 0x60a5fa }));
        roof.position.z = 0.0023; g.add(roof);
      }
      const tag = label(THREE, d.name, { height: 0.0036, color: '#9cc3ff', bg: 'rgba(6,10,20,0.7)' });
      tag.position.set(0, -0.0045, 0.004); g.add(tag);
      g.position.set(d.x * S + 0.004, d.y * S + 0.0035, 0);
      // Private 5G over the depot yard: a low wireframe dome, network lens only.
      const dome = new THREE.Mesh(new THREE.SphereGeometry(0.0085, 18, 8, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.MeshBasicMaterial({ color: SLICE_COLOR, wireframe: true, transparent: true, opacity: 0.35, depthWrite: false }));
      dome.rotation.x = Math.PI / 2; dome.scale.set(1, 0.45, 1); dome.visible = false; g.add(dome);
      const dtag = label(THREE, 'private 5G', { height: 0.003, color: EDITION === 'etisalat' ? '#a5f3fc' : '#f9a8d4', bg: 'rgba(6,10,20,0.7)' });
      dtag.position.set(0, 0.0052, 0.0052); dtag.visible = false; g.add(dtag);
      this.domes.push(dome, dtag);
      this.spin.add(g);
    }

    // Vehicles.
    const bodyGeo = { van: new THREE.BoxGeometry(0.0042, 0.0021, 0.0018), truck: new THREE.BoxGeometry(0.0056, 0.0023, 0.0022), car: new THREE.BoxGeometry(0.0034, 0.0018, 0.0012) };
    const colGeo = new THREE.CylinderGeometry(0.00075, 0.00075, 1, 12); colGeo.rotateX(Math.PI / 2); colGeo.translate(0, 0, 0.5);
    const capGeo = new THREE.SphereGeometry(0.0011, 14, 10);
    const pickGeo = new THREE.SphereGeometry(0.0042, 8, 6);
    const ringGeo = new THREE.RingGeometry(0.0034, 0.0043, 40);
    const puckGeo = new THREE.CircleGeometry(0.0033, 32);
    this.cars = fleet.vehicles.map((v) => {
      const g = new THREE.Group();
      const yawG = new THREE.Group(); yawG.scale.setScalar(1.35); g.add(yawG);
      const body = new THREE.Mesh(bodyGeo[v.kind], new THREE.MeshStandardMaterial({ color: 0xdfe7f5, emissive: 0x000000, roughness: 0.45, metalness: 0.1 }));
      body.position.z = 0.0011; yawG.add(body);
      const nose = new THREE.Mesh(new THREE.BoxGeometry(0.0008, 0.0017, 0.0006), new THREE.MeshBasicMaterial({ color: 0xffffff }));
      nose.position.set(bodyGeo[v.kind].parameters.width / 2, 0, 0.0016); yawG.add(nose);
      const col = new THREE.Mesh(colGeo, new THREE.MeshBasicMaterial({ color: 0x4ade80, transparent: true, opacity: 0.85 }));
      col.position.z = 0.0022; col.scale.z = 0.0001; g.add(col);
      const cap = new THREE.Mesh(capGeo, new THREE.MeshBasicMaterial({ color: 0x4ade80 }));
      g.add(cap);
      // A Tripo model replaces the box body when it loaded; a status puck under it carries the colour.
      const mdl = M[{ van: 'van', truck: 'truck', car: 'svc' }[v.kind]];
      let mats = null;
      if (mdl) {
        const len = bodyGeo[v.kind].parameters.width * 1.05;
        const m = place(mdl, len, 'x', true);
        yawG.add(m); body.visible = false; nose.visible = false;
        mats = []; m.traverse((o) => { if (o.isMesh) mats.push(...[].concat(o.material)); });
      }
      const puck = new THREE.Mesh(puckGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.55, depthWrite: false }));
      puck.position.z = 0.0002; puck.visible = !!mdl; g.add(puck);
      const ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthWrite: false }));
      ring.position.z = 0.0003; ring.visible = false; g.add(ring);
      const pick = new THREE.Mesh(pickGeo, new THREE.MeshBasicMaterial({ visible: false }));
      pick.position.z = 0.002; pick.userData = { kind: 'vehicle', idx: v.idx }; g.add(pick);
      this.pickables.push(pick);
      this.spin.add(g);
      return { g, yawG, body, col, cap, ring, pick, puck, mats, h: 0, tag: null, tagText: '', rate: 0, lastBytes: 0, blink: 0 };
    });

    // Route lines for vehicles heading to a depot.
    this.routeLines = new Map();

    // Packet pool.
    const pGeo = new THREE.SphereGeometry(0.00045, 8, 6);
    this.packets = [];
    for (let i = 0; i < POOL; i++) {
      const m = new THREE.Mesh(pGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, depthWrite: false }));
      m.visible = false; m.renderOrder = 5; this.spin.add(m);
      this.packets.push({ m, t: 1, a: new THREE.Vector3(), b: new THREE.Vector3(), big: false });
    }
    this.packetBudget = 0;

    this.setLens('health');
  }

  /** Buildings and palms from the Tripo set, placed in the city blocks by district. Heights are
      exaggerated like the vehicles, and lower toward the viewer so nothing tall stands in front. */
  buildCity(THREE, fleet, M) {
    const g = new THREE.Group(); this.spin.add(g);
    const have = (n) => !!M[n];
    if (!['tower_glass', 'office', 'apartments', 'villa', 'warehouse'].some(have)) return g;
    let seed = 1234567 + fleet.seed * 101;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const avoid = [...TOWERS.map((t) => [t.x, t.y, 0.42]), ...fleet.city.depots.map((d) => [d.x + 0.25, d.y + 0.22, 0.75])];
    const pick = (x, y) => {
      const near = (dx, dy, r) => Math.hypot(x - dx, y - dy) < r;
      if (near(0, 1.6, 1.6)) return ['tower_glass', 'tower_glass', 'office'];
      if (near(3.4, -2.75, 1.9) || near(-4.4, -0.6, 1.3)) return ['warehouse', 'warehouse', 'office'];
      if (near(3.7, 2.55, 1.8)) return ['villa', 'villa', 'apartments'];
      return ['apartments', 'office', 'villa'];
    };
    const H = { tower_glass: 0.0125, office: 0.0072, apartments: 0.0062, villa: 0.003, warehouse: 0.0032 };
    const FOOT = { tower_glass: 0.0062, office: 0.0085, apartments: 0.0082, villa: 0.0075, warehouse: 0.0115 };
    for (let j = 0; j < ROWS - 1; j++) for (let i = 0; i < COLS - 1; i++) {
      const cx = -4.5 + 1.5 * i, cy = -2.75 + 1.1 * j;
      const spots = [[-0.34, 0.2], [0.32, -0.2], [0.34, 0.22], [-0.33, -0.21]];
      const n = 2 + Math.floor(rnd() * 2.6);
      for (let k = 0; k < n; k++) {
        const x = cx + spots[k][0] + (rnd() - 0.5) * 0.12, y = cy + spots[k][1] + (rnd() - 0.5) * 0.1;
        if (Math.abs(y - riverY(x)) < 0.42) continue;
        if (avoid.some(([ax, ay, r]) => Math.hypot(x - ax, y - ay) < r)) continue;
        const opts = pick(x, y).filter(have);
        if (!opts.length) continue;
        const name = opts[Math.floor(rnd() * opts.length)];
        const t = M[name];
        // Near rows (south, toward the viewer) are kept low.
        const near = Math.max(0, Math.min(1, (y + 3.9) / 7.8));
        const hMax = H[name] * (0.45 + 0.55 * near) * (0.85 + rnd() * 0.3);
        const byFoot = FOOT[name] / Math.max(t.size.x, t.size.y);
        const k2 = Math.min(byFoot, hMax / t.size.z);
        const b = t.root.clone(true); b.scale.setScalar(k2);
        b.position.set(x * S, y * S, 0); b.rotation.z = [0, Math.PI / 2, Math.PI, -Math.PI / 2][Math.floor(rnd() * 4)];
        g.add(b);
      }
      if (have('palm') && rnd() < 0.55) {
        const x = cx + (rnd() - 0.5) * 0.9, y = cy + (rnd() < 0.5 ? -0.43 : 0.43);
        if (Math.abs(y - riverY(x)) > 0.3 && !avoid.some(([ax, ay, r]) => Math.hypot(x - ax, y - ay) < r * 0.6)) {
          for (let q = 0; q < 3; q++) {
            const p = place(M.palm, 0.0034 + rnd() * 0.001, 'z');
            p.position.set((x + (q - 1) * 0.2) * S, y * S, 0); p.rotation.z = rnd() * 6.28; g.add(p);
          }
        }
      }
    }
    // Palms along the river promenade.
    if (have('palm')) for (let x = -5.6; x <= 5.6; x += 0.62) {
      const y = riverY(x) + 0.3;
      if (avoid.some(([ax, ay, r]) => Math.hypot(x - ax, y - ay) < r * 0.6)) continue;
      const p = place(M.palm, 0.0032 + rnd() * 0.001, 'z'); p.position.set(x * S, y * S, 0); g.add(p);
    }
    return g;
  }

  setLens(name) {
    this.lens = name;
    this.cov.visible = name === 'network';
    for (const t of this.towers) { t.userData.ring.visible = name !== 'health'; t.userData.tag.visible = name !== 'health'; }
    for (const d of this.domes) d.visible = name === 'network';
    this.covVersion = -1;
  }

  select(i) { this.selected = i; }
  setHovered(obj) { this.hovered = obj?.userData?.kind === 'vehicle' ? obj.userData.idx : -1; }

  toLocal(x, y, z = 0, out = new this.T.Vector3()) { return out.set(x * S, y * S, z); }

  /** World position of a vehicle's label anchor (for DOM fallbacks and tests). */
  anchor(i, out = new this.T.Vector3()) { const c = this.cars[i]; return out.set(0, 0, c.h + 0.006).applyMatrix4(c.g.matrixWorld); }

  drawCoverage() {
    const cov = this.fleet.coverage, g = this.covCanvas.getContext('2d');
    g.clearRect(0, 0, this.covCanvas.width, this.covCanvas.height);
    const cols = CARRIERS.map((c) => this._hex(c.color));
    for (let j = 0; j < cov.gy; j++) for (let i = 0; i < cov.gx; i++) {
      const k = j * cov.gx + i;
      let best = -1, bv = -999;
      for (let c = 0; c < 3; c++) { if (cov.cnt[c][k] < 2) continue; const m = cov.sum[c][k] / cov.cnt[c][k] - (c === 2 ? 3 : 0); if (m > bv) { bv = m; best = c; } }
      if (best < 0) continue;
      const py = (cov.gy - 1 - j) * 4;
      if (bv < RSRP_USABLE) { g.fillStyle = DEAD_COLOR; g.fillRect(i * 4, py, 4, 4); continue; }
      const q = Math.min(1, Math.max(0.15, (bv - RSRP_USABLE) / 30));
      const [r, gg, b] = cols[best];
      g.fillStyle = `rgba(${r},${gg},${b},${(0.12 + 0.38 * q).toFixed(3)})`;
      g.fillRect(i * 4, py, 4, 4);
    }
    this.covTex.needsUpdate = true;
  }
  _hex(h) { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }

  carColor(v, out) {
    const T = this.T;
    if (this.lens === 'network') {
      const m = v.modem;
      if (m.state === 'switching') return out.set(0xffffff);
      if (!m.up) return out.set(0x64748b);
      return out.set(CARRIERS[m.active].color);
    }
    if (v.mission === 'service') return out.set(LEVEL_COLOR.service);
    return out.set(LEVEL_COLOR[v.ai.level]);
  }

  tagFor(v) {
    const ai = v.ai;
    if (this.lens === 'network') {
      const m = v.modem;
      const st = m.state === 'switching' ? 'switching profile…' : m.up ? `${CARRIERS[m.active].id} · ${Math.round(m.rsrp[m.active])} dBm` : `no service · ${(m.buffer / 1000).toFixed(1)} KB queued`;
      return { text: v.name, sub: st, color: m.state === 'switching' ? '#ffffff' : m.up ? CARRIERS[m.active].color : '#94a3b8' };
    }
    if (this.lens === 'data') {
      const mode = ai.level === 'alert' ? 'alert stream 1 Hz' : ai.level === 'watch' ? 'watch 0.2 Hz' : 'heartbeat';
      return { text: v.name, sub: mode, color: LEVEL_COLOR[ai.level] };
    }
    if (v.mission === 'service') return { text: v.name, sub: `in service at ${v.depot?.name || 'depot'}`, color: LEVEL_COLOR.service };
    if (ai.cause >= 0) {
      const c = COMPONENTS[ai.cause];
      const eta = ai.eta != null && ai.level === 'alert' ? ` · limit ~${Math.max(1, Math.round(ai.eta))} min` : '';
      return { text: `${v.name}  ${Math.round(ai.risk)}`, sub: `${c.label}${eta}${v.mission === 'to-depot' ? ' · to depot' : ''}`, color: LEVEL_COLOR[ai.level] };
    }
    return { text: v.name, sub: `${Math.round(v.pid.speed)} km/h · risk ${Math.round(ai.risk)}`, color: '#cbd5e1' };
  }

  showTag(i) {
    const v = this.fleet.vehicles[i];
    if (i === this.selected || i === this.hovered) return true;
    if (this.lens === 'health') return v.ai.level !== 'ok' || v.mission !== 'job';
    if (this.lens === 'network') return v.modem.state === 'switching' || !v.modem.up;
    return v.ai.level === 'alert';
  }

  spawnPacket(p, budgetOk) {
    const v = this.fleet.vehicles[p.v];
    const important = p.type === 'alert' || p.type === 'freeze' || p.type === 'flush' || p.type === 'watch';
    if (this.lens === 'health' && !important) return;
    if (!important && !budgetOk) return;
    const slot = this.packets.find((q) => q.t >= 1);
    if (!slot) return;
    // Fly to the nearest site of the carrier it went out on.
    let best = null, bd = 1e9;
    for (const t of this.towers) {
      const tt = TOWERS[this.towers.indexOf(t)];
      if (tt.c !== p.c) continue;
      const d = Math.hypot(tt.x - v.x, tt.y - v.y);
      if (d < bd) { bd = d; best = t; }
    }
    if (!best) return;
    slot.a.set(v.x * S, v.y * S, 0.0025);
    slot.b.copy(best.userData.top);
    slot.t = 0;
    const col = { gps: 0x7dd3fc, heartbeat: 0x5eead4, scan: 0x5eead4, watch: 0xfbbf24, alert: 0xfb7185, freeze: 0xf43f5e, flush: 0x60a5fa }[p.type] ?? 0xffffff;
    slot.m.material.color.setHex(col);
    slot.big = p.type === 'freeze' || p.type === 'flush';
    slot.m.visible = true;
  }

  update(dt, swayDt) {
    const T = this.T, f = this.fleet;
    this.swayT += swayDt;
    this.userYaw = Math.max(-0.6, Math.min(0.6, this.userYaw));
    this.spin.rotation.z = this.userYaw + Math.sin(this.swayT * 0.25) * 0.07;
    this.tilt.rotation.x = -TILT + Math.sin(this.swayT * 0.17) * 0.025;
    const time = performance.now() / 1000;

    // Coverage texture, at most twice a second.
    this.covClock += dt;
    if (this.cov.visible && this.covClock > 0.5 && f.coverage.version !== this.covVersion) { this.covClock = 0; this.covVersion = f.coverage.version; this.drawCoverage(); }

    this.towers.forEach((t, i) => {
      const u = t.userData, hot = f.telco.congested(i);
      const k = ((time * (hot ? 1.4 : 0.6) + u.phase) % 1);
      u.ring.scale.setScalar(1 + k * (hot ? 5 : 3.5));
      u.ring.material.opacity = (hot ? 0.85 : 0.55) * (1 - k);
      u.ring.material.color.set(hot ? 0xf97316 : CARRIERS[TOWERS[i].c].color);
    });

    f.vehicles.forEach((v, i) => {
      const c = this.cars[i];
      c.g.position.set(v.x * S, v.y * S, 0);
      // Offset to the right-hand side of the road so opposing traffic doesn't overlap.
      const nx = Math.sin(v.heading), ny = -Math.cos(v.heading);
      c.g.position.x += nx * 0.0012; c.g.position.y += ny * 0.0012;
      let dy = v.heading - c.yawG.rotation.z; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      c.yawG.rotation.z += dy * Math.min(1, dt * 10);
      this.carColor(v, this._c);
      c.body.material.emissive.copy(this._c).multiplyScalar(this.lens === 'health' && v.ai.level === 'ok' && v.mission === 'job' ? 0.15 : 0.55);
      c.body.material.color.copy(this._c).lerp(this._white, 0.35);
      if (c.mats) {
        // Real paint stays visible; a status (or carrier) tint is added as emissive light.
        const calm = this.lens === 'health' && v.ai.level === 'ok' && v.mission === 'job';
        for (const mt of c.mats) { mt.emissive.copy(this._c); mt.emissiveIntensity = calm ? 0.05 : 0.42; }
        c.puck.material.color.copy(this._c); c.puck.material.opacity = calm ? 0.16 : 0.7;
      }

      // Uplink rate (bytes/s of sim time, smoothed) for the data lens.
      const sent = v.modem.bytes[0] + v.modem.bytes[1] + v.modem.bytes[2];
      const db = sent - c.lastBytes; c.lastBytes = sent;
      if (this.simSpeed > 0 && dt > 0) c.rate += (db / (dt * this.simSpeed) - c.rate) * Math.min(1, dt * 1.5);

      let target = 0;
      if (this.lens === 'health') target = v.mission === 'service' ? 0.12 : v.ai.risk / 100;
      else if (this.lens === 'data') target = Math.min(1, Math.sqrt(Math.max(0, c.rate) / 160));
      c.h += (target * COL_MAX - c.h) * Math.min(1, dt * 4);
      const show = c.h > 0.0004;
      c.col.visible = c.cap.visible = show;
      c.col.scale.z = Math.max(0.0001, c.h);
      c.cap.position.z = 0.0022 + c.h;
      const colCol = this.lens === 'data' ? this._c.set(v.ai.level === 'alert' ? 0xfb7185 : v.ai.level === 'watch' ? 0xfbbf24 : 0x5eead4) : this._c;
      c.col.material.color.copy(colCol); c.cap.material.color.copy(colCol);
      if (v.mission === 'to-depot') { const k = 0.6 + 0.4 * Math.sin(time * 6); c.cap.scale.setScalar(0.8 + k * 0.6); } else c.cap.scale.setScalar(1);

      const sliced = this.lens !== 'health' && !!v.slice && v.modem.active === 0;
      c.ring.visible = i === this.selected || i === this.hovered || sliced;
      c.ring.material.color.set(i === this.selected ? 0xffffff : i === this.hovered ? 0x94a3b8 : SLICE_COLOR);
      if (c.ring.visible) c.ring.scale.setScalar(1 + 0.08 * Math.sin(time * 4));

      // Labels: rebuild the sprite only when its text changes.
      const want = this.showTag(i);
      if (want) {
        const t = this.tagFor(v);
        const key = t.text + '|' + t.sub + '|' + t.color + '|' + (i === this.selected);
        if (key !== c.tagText) {
          if (c.tag) { c.g.remove(c.tag); disposeTree(c.tag); }
          c.tag = label(T, t.text, { sub: t.sub, color: t.color, height: i === this.selected ? 0.0056 : 0.0044, bg: 'rgba(6,10,20,0.78)', subColor: '#cbd5e1' });
          c.tag.center.set(0.5, 0);
          c.g.add(c.tag); c.tagText = key;
        }
        c.tag.position.set(0, 0, 0.0042 + c.h + 0.0016);
        c.tag.visible = true;
      } else if (c.tag) c.tag.visible = false;

      // Route line to the depot.
      const rl = this.routeLines.get(i);
      if (v.mission === 'to-depot' && v.route) {
        const key = v.route.join(',') + '|' + v.to;
        if (!rl || rl.key !== key) {
          if (rl) { this.spin.remove(rl.line); disposeTree(rl.line); }
          const pts = [new T.Vector3(v.x * S, v.y * S, 0.0006), ...[v.to, ...v.route].map((n) => new T.Vector3(f.city.nodes[n].x * S, f.city.nodes[n].y * S, 0.0006))];
          const line = new T.Line(new T.BufferGeometry().setFromPoints(pts), new T.LineDashedMaterial({ color: 0xfbbf24, dashSize: 0.0016, gapSize: 0.001, transparent: true, opacity: 0.9 }));
          line.computeLineDistances();
          this.spin.add(line); this.routeLines.set(i, { line, key });
        } else {
          const pos = rl.line.geometry.attributes.position;
          pos.setXYZ(0, v.x * S, v.y * S, 0.0006); pos.needsUpdate = true;
          rl.line.computeLineDistances();
        }
      } else if (rl) { this.spin.remove(rl.line); disposeTree(rl.line); this.routeLines.delete(i); }
    });

    // Packets: drain the sim's queue; routine packets are sampled to a budget so 60x stays legible.
    this.packetBudget = Math.min(6, this.packetBudget + dt * (this.lens === 'health' ? 0 : 28));
    for (const p of f.packets) {
      const ok = this.packetBudget >= 1;
      if (ok && p.type !== 'alert' && p.type !== 'freeze' && p.type !== 'flush' && p.type !== 'watch') this.packetBudget -= 1;
      this.spawnPacket(p, ok);
    }
    f.packets.length = 0;
    for (const q of this.packets) {
      if (q.t >= 1) continue;
      q.t = Math.min(1, q.t + dt / PACKET_S);
      const k = q.t;
      q.m.position.lerpVectors(q.a, q.b, k);
      q.m.position.z += Math.sin(k * Math.PI) * 0.006;
      q.m.scale.setScalar((q.big ? 1.8 : 1) * (1 - 0.3 * k));
      q.m.material.opacity = k < 0.85 ? 1 : (1 - k) / 0.15;
      if (q.t >= 1) q.m.visible = false;
    }
  }

  dispose() { disposeTree(this.group); }
}

export { DISTRICTS };
