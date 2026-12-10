"""Generate and rig a character with Tripo's v3 API, then download the rigged GLB.

  python tools/tripo.py NAME "prompt" [--out assets/_raw] [--faces 40000] [--negative "..."] [--static]

Prints the account balance before and after (1 credit = US$0.01).
Steps (characters): text-to-model -> rig-check (free) -> rig (biped, Mixamo bone names, GLB) -> download.
With --static (props, vehicles): text-to-model -> download.
Writes OUT/NAME.glb and OUT/NAME.json (task ids, prompt, credits used). The API key comes from
the BLENDERMCP_TRIPO_API_KEY or TRIPO_API_KEY environment variable (or, on Windows, the user
environment in the registry); it is never printed or written to disk.

Prompts must describe original designs: no real people, brands, logos or existing game characters.
"""
import argparse, json, os, sys, time, urllib.request, urllib.error

API = 'https://openapi.tripo3d.ai/v3'


def api_key():
    for k in ('BLENDERMCP_TRIPO_API_KEY', 'TRIPO_API_KEY'):
        if os.environ.get(k):
            return os.environ[k]
    if os.name == 'nt':
        import winreg
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, 'Environment') as h:
            for k in ('BLENDERMCP_TRIPO_API_KEY', 'TRIPO_API_KEY'):
                try:
                    return winreg.QueryValueEx(h, k)[0]
                except OSError:
                    pass
    sys.exit('No Tripo API key: set BLENDERMCP_TRIPO_API_KEY')


KEY = api_key()


def call(method, path, body=None):
    req = urllib.request.Request(API + path, method=method, headers={'Authorization': 'Bearer ' + KEY, 'Content-Type': 'application/json'},
                                 data=json.dumps(body).encode() if body is not None else None)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            d = json.load(r)
    except urllib.error.HTTPError as e:
        sys.exit(f'{method} {path} -> HTTP {e.code}: {e.read().decode()[:300]}')
    if d.get('code') != 0:
        sys.exit(f'{method} {path} -> {d}')
    return d['data']


def balance():
    """Credits left on the account (1 credit = US$0.01)."""
    try:
        return float(call('GET', '/account/balance').get('balance'))
    except SystemExit:
        return None


def wait(task_id, label):
    t0 = time.time()
    print(f'  {label}: task {task_id}', flush=True)
    last = None
    while True:
        d = call('GET', f'/tasks/{task_id}')
        st = d.get('status')
        now = (st, d.get('progress'))
        if now != last:
            print(f'  {label}: {st} {d.get("progress", "")}% at {time.time() - t0:.0f}s', flush=True)
            last = now
        if st == 'success':
            print(f'  {label}: done in {time.time() - t0:.0f}s, credits {d.get("credits_consumed")}', flush=True)
            return d
        if st in ('failed', 'cancelled', 'banned', 'expired'):
            sys.exit(f'  {label}: {st} {d.get("error_code")} {d.get("error_message")}')
        time.sleep(5)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('name'); ap.add_argument('prompt')
    ap.add_argument('--out', default='assets/_raw')
    ap.add_argument('--faces', type=int, default=40000)
    ap.add_argument('--negative', default='weapon, gun, logo, text, letters, multiple people, base, pedestal, platform')
    ap.add_argument('--static', action='store_true', help='a prop or vehicle: skip rigging, save the textured model')
    ap.add_argument('--texture', default='detailed', help='standard is cheaper; fine for peds at 512 px')
    ap.add_argument('--rig-task', help='a rig task already started (its script died): wait for it and download, no new charge')
    ap.add_argument('--resume', help='a generation task id already paid for (its script died): wait for it and download, no new charge')
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    log = {'name': a.name, 'prompt': a.prompt, 'negative': a.negative}
    b0 = balance()
    print(f'{a.name}: balance {b0} credits', flush=True)

    print(f'{a.name}: generating', flush=True)
    if a.resume:
        gen = {'task_id': a.resume}
    else:
        gen = call('POST', '/generation/text-to-model', {
            'prompt': a.prompt, 'negative_prompt': a.negative, 'model': 'v3.1-20260211',
            'texture': True, 'pbr': True, 'texture_quality': a.texture, 'face_limit': a.faces,
        })
    log['generate_task'] = gen['task_id']
    g = wait(gen['task_id'], 'model')
    log['generate_credits'] = g.get('credits_consumed')

    if a.static:
        out = g.get('output') or {}
        url = out.get('pbr_model') or out.get('model') or out.get('model_url') or out.get('base_model')
        if not url:
            sys.exit(f'  no model url in {list(out)}')
        finish(a, log, url, b0)
        return

    if a.rig_task:
        log['rig_task'] = a.rig_task
        r = wait(a.rig_task, 'rig (resumed)')
        url = (r.get('output') or {}).get('model_url')
        if not url:
            sys.exit(f'  rig returned no model url: {r.get("output")}')
        finish(a, log, url, b0)
        return

    chk = call('POST', '/animations/rig-check', {'input': gen['task_id']})
    c = wait(chk['task_id'], 'rig check')
    out = c.get('output') or {}
    log['rig_check'] = out
    if not out.get('riggable', True):
        sys.exit(f'  not riggable: {out}')

    rig = call('POST', '/animations/rig', {'input': gen['task_id'], 'model': 'v3.0-20260909', 'rig_type': 'biped', 'spec': 'mixamo', 'out_format': 'glb'})
    log['rig_task'] = rig['task_id']
    r = wait(rig['task_id'], 'rig')
    log['rig_credits'] = r.get('credits_consumed')
    url = (r.get('output') or {}).get('model_url')
    if not url:
        sys.exit(f'  rig returned no model url: {r.get("output")}')
    finish(a, log, url, b0)


def finish(a, log, url, b0):
    dst = os.path.join(a.out, a.name + '.glb')
    urllib.request.urlretrieve(url, dst)
    log['file'] = dst; log['kb'] = round(os.path.getsize(dst) / 1024)
    b1 = balance()
    if b0 is not None and b1 is not None:
        log['credits_spent'] = round(b0 - b1, 2); log['balance_after'] = b1
        print(f'{a.name}: spent {b0 - b1:.0f} credits (${(b0 - b1) / 100:.2f}), {b1:.0f} left', flush=True)
    with open(os.path.join(a.out, a.name + '.json'), 'w', encoding='utf-8') as f:
        json.dump(log, f, indent=2)
    print(f'{a.name}: saved {dst} ({log["kb"]} KB)', flush=True)


if __name__ == '__main__':
    main()
