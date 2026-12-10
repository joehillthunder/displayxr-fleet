"""Run the Tripo jobs in tools/jobs.json through tools/tripo.py, a few at a time.

  python tools/run_jobs.py [--only kai,mira] [--kind fighter] [--workers 4]

Skips a job whose assets/_raw/NAME.glb already exists. Fighters get a detailed texture and a rig;
crowd and prop jobs are static with a standard texture. Each job logs to assets/_raw/NAME.log.
"""
import argparse, json, os, re, subprocess, sys
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
RAW = os.path.join(HERE, '..', 'assets', '_raw')


def run(job, spec):
    name, kind = job['name'], job['kind']
    if os.path.exists(os.path.join(RAW, name + '.glb')):
        return f'{name}: already there'
    style = spec[kind + '_style']
    prompt = f"{style} {job['prompt']}" if kind == 'fighter' else f"{job['prompt']} {style}"
    cmd = [sys.executable, os.path.join(HERE, 'tripo.py'), name, prompt, '--out', RAW]
    if kind == 'fighter':
        cmd += ['--texture', 'detailed', '--faces', '40000']
    elif kind == 'vehicle':
        cmd += ['--static', '--texture', 'detailed', '--faces', '20000', '--negative', 'logo, text, letters, livery graphics, multiple objects, people, base, pedestal, platform']
    else:
        cmd += ['--static', '--texture', 'standard', '--faces', '20000' if kind == 'prop' else '12000',
                '--negative', 'logo, text, letters, multiple objects, base, pedestal, platform' if kind == 'prop' else 'logo, text, letters, multiple people, base, pedestal']
    for attempt in range(4):
        # never pay twice: a generation (or rig) already started is resumed from the log
        logf = os.path.join(RAW, name + '.log')
        prev = open(logf, encoding='utf-8').read() if os.path.exists(logf) else ''
        gen = re.findall(r'  model: task (\S+)', prev)
        rig = re.findall(r'  rig: task (\S+)', prev)
        extra = []
        if gen:
            extra = ['--resume', gen[-1]]
            if rig and attempt == 0 and not re.search(r'rig: (failed|cancelled|expired)', prev.split(rig[-1])[-1]):
                extra += ['--rig-task', rig[-1]]
        with open(logf, 'a', encoding='utf-8') as log:
            r = subprocess.run(cmd + extra, stdout=log, stderr=subprocess.STDOUT, cwd=os.path.join(HERE, '..'))
        if r.returncode == 0:
            return f'{name}: ok'
    return f'{name}: FAILED (see {name}.log)'


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--only'); ap.add_argument('--kind'); ap.add_argument('--workers', type=int, default=4)
    a = ap.parse_args()
    spec = json.load(open(os.path.join(HERE, 'jobs.json'), encoding='utf-8'))
    jobs = spec['jobs']
    if a.only:
        keep = set(a.only.split(','))
        jobs = [j for j in jobs if j['name'] in keep]
    if a.kind:
        jobs = [j for j in jobs if j['kind'] in a.kind.split(',')]
    os.makedirs(RAW, exist_ok=True)
    with ThreadPoolExecutor(a.workers) as ex:
        for msg in ex.map(lambda j: run(j, spec), jobs):
            print(msg, flush=True)


if __name__ == '__main__':
    main()
