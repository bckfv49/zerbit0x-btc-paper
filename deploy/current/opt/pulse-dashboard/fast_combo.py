"""Forward-only Fast comparison. Do not write to any of the four ledgers."""
import json
import math
import time
from pathlib import Path
from minute import validate

KEY = 'mix|60 с + 10¢'
BASE = 'Replica Fast'
MINUTE = 'm60|' + BASE
PRICE = 'five|Replica Fast · фильтр 10¢'
PATH = Path('/var/lib/pulse-fast-combo/status.json')


def compare(accounts, pending, path=PATH, clock=time.time):
    now = int(clock())
    live = json.loads(path.read_bytes())
    start = validate(live, 'replicaFast', BASE)
    if (live['gate'] != 'replica-fast-60-10-v1'
            or set(live['skips']) != {'minute','cheap','missing','cash'}
            or any(type(x) is not int or x < 0 for x in live['skips'].values())
            or not all(math.isfinite(live[k]) for k in ('balance','open','available'))):
        raise ValueError('bad combo status')
    live['gaps'] = [[max(start,l),h,reason] for l,h,reason in accounts[BASE].get('gaps',[]) if h > start]
    def fresh(v):
        return v and v.get('connected',True) and all(-3000 <= now*1000 - stamp < 45000
                for stamp in (v.get('now',v['time']),v['time']))
    live['connected'] = bool(fresh(live))
    views = [accounts.get(k) for k in (BASE,MINUTE,PRICE)]+[live]
    until = now//300*300
    meta = dict(start=start, through=start, ready=False, waiting=False,
                previous=now<start or 0<=pending.get(BASE,-1)<start)
    if not all(fresh(v) and v['started']<=1000*start for v in views):
        return live, meta
    meta['ready'] = True
    if pending.get(BASE,-1) >= start:
        until = min(until,pending[BASE])
    # Disjoint exclusions. Per market, the sum of the two single-filter
    # accounts should equal base plus the combined account, even for
    # partial fills. Hold comparisons until both sides show the same payout.
    if not live['skips']['cash'] and not live['skips']['missing']:
        tables = [{t:(p,n) for t,p,n in row['points'] if start < t <= until} for row in views]
        for t in sorted(set().union(*tables)):
            (p,n),(a,i),(b,j),(c,k) = (z.get(t,(0,0)) for z in tables)
            if n+k != i+j or abs(p+c-a-b)>1e-5:
                until = t-300
                meta['waiting'] = True
                break
    meta['through'] = max(start,until)
    return live,meta

