/* The city the fleet drives in: a 12 x 7.8 km road graph (ring highway, two arterials, streets), a
   river valley and a ridge that shadow radio, three fictional carriers' cell sites, two depots, and
   shortest-path routing. Coordinates are kilometres, origin at the centre, +x east, +y north.

   The radio field is a log-distance path-loss model plus smooth shadowing and terrain penalties.
   It is the "ground truth" the vehicles measure; the fleet never reads it directly to make
   decisions. It learns its own coverage map from what the modems report (see esim.js). */

import { mulberry32, valueNoise, clamp } from './rng.js';

export const MAP = { w: 12, h: 7.8 };
export const COLS = 8, ROWS = 7;

export const CARRIERS = [
  // Fictional carriers. Rates are illustrative per-MB IoT prices, not quotes.
  { id: 'A', name: 'Carrier A', role: 'home', color: '#2dd4bf', ratePerMB: 0.35, ref: -60 },
  { id: 'B', name: 'Carrier B', role: 'partner', color: '#a78bfa', ratePerMB: 0.45, ref: -61 },
  { id: 'C', name: 'Carrier C', role: 'roaming', color: '#f59e0b', ratePerMB: 1.4, ref: -55 },
];

// Edition: the etisalat edition (default) names the home profile after the operator and shows its
// network services (js/sim/telco.js); ?brand=generic restores the fully fictional carriers.
// Coverage, sites and rates are the same simulated values in both editions.
export const EDITION = (typeof location !== 'undefined' && new URLSearchParams(location.search).get('brand') === 'generic') ? 'generic' : 'etisalat';
if (EDITION === 'etisalat') {
  // Tier 3 (data) colours of the etisalat design system: the home network wears the brand red.
  Object.assign(CARRIERS[0], { id: 'etisalat', name: 'etisalat', role: 'home', color: '#e10801' });
  Object.assign(CARRIERS[1], { id: 'Partner', name: 'Partner net', role: 'partner', color: '#8b7cf6' });
  Object.assign(CARRIERS[2], { id: 'Roaming', name: 'Roaming', role: 'roaming', color: '#eaaa08' });
}
export const CURRENCY = EDITION === 'etisalat' ? { sym: 'AED ', k: 3.6725 } : { sym: '$', k: 1 };   // AED pegged at 3.6725 per USD

export const TOWERS = [
  { c: 0, x: -3.6, y: 1.7 }, { c: 0, x: 0.6, y: -2.3 }, { c: 0, x: 4.4, y: 0.9 }, { c: 0, x: -0.4, y: 2.9 },
  { c: 1, x: -1.1, y: 0.9 }, { c: 1, x: -4.6, y: -2.3 }, { c: 1, x: 3.1, y: -2.0 }, { c: 1, x: 2.0, y: 3.3 },
  { c: 2, x: 0.3, y: 0.1 },
];
export const RSRP_USABLE = -115;   // dBm: below this the link drops
export const RSRP_GOOD = -105;

export const DISTRICTS = [
  { name: 'HARBOR', x: -4.4, y: -0.6 }, { name: 'DOWNTOWN', x: 0.0, y: 1.6 }, { name: 'THE RIDGE', x: 3.7, y: 2.55 },
  { name: 'INDUSTRIAL', x: 3.4, y: -2.75 }, { name: 'OLD TOWN', x: -3.2, y: 2.75 }, { name: 'RIVERSIDE', x: 0.6, y: -1.05 },
];

const RIDGE = { x: 3.7, y: 2.3, r: 1.9 };
export const riverY = (x) => -0.35 + 0.85 * Math.sin(x * 0.42 + 0.7);
function riverDist(x, y) {
  // Vertical distance is close enough for a gentle curve; scale by the slope for accuracy.
  const dy = Math.abs(y - riverY(x));
  const slope = 0.85 * 0.42 * Math.cos(x * 0.42 + 0.7);
  return dy / Math.sqrt(1 + slope * slope);
}

/** Ground-truth RSRP (dBm) for carrier index c at (x, y). */
export function rsrp(c, x, y) {
  const car = CARRIERS[c];
  let best = -150;
  for (const t of TOWERS) {
    if (t.c !== c) continue;
    const d = Math.max(0.08, Math.hypot(x - t.x, y - t.y));
    const v = car.ref - 35 * Math.log10(d / 0.1);
    if (v > best) best = v;
  }
  best += 5 * valueNoise(x, y, 1.1, 11 + c * 7) + 2 * valueNoise(x, y, 0.35, 41 + c);
  // Terrain: carrier A's sites sit low, so the river valley is its blind spot; carrier B's are
  // shadowed by the ridge. Carrier C (the roaming partner) has one tall macro site.
  if (c === 0) { const d = riverDist(x, y); if (d < 1.0) best -= 17 * (1 - d / 1.0); }
  if (c === 1) { const d = Math.hypot(x - RIDGE.x, y - RIDGE.y); if (d < RIDGE.r) best -= 20 * (1 - d / RIDGE.r); }
  return best;
}

