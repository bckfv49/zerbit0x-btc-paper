"""Read the six independent forward-test reports; never open a writer."""
from pathlib import Path
import json
import math
import time

NAMES={'replica':'Replica','v3':'V3','replicaFast':'Replica Fast','v3Fast':'V3 Fast',
       'replicaGravia':'Replica + Gravia','v3Gravia':'V3 + Gravia'}


def validate(x,model,name):
    if not (x['version']==1 and x['paper'] is True and x['model']==model and x['name']==name
            and x['deposit']==4114 and x['started']%300000==0 and x['open']>=0
            and x['available']>=-1e-5 and x['available']<=x['balance']+1e-5
            and x['pending']>=0 and x['attempts']>=0 and x['blocked']==sum(x['skips'].values())):
        raise ValueError('bad account')
    s=last=x['started']//1000
    count=0
    for t,net,n in x['points']:
        if not (last<t<=x['now']/1000 and t%300==0 and math.isfinite(net) and type(n) is int and n>0):
            raise ValueError('invalid market')
        last=t
        count+=n
    if count+x['pending']+x['miss']!=x['attempts'] or abs(4114+math.fsum(t[1] for t in x['points'])-x['balance'])>1e-5:
        raise ValueError('balance mismatch')
    return s


def read_minute(accounts, pending, state=Path('/var/lib'), *, unfunded=None):
    now=int(time.time())
    extra={}
    missing=[]
    waiting=[]
    start=None
    end=now//300*300
    for model,name in NAMES.items():
        try:
            q=json.loads((state/('pulse-minute-'+model)/'status.json').read_bytes())
            s=validate(q,model,name)
            if start is not None and start!=s:
                raise ValueError('incompatible start')
            base=accounts[name]
            start=s
            q['connected']=bool(q.get('connected') and max(now*1000-q['now'],now*1000-q['time'],now*1000-base['time'])<45000)
            q['gaps']=[[max(s,l),h,why] for l,h,why in base.get('gaps',[]) if h>s]
            if name in pending and pending[name]>=s:
                end=min(end,pending[name])
            # Independent writers may deliver a payout in different polling cycles.
            # Do not present this as a temporary performance advantage.
            if not q['skips']['cash']:
                same=accounts['minute|'+name+' · 60с']
                ref={t:(p,n) for t,p,n in same['points'] if t>s}
                actual={t:(p,n) for t,p,n in q['points']}
                # A cash rejection by the original is not an outstanding payout.
                check=(ref.keys()|actual.keys())-(unfunded or {}).get(name,set())
                bad=[t for t in check if t not in ref or t not in actual
                     or ref[t][1]!=actual[t][1] or abs(ref[t][0]-actual[t][0])>1e-5]
                if bad:
                    end=min(end,min(bad)-300)
                    waiting.append(name)
            extra['m60|'+name]=q
        except (OSError,ValueError,KeyError,TypeError):
            missing.append(name)
    return extra,dict(start=start,through=end,missing=missing,waiting=waiting)

