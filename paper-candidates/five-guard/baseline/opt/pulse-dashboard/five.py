"""Read the independent paper simulator's atomic snapshot. No shared writable state."""
import json,math
from pathlib import Path
KEYS=('V3 + Gravia · 60с','Replica Fast · без ≤10¢','A1 Fav','S1 Late','A1 Adaptive')
def read_five(path=Path('/var/lib/pulse-five/status.json')):
    def number(x):
        return type(x) in (float,int) and math.isfinite(x)
    def check(ok):
        if not ok: raise ValueError('bad snapshot')
    def bad(_): raise ValueError('non-finite')
    doc=json.loads(path.read_bytes(),parse_constant=bad)
    start=doc['start']
    check(doc['paper'] is True and doc['version']==1 and type(start)==int and start%300==0)
    out={}
    for name in KEYS:
        key='five|'+name
        a=doc['accounts'][key]
        check(a['started']==start*1000 and number(a['time']) and number(a['balance']))
        last,total=start,4114
        for t,p,n in a['points']:
            check(type(t)==int and t>last and t%300==0 and t*1000<=doc['now'] and number(p) and type(n)==int and n>0)
            last=t
            total+=p
        check(abs(total-a['balance'])<.001 and a['open']>=0 and a['available']>=0)
        label='five|Replica Fast · фильтр 10¢' if name==KEYS[1] else key
        out[label]={k:a[k] for k in ('started','attempts','blocked','open','pending','points','time','gaps','age','ready','readyPercent','readySpan','source','spotTime','balance','available')}
        if 'unknown' in a or 'held' in a:
            check(type(a.get('unknown')) is int and a['unknown']>=0)
            check(number(a.get('held')) and a['held']>=0)
            check(abs(a['balance']-a['available']-a['open']-a['held'])<.00001)
            check(not a['unknown'] or a['held']>0)
            out[label].update(unknown=a['unknown'],held=a['held'])
            if 'unknownByReason' in a:
                groups=a['unknownByReason']
                check(isinstance(groups,dict) and all(isinstance(v,dict) and type(v.get('count')) is int and v['count']>0 for v in groups.values()))
                check(sum(v['count'] for v in groups.values())==a['unknown'])
                out[label]['unknownByReason']=groups
            if 'unknownExposure' in a:
                check('unknownByReason' in a)
                e=a['unknownExposure']
                check(isinstance(e,dict) and e.get('alert') is (a['unknown']>0))
                for field,source in (('cash','held'),('sellShares','sellShares')):
                    check(all(number(g.get(source)) and g[source]>=0 for g in groups.values()))
                    check(number(e.get(field)) and abs(sum(g[source] for g in groups.values())-e[field])<1e-7)
                check(0<=e['cash']<=a['held']+.00001 and e['sellShares']==0)
                if a['balance']>0:
                    check(number(e.get('pct')) and abs(100*e['cash']/a['balance']-e['pct'])<1e-7)
                else:
                    check(e.get('pct') is None)
                out[label]['unknownExposure']=e
    f=doc.get('frame')or{}
    info={k:doc[k]for k in ('start','now','market','gravia','binance','reasons','hold')}
    info.update({k:f.get(k)for k in ('exact','s300','threshold')})
    return out,info