// Map style per edition. The etisalat edition uses a neutral graphite ground (tier 2) so that the
// only saturated colours on the table are data (tier 3) and the brand red.
export const MAPSTYLE = EDITION === 'etisalat' ? {
  bg: '#0b0c0f', contour: 'rgba(255,255,255,0.05)', park: 'rgba(70,150,100,0.14)', river: '#0f2232', riverEdge: 'rgba(140,190,230,0.28)',
  road: { street: '#23262d', arterial: '#2f333c', highway: '#41464f' }, lane: 'rgba(255,255,255,0.24)', label: 'rgba(255,255,255,0.26)', scale: 'rgba(255,255,255,0.55)',
  font: '"Inter", "Helvetica Neue", Arial, sans-serif',
} : {
  bg: '#0a1020', contour: 'rgba(120,140,190,0.13)', park: 'rgba(46,120,80,0.18)', river: '#123a5c', riverEdge: 'rgba(80,160,230,0.35)',
  road: { street: '#25324a', arterial: '#2f3d56', highway: '#3a4a66' }, lane: 'rgba(255,214,120,0.22)', label: 'rgba(141,155,181,0.42)', scale: 'rgba(141,155,181,0.6)',
  font: 'system-ui, Segoe UI, sans-serif',
};

export const ROAD = {
  highway: { speed: 88, width: 0.16, color: '#3a4a66' },
  arterial: { speed: 58, width: 0.11, color: '#2f3d56' },
  street: { speed: 38, width: 0.07, color: '#25324a' },
};

/** Build the road graph. Same seed, same city. */
export function buildCity(seed = 7) {
  const rand = mulberry32(seed);
  const nodes = [];
  for (let j = 0; j < ROWS; j++) {
    for (let i = 0; i < COLS; i++) {
      const ring = i === 0 || j === 0 || i === COLS - 1 || j === ROWS - 1;
      const jx = ring ? 0 : (rand() - 0.5) * 0.3, jy = ring ? 0 : (rand() - 0.5) * 0.24;
      nodes.push({ id: nodes.length, i, j, x: -5.25 + 1.5 * i + jx, y: -3.3 + 1.1 * j + jy, adj: [] });
    }
  }
  const at = (i, j) => nodes[j * COLS + i];
  const edges = [];
  const addEdge = (a, b, kind) => {
    const e = { id: edges.length, a: a.id, b: b.id, kind, len: Math.hypot(a.x - b.x, a.y - b.y) };
    edges.push(e);
    a.adj.push({ to: b.id, e: e.id }); b.adj.push({ to: a.id, e: e.id });
  };
  const kindOf = (i0, j0, i1, j1) => {
    if ((j0 === j1 && (j0 === 0 || j0 === ROWS - 1)) || (i0 === i1 && (i0 === 0 || i0 === COLS - 1))) return 'highway';
    if ((j0 === j1 && j0 === 3) || (i0 === i1 && i0 === 3)) return 'arterial';
    return 'street';
  };
  for (let j = 0; j < ROWS; j++) for (let i = 0; i < COLS; i++) {
    if (i < COLS - 1) addEdge(at(i, j), at(i + 1, j), kindOf(i, j, i + 1, j));
    if (j < ROWS - 1) addEdge(at(i, j), at(i, j + 1), kindOf(i, j, i, j + 1));
  }
  // Knock out some streets for an organic grid, keeping every node at degree >= 2 and the graph
  // connected.
  const removed = new Set();
  const order = edges.filter((e) => e.kind === 'street').map((e) => e.id).sort(() => rand() - 0.5);
  for (const id of order) {
    if (removed.size >= 14) break;
    const e = edges[id], A = nodes[e.a], B = nodes[e.b];
    const degA = A.adj.filter((n) => !removed.has(n.e)).length, degB = B.adj.filter((n) => !removed.has(n.e)).length;
    if (degA <= 2 || degB <= 2) continue;
    removed.add(id);
    if (!connected(nodes, removed)) removed.delete(id);
  }
  for (const n of nodes) n.adj = n.adj.filter((a) => !removed.has(a.e));
  const live = edges.filter((e) => !removed.has(e.id));
  const depots = [
    { name: 'Depot West', node: at(1, 1).id },
    { name: 'Depot East', node: at(6, 5).id },
  ];
  for (const d of depots) { d.x = nodes[d.node].x; d.y = nodes[d.node].y; }
  return { nodes, edges, live, removed, depots, at };
}

function connected(nodes, removed) {
  const seen = new Set([0]), q = [0];
  while (q.length) {
    const n = nodes[q.pop()];
    for (const a of n.adj) if (!removed.has(a.e) && !seen.has(a.to)) { seen.add(a.to); q.push(a.to); }
  }
  return seen.size === nodes.length;
}

