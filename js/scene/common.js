// Shared scene helpers: text label sprites (canvas textures, so labels sit in 3D at a real depth
// instead of in a DOM overlay), the colour ramp, and disposal.
//
// Units are metres on a 0.12 m-tall virtual display; z = 0 is the glass, +z toward the viewer.

/** A text label as a sprite. `height` is the line height in metres; align is left|center|right. */
export function label(THREE, text, { height = 0.0048, color = '#e8eef9', sub = null, subColor = '#8d9bb5', bg = null, align = 'center', weight = 600 } = {}) {
  const c = document.createElement('canvas');
  const g = c.getContext('2d');
  const f1 = 44, f2 = 30, pad = bg ? 14 : 4;
  g.font = `${weight} ${f1}px system-ui, Segoe UI, sans-serif`;
  let w = g.measureText(text).width;
  if (sub) { g.font = `500 ${f2}px system-ui, Segoe UI, sans-serif`; w = Math.max(w, g.measureText(sub).width); }
  c.width = Math.ceil(w + pad * 2);
  c.height = sub ? f1 + f2 + pad * 2 + 8 : f1 + pad * 2 + 6;
  if (bg) { g.fillStyle = bg; g.beginPath(); g.roundRect(0, 0, c.width, c.height, 12); g.fill(); }
  g.textBaseline = 'top';
  const x = align === 'left' ? pad : align === 'right' ? c.width - pad : c.width / 2;
  g.textAlign = align;
  g.font = `${weight} ${f1}px system-ui, Segoe UI, sans-serif`; g.fillStyle = color;
  g.fillText(text, x, pad);
  if (sub) { g.font = `500 ${f2}px system-ui, Segoe UI, sans-serif`; g.fillStyle = subColor; g.fillText(sub, x, pad + f1 + 8); }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.anisotropy = 4;
  // Labels draw last and over the geometry, so axis ticks behind a terrain stay readable.
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: false }));
  const h = height * c.height / (f1 + pad * 2 + 6);
  s.scale.set(h * c.width / c.height, h, 1);
  s.center.set(align === 'left' ? 0 : align === 'right' ? 1 : 0.5, 0.5);
  s.renderOrder = 10;
  return s;
}

// A perceptual-ish ramp from deep blue through teal and green to warm yellow and orange: reads on
// a black panel at both ends.
const STOPS = ['#2b3a8c', '#2a7fc0', '#20b5a8', '#7ad151', '#f2d33c', '#ff8a3d'];
let _stops = null;
export function ramp(THREE, t, out = new THREE.Color()) {
  if (!_stops) _stops = STOPS.map((h) => new THREE.Color(h));
  t = Math.min(1, Math.max(0, t)) * (_stops.length - 1);
  const i = Math.min(_stops.length - 2, Math.floor(t));
  return out.copy(_stops[i]).lerp(_stops[i + 1], t - i);
}
export const rampCss = () => `linear-gradient(90deg, ${STOPS.join(', ')})`;

/** A thin box (for axes and grid rules). */
export function rule(THREE, w, h, d, color, opacity = 1) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshBasicMaterial({ color, transparent: opacity < 1, opacity }));
  return m;
}

export function disposeTree(obj) {
  obj.traverse((o) => {
    o.geometry?.dispose();
    const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
    for (const m of mats) { m.map?.dispose(); m.dispose(); }
  });
}
