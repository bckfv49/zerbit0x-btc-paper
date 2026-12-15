"""Run locally on the Linux VPS with permission to read the paper ledgers."""
import json
from pathlib import Path
import subprocess
import time

live = 'competition down fast-replica fast-v3 gravia-replica gravia-v3 late latency-v3 replica replica-twap vega-paper paper gravia-twap article-shadow paired-v2 paper-filter@maker paper-filter@taker taker-latency@0 taker-latency@750'.split()
now = int(time.time()*1000)
problems = []
for name in live:
    unit = 'zerbit-' + name + '.service'
    fields = 'ActiveState,SubState,UnitFileState,RuntimeMaxUSec,Restart,MainPID,NRestarts'
    result = subprocess.check_output(['systemctl', 'show', '--property='+fields, unit], text=True)
    state = dict(line.split('=', 1) for line in result.splitlines())
    expected = dict(ActiveState='active', SubState='running', UnitFileState='enabled',
                    RuntimeMaxUSec='infinity', Restart='always')
    for key, value in expected.items():
        if state.get(key) != value:
            problems.append(f'{unit} {key}={state.get(key)}')
    folder = Path('/var/lib/zerbit-'+name.replace('@','-'))
    try:
        if name == 'gravia-twap':
            with (folder/'twap60.jsonl').open('rb') as f:
                f.seek(max(0,f.seek(0,2)-65536))
                prices = [json.loads(line)['observed_at_ms'] for line in f.readlines()[1:]
                          if line.endswith(b'\n') and b'"event":"price"' in line]
            if not prices or abs(now-prices[-1]) > 30000:
                problems.append('Gravia has no recent price')
        else:
            status = folder/'status.json'
            data = json.loads(status.read_text())
            if now/1000-status.stat().st_mtime>45:
                problems.append(f'{name} stale status')
            if data.get('ends') is not None or data.get('endsAt') is not None:
                problems.append(f'{name} deadline present')
            if 'phase' in data and data['phase']!='collecting':
                problems.append(f'{name} phase={data["phase"]}')
            if name in ('competition','late','down','replica-twap','gravia-v3','gravia-replica'):
                oracle = data.get('twap') or data.get('oracle') or {}
                if not oracle.get('readable') or abs(now-(oracle.get('latest') or 0))>30000:
                    problems.append(f'{name} stale TWAP or missing read access')
    except (OSError,ValueError,KeyError) as error:
        problems.append(f'{unit} {type(error).__name__}')
    print(unit,state['ActiveState'],'PID',state['MainPID'],'restarts',state['NRestarts'])
if problems:
    raise SystemExit('\n'.join(problems))
print(f'OK: {len(live)} continuous services, fresh statuses and TWAP')
