from pathlib import Path
import math
import json

EXPECTED = {'mo': 'traders|mo-money', 'rat': 'traders|ratue', 'egh': 'traders|EGH', 'shark': 'traders|Sharky6999', 'grid': 'traders|DSP · Maker', 'gridT': 'traders|DSP · Taker', 'wex': 'traders|wexjoe2', 'dust': 'traders|dustedfloor', 'purple': 'traders|purple-lamp-tree', 'tms': 'traders|tmsd-test', 'bone': 'traders|Bonereaper · Taker', 'pre': 'traders|Bonereaper · Maker', 'zer': 'traders|zerbit0x · Maker'}
PERIODS = {300, 900, 14400, 86400}

def require(ok):
    if not ok:
        raise ValueError('inconsistent paper account')

def read_suite(path,expected):
    s = json.loads(path.read_bytes())
    require(s['version']==1 and s['paper'] is True and s['deposit']==4114 and s['delay']==175)
    require(type(s['start']) is int and s['start']%300==0 and type(s['now']) is int)
    require(set(s['accounts'])==set(expected.values()))
    for id_, key in expected.items():
        a = s['accounts'][key]
        require(a['id']==id_ and a['started']==1000*s['start'] and a['time']==s['now'])
        require(a['periods'] and set(a['periods'])<=PERIODS)
        for k in ('orders','attempts','filled','miss','maker','taker','pending','exits','blocks','windows'):
            require(type(a[k]) is int and a[k]>=0)
        for k in ('balance','open','held','available','fees','volume','merged','equivalent'):
            require(math.isfinite(a[k]) and a[k]>=-0.00001)
        require(abs(a['balance']-a['available']-a['held']-a['open'])<0.00001)
        t0=s['start']
        filled=0
        for t,net,n in a['points']:
            require(type(t) is int and t0<t<=s['now']/1000 and math.isfinite(net) and type(n) is int and n>0)
            t0=t
            filled+=n
        require(abs(a['balance']-4114-math.fsum(x[1] for x in a['points']))<0.00001)
        require(a['maker']+a['taker']==a['filled']==filled+a['pending'])
        require(a['filled']+a['miss']<=a['attempts'])
    meta={k:s[k] for k in ('start','now','connected','spot','oracle','delay')}
    json.dumps([s['accounts'],meta],allow_nan=False)
    return s['accounts'],meta

ADDITIONAL = {'z46': 'traders|zerbit0x · 46¢', 'turn': 'traders|tmsd-test · Taker', 'split': 'traders|SPLIT + SELL'}
def read_traders(root=Path('/var/lib')):
    portfolios={}
    reports=[]
    missing=[]
    for group,expected in (('pulse-traders',EXPECTED),('pulse-traders-lab',ADDITIONAL)):
        try:
            accounts,meta=read_suite(root/group/'status.json',expected)
            require(not portfolios.keys() & accounts.keys())
        except (ValueError,TypeError,KeyError,IndexError,OSError,ArithmeticError):
            missing.extend(expected.values())
            continue
        reports.append(meta)
        portfolios.update(accounts)
    require(reports)
    meta={k:min(m[k] for m in reports) for k in ('start','now','spot','oracle','delay')}
    meta.update(connected=all(m['connected'] for m in reports),
                common=max(m['start'] for m in reports) if not missing else None,
                missing=missing)
    return portfolios,meta
