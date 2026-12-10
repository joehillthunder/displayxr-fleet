/* Tripo models (assets/manifest.json, prepped by tools/prep_assets.py): vehicles, cell masts,
   depots and the city's buildings and palms. Each model is wrapped into the table's frame (z up,
   front along +x, base on z = 0, centred on its footprint), so a caller only scales it.

   Loading is optional: if the manifest or a file is missing, the scene keeps its procedural shapes. */

// The loaders are imported on demand, so a slow CDN delays only the models, never the app's start.

export async function loadModels(THREE, base = 'assets/') {
  let man;
  try {
    const r = await fetch(base + 'manifest.json');
    if (!r.ok) return null;
    man = await r.json();
  } catch { return null; }
  const [{ GLTFLoader }, { DRACOLoader }] = await Promise.all([import('three/addons/loaders/GLTFLoader.js'), import('three/addons/loaders/DRACOLoader.js')]);
  const draco = new DRACOLoader().setDecoderPath('https://cdn.jsdelivr.net/npm/three@0.161.0/examples/jsm/libs/draco/gltf/');
  const loader = new GLTFLoader().setDRACOLoader(draco);
  const out = {};
  await Promise.all(Object.entries(man).map(async ([name, m]) => {
    try { out[name] = wrap(THREE, (await loader.loadAsync(base + m.file)).scene); }
    catch (e) { console.warn('[fleet] model failed', name, e); }
  }));
  console.info(`[fleet] models loaded: ${Object.keys(out).sort().join(', ')}`);
  return out;
}

function wrap(THREE, scene) {
  scene.rotation.set(Math.PI / 2, 0, 0);            // glTF y-up -> z-up; glTF +z (front) -> -y
  const turn = new THREE.Group(); turn.rotation.z = Math.PI / 2; turn.add(scene);   // front -> +x
  const root = new THREE.Group(); root.add(turn);
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const c = box.getCenter(new THREE.Vector3());
  turn.position.set(-c.x, -c.y, -box.min.z);
  const size = box.getSize(new THREE.Vector3());    // x: length (front axis), y: width, z: height
  scene.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = o.receiveShadow = false;
    for (const mt of [].concat(o.material)) if (mt.map) mt.map.anisotropy = 4;
  });
  return { root, size };
}

/** A copy scaled so that its length (axis 'x'), width ('y') or height ('z') is `target` metres.
    With own = true the copy gets its own materials (for per-object tinting). */
export function place(t, target, axis = 'x', own = false) {
  const r = t.root.clone(true);
  r.scale.setScalar(target / Math.max(1e-6, t.size[axis]));
  if (own) r.traverse((o) => { if (o.isMesh) o.material = Array.isArray(o.material) ? o.material.map((m) => m.clone()) : o.material.clone(); });
  return r;
}