/** Shortest path by length: returns { nodes: [ids], km } from `from` to `to`. */
export function route(city, from, to) {
  const N = city.nodes.length, dist = new Float64Array(N).fill(Infinity), prev = new Int32Array(N).fill(-1), done = new Uint8Array(N);
  dist[from] = 0;
  for (;;) {
    let u = -1, best = Infinity;
    for (let i = 0; i < N; i++) if (!done[i] && dist[i] < best) { best = dist[i]; u = i; }
    if (u < 0 || u === to) break;
    done[u] = 1;
    for (const a of city.nodes[u].adj) {
      const nd = dist[u] + city.edges[a.e].len;
      if (nd < dist[a.to]) { dist[a.to] = nd; prev[a.to] = u; }
    }
  }
  const path = [];
  for (let v = to; v >= 0; v = prev[v]) { path.unshift(v); if (v === from) break; }
  return { nodes: path, km: dist[to] };
}

/** Paint the base map into a 2-D canvas context of size W x H. */
export function drawBase(city, g, W, H) {
  const px = (x) => (x + MAP.w / 2) / MAP.w * W, py = (y) => (MAP.h / 2 - y) / MAP.h * H, pk = W / MAP.w;
  const M = MAPSTYLE;
  g.fillStyle = M.bg; g.fillRect(0, 0, W, H);
  // Ridge contours.
  g.strokeStyle = M.contour; g.lineWidth = 2;
  for (let k = 1; k <= 5; k++) { g.beginPath(); g.ellipse(px(RIDGE.x), py(RIDGE.y), RIDGE.r * pk * k / 5, RIDGE.r * pk * k / 6.2, 0.3, 0, Math.PI * 2); g.stroke(); }
  // Parks.
  g.fillStyle = M.park;
  for (const [x, y, w, h] of [[-2.1, 2.2, 1.0, 0.6], [1.6, 0.4, 0.8, 0.55], [-4.7, 0.8, 0.9, 0.5]]) g.fillRect(px(x), py(y), w * pk, h * pk);
  // River.
  g.strokeStyle = M.river; g.lineWidth = 0.34 * pk; g.lineCap = 'round';
  g.beginPath();
  for (let x = -6.2; x <= 6.2; x += 0.1) { const X = px(x), Y = py(riverY(x)); if (x === -6.2) g.moveTo(X, Y); else g.lineTo(X, Y); }
  g.stroke();
  g.strokeStyle = M.riverEdge; g.lineWidth = 2; g.stroke();
  // Roads, widest last so the highway sits on top.
  for (const kind of ['street', 'arterial', 'highway']) {
    const r = ROAD[kind];
    g.strokeStyle = M.road[kind]; g.lineWidth = r.width * pk; g.lineCap = 'round';
    g.beginPath();
    for (const e of city.live) {
      if (e.kind !== kind) continue;
      const A = city.nodes[e.a], B = city.nodes[e.b];
      g.moveTo(px(A.x), py(A.y)); g.lineTo(px(B.x), py(B.y));
    }
    g.stroke();
    if (kind === 'highway') {
      g.strokeStyle = M.lane; g.lineWidth = 1.5; g.setLineDash([10, 10]); g.stroke(); g.setLineDash([]);
    }
  }
  // District names, faint, painted into the ground.
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.font = `600 ${Math.round(0.2 * pk)}px ${M.font}`;
  g.fillStyle = M.label;
  for (const d of DISTRICTS) { g.save(); g.translate(px(d.x), py(d.y)); g.fillText(d.name.split('').join(' '), 0, 0); g.restore(); }
  // 1 km scale bar.
  g.fillStyle = M.scale; g.fillRect(px(-5.8), py(-3.72), pk, 3);
  g.font = `500 ${Math.round(0.14 * pk)}px ${M.font}`; g.textAlign = 'left';
  g.fillText('1 km', px(-5.8) + pk + 8, py(-3.72));
}

/** Fraction of road length where each carrier (and the best of all three) is usable: a sanity stat. */
export function coverageStats(city, step = 0.05) {
  const ok = [0, 0, 0], best = [0], total = [0];
  for (const e of city.live) {
    const A = city.nodes[e.a], B = city.nodes[e.b], n = Math.max(1, Math.round(e.len / step));
    for (let k = 0; k < n; k++) {
      const t = (k + 0.5) / n, x = A.x + (B.x - A.x) * t, y = A.y + (B.y - A.y) * t;
      const r = [0, 1, 2].map((c) => rsrp(c, x, y));
      r.forEach((v, c) => { if (v >= RSRP_USABLE) ok[c]++; });
      if (Math.max(...r) >= RSRP_USABLE) best[0]++;
      total[0]++;
    }
  }
  return { A: ok[0] / total[0], B: ok[1] / total[0], C: ok[2] / total[0], any: best[0] / total[0] };
}

export { clamp };
