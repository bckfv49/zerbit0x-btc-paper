"""Known service stops from systemd, plus observed gaps in status publication."""
from datetime import datetime
import json
from pathlib import Path
import time

def moscow(day, clock):
    return int(datetime.fromisoformat(f'2026-12-{day}T{clock}+03:00').timestamp())

RESTART = moscow(14, '23:27:34')
STOPPED = {
    'fast-replica': moscow(13, '19:10:48'),
    'fast-v3': moscow(13, '19:10:49'),
    'replica': moscow(14, '08:35:39'),
    'latency-v3': moscow(14, '07:57:15'),
    'gravia-replica': moscow(13, '17:32:36'),
    'gravia-v3': moscow(13, '17:35:38')
}
FILE = Path('/var/cache/pulse-dashboard/coverage.json')
cache = json.loads(FILE.read_text()) if FILE.exists() else {}
now = int(time.time())

def coverage(service, status):
    state = cache.setdefault(service, {'gaps': []})
    seen = int(status['time']/1000)
    prior = state.get('last', seen)
    if seen-prior > 90:
        state['gaps'].append([prior,seen,'нет статуса'])
    state['last'] = max(seen,prior)
    # A quiet strategy can have a healthy book. Use readiness checks, not fills.
    session = status.get('session',{})
    history = state.setdefault('checks',[])
    pair = [seen,session.get('samples',0),session.get('readySamples',0)]
    if history and (pair[1]<history[-1][1] or pair[2]<history[-1][2] or seen-prior>90):
        history.clear()
    if not history or seen>history[-1][0]:
        history.append(pair)
    while len(history)>1 and history[0][0]<seen-300:
        history.pop(0)
    checks=pair[1]-history[0][1]
    span=seen-history[0][0]
    ratio=round((pair[2]-history[0][2])*100/checks,1) if checks>0 and span>=30 else None
    valid = session.get('readySamples',0)
    if valid > state.get('samples',0) or status.get('ready'):
        state['lastReady'] = seen
    state['samples'] = valid
    gaps = list(state['gaps'])
    if service in STOPPED:
        gaps.insert(0,[STOPPED[service],RESTART,'остановка по таймеру'])
    if now-seen>45:
        gaps.append([seen,now,'нет статуса'])
    return dict(gaps=gaps, readyPercent=ratio, readySpan=span, spotTime=status.get('spotRx'), lastReady=state.get('lastReady'), service=service)

def save_coverage():
    import os
    tmp=FILE.with_suffix(f'.{os.getpid()}.tmp')
    tmp.write_text(json.dumps(cache))
    tmp.replace(FILE)

