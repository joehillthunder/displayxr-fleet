"""Prep every Tripo model in assets/_raw with Blender and write assets/manifest.json.

  python tools/prep_assets.py [--only van,mast]

Uses tools/blender/prep_prop.py (from displayxr-street-brawl): join, base on y = 0, decimate,
WebP textures, Draco GLB. Tripo exports face +X, so the default yaw is -90 (front to glTF +Z);
YAW overrides it per model after a contact-sheet check (tools/blender/contact_sheet.py).
The scene (js/scene/models.js) scales each model to its slot, so only proportions matter.
"""
import argparse, json, os, subprocess

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, '..')
RAW = os.path.join(ROOT, 'assets', '_raw')
BLENDER = r'C:\Program Files\Blender Foundation\Blender 5.3\blender.exe'

YAW = {'van': 0, 'depot': 0}                       # name -> degrees, when -90 is wrong
TRIS = {'van': 6000, 'truck': 6000, 'svc': 5000, 'mast': 2500, 'depot': 6000, 'palm': 1500}
TEX = {'van': 1024, 'truck': 1024, 'svc': 1024, 'depot': 1024}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--only')
    a = ap.parse_args()
    spec = json.load(open(os.path.join(HERE, 'jobs.json'), encoding='utf-8'))
    only = set(a.only.split(',')) if a.only else None
    man_path = os.path.join(ROOT, 'assets', 'manifest.json')
    man = json.load(open(man_path, encoding='utf-8')) if os.path.exists(man_path) else {}
    for j in spec['jobs']:
        n = j['name']
        src = os.path.join(RAW, n + '.glb')
        if not os.path.exists(src):
            print(f'{n}: no raw model yet, skipped'); continue
        if only and n not in only:
            continue
        meta = json.load(open(os.path.join(RAW, n + '.json'), encoding='utf-8'))
        rel = f'models/{n}.glb'
        cmd = [BLENDER, '-b', '--factory-startup', '-P', os.path.join(HERE, 'blender', 'prep_prop.py'), '--',
               src, os.path.join(ROOT, 'assets', rel), '--tris', str(TRIS.get(n, 4000)), '--tex', str(TEX.get(n, 512)), '--yaw', str(YAW.get(n, -90))]
        out = subprocess.run(cmd, capture_output=True, text=True, encoding='utf-8', errors='replace').stdout
        rep = [l for l in out.splitlines() if l.startswith('PREP ')]
        if not rep:
            raise SystemExit(f'{n} failed:\n{out[-1500:]}')
        r = json.loads(rep[-1][5:])
        print(n, r)
        man[n] = {'file': rel, 'kind': j['kind'], 'size': r.get('size_m'), 'tris': r.get('tris'),
                  'source': 'Tripo v3.1 text-to-model, tools/blender/prep_prop.py', 'tripo_task': meta.get('generate_task')}
    json.dump(man, open(man_path, 'w', encoding='utf-8'), indent=2)
    print('manifest:', ', '.join(sorted(man)))


if __name__ == '__main__':
    main()
