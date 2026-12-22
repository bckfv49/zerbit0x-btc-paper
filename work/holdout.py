"""One preregistered BTC 5m paper verdict per rule. Python 3.11+, UTC."""
import datetime as dt
import hashlib
import json
import math
from pathlib import Path
import statistics
import sys

def require(check, text):
    if not check:
        raise ValueError(text)

def digest(obj):
    raw = json.dumps(obj, sort_keys=True, separators=(',', ':'), allow_nan=False)
    return hashlib.sha256(raw.encode()).hexdigest()

def store(path, item):
    with path.open('x', encoding='utf-8') as f:
        json.dump(item, f, ensure_ascii=False, indent=2, allow_nan=False)

def parse_day(s):
    d = dt.date.fromisoformat(s)
    require(d.isoformat() == s, 'Use YYYY-MM-DD in UTC')
    return d

def register(root, plan, now):
    start, stop = map(parse_day, [plan['start'], plan['verdict']])
    require(now < start and (stop-start).days >= 2, 'Require at least two full, future UTC days')
    require(type(plan['variants']) is int and plan['variants'] >= 1, 'Expected number of variants')
    require(plan['unit'] in ('USD', 'shares') and plan['size'] > 0 and math.isfinite(plan['size']), 'Bad order size')
    rule = ' '.join(plan['rule'].casefold().split())
    require(rule and len(plan['source']) == 64 and set(plan['source']) <= set('0123456789abcdef'), 'Specify rule and source SHA-256')
    key = digest(rule)
    root.mkdir(exist_ok=True, parents=True)
    spec = dict(plan=plan, registered=now.isoformat(), lag=175, horizons=[5, 30], key=key)
    store(root/(key+'.plan.json'), dict(**spec, fingerprint=digest(spec)))
    return key

def statistic(values, variants):
    # Two-sided Student tail via the integral of cos(theta)**(df-1).
    # Cluster by UTC day before testing. Zero variance gives no verdict.
    df = len(values)-1
    sd = statistics.stdev(values) if df > 0 else 0
    if not sd:
        return dict(n=len(values), passed=False)
    t = statistics.mean(values)*math.sqrt(df+1)/sd
    theta = math.atan(abs(t)/math.sqrt(df))
    c, s = math.cos(theta), math.sin(theta)
    n = df-1
    mass, total = (s, 1) if n%2 else (theta, math.pi/2)
    for k in range(n%2+2, n+1, 2):
        mass = ((k-1)*mass+s*c**(k-1))/k
        total *= (k-1)/k
    p = max(0., 1-mass/total)
    return dict(n=df+1, mean=statistics.mean(values), t=t, p=p, passed=t>3.3 and p*variants<.05)

def verdict(root, key, data, now):
    require(len(key)==64 and set(key)<=set('0123456789abcdef'), 'Bad rule id')
    record = json.loads((root/(key+'.plan.json')).read_bytes())
    proof = record.pop('fingerprint')
    require(proof==digest(record) and record['key']==key, 'Registration changed')
    plan = record['plan']
    start, stop = map(parse_day, [plan['start'], plan['verdict']])
    require(parse_day(record['registered'])<start<stop<=now, 'The holdout period is still open')
    result_path = root/(key+'.result.json')
    require(not result_path.exists(), 'This rule already has a verdict')
    require(data['source']==plan['source'] and data['lag']==175 and data['unit']==plan['unit']
            and data['size']==plan['size'], 'Different code, timing or order size')
    days = [(start+dt.timedelta(days=i)).isoformat() for i in range((stop-start).days)]
    require(sorted(data['days'])==days, 'Missing days or data outside the test')
    daily = {5:[], 30:[]}
    seen, pairs, missing = set(), 0, 0
    for day in days:
        groups = {}
        rows = data['days'][day]
        for r in rows:
            market, side = r['market'], r['side']
            require(type(market) is int and market%300==0 and side in (0,1)
                    and dt.datetime.fromtimestamp(market, dt.UTC).date().isoformat()==day, 'Bad market')
            require(type(r['second']) is int and 0<=r['second']<300 and 0<r['ask']<1, 'Bad quote')
            event = (market, r['second'], side)
            require(event not in seen and type(r['signal']) is bool, 'Duplicate or invalid decision')
            seen.add(event)
            if not r['signal']:
                groups.setdefault((r['second'], r['ask']), []).append(r)
        sums = {5:0., 30:0.}
        # Pick controls by ex-ante quotes only, without replacement.
        for r in sorted((x for x in rows if x['signal']), key=lambda x:(x['market'],x['second'],x['side'])):
            pool = groups.get((r['second'],r['ask']), [])
            others = [x for x in pool if x['market']!=r['market']]
            if not others:
                missing += 1
                continue
            c = min(others, key=lambda x:digest([proof,r['market'],r['side'],r['second'],x['market'],x['side']]))
            pool.remove(c)
            pairs += 1
            for sign, row in ((1, r), (-1, c)):
                if row.get('miss') is True:
                    continue
                q, cost = row['qty'], row['cost']
                require(0<q and math.isfinite(q) and 0<cost and math.isfinite(cost), 'Bad fill')
                require((plan['unit']=='shares' and q<=plan['size']+1e-6) or
                        (plan['unit']=='USD' and cost<=plan['size']*1.1), 'Oversized fill')
                for t in sums:
                    mid = row.get('mid'+str(t))
                    if mid is None:
                        missing += 1
                        continue
                    require(0<mid<1, 'Bad mark')
                    sums[t] += sign*(q*mid-cost)
        for t, value in sums.items():
            daily[t].append(value)
    # Both horizons must pass. Count registered variants even when omitted
    # from a smaller family declaration.
    n = max(plan['variants'], len(list(root.glob('*.plan.json'))))
    stats = {str(t):statistic(a,n) for t,a in daily.items()}
    result = dict(plan=proof, input=digest(data), issued=now.isoformat(), variants=n,
                  pairs=pairs, missing=missing, horizons=stats,
                  passed=not missing and all(a['passed'] for a in stats.values()))
    store(result_path, result)
    return result

if __name__=='__main__':
    root = Path(__file__).resolve().parent/'holdout'
    now = dt.datetime.now(dt.UTC).date()
    if sys.argv[1:2]==['register'] and len(sys.argv)==3:
        print(register(root, json.loads(Path(sys.argv[2]).read_bytes()), now))
    elif sys.argv[1:2]==['verdict'] and len(sys.argv)==4:
        print(verdict(root, sys.argv[2], json.loads(Path(sys.argv[3]).read_bytes()), now))
    else:
        sys.exit('holdout.py register plan.json | holdout.py verdict RULE_ID observations.json')
