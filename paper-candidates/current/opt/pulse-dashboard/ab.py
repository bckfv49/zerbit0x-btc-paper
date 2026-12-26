"""Forward paper A/B. The dashboard reads snapshots and never sends trading instructions."""
from pathlib import Path
import math,json
ROOT=Path('/var/lib/pulse-ab')
def need(ok):
    if not ok: raise ValueError('inconsistent AB snapshot')
def load_ab(accounts,root=ROOT):
    s=json.loads((root/'status.json').read_bytes())
    need(s['paper'] is True and s['start']%300==0 and len(s['accounts'])==len(s['profile'])==36)
    aa=s.pop('accounts')
    need(not accounts.keys()&aa.keys())
    for p in s['profile']:
        k='ab|'+p['group']+' · '+p['label']
        v=aa[k]
        need(v['started']==s['start']*1000 and v['time']==s['now'] and v['id']==p['id'])
        need(v['available']>=-0.00001 and abs(v['balance']-v['open']-v['held']-v['available'])<.00001)
        need(abs(v['balance']-4114-math.fsum(r[1] for r in v['points']))<.00001)
        need(sum(r[2] for r in v['points'])+v['pending']==v['filled']<=v['attempts'])
        prev=s['start']
        for t,net,n in v['points']:
            need(prev<t<=v['time']/1000 and t%300==0 and math.isfinite(net) and n>0);prev=t
        v['rule']=p
    # Keep the original account and book PnL untouched. Price one non-batched
    # SPLIT + REDEEM per issue, using receipt costs observed at calibration time.
    c=accounts.get('traders|SPLIT + SELL',{}).get('quality',{}).get('capital')
    if c and c['closed'] and c['returned']>0:
        q=s['polygon']
        gas=q['cost']*c['closed']
        net=c['net']-gas
        # The strategy already waits 5 seconds at each end. Charge additional RPC wall time;
        # never double-charge the block time represented by that confirmation allowance.
        extra=2*(q['rpc']['med']/1000+max(0.,q['block']-5.))
        hours=c['hours']+extra*c['returned']/3600
        c['estimate']=dict(net=net,gas=gas,roi=100*net/c['returned'],cycleCost=q['cost'],at=q['ts'],
                           duration=c['duration']+extra,hours=hours,hourly=100*net/hours if hours>0 else None)
    json.dumps([aa,s],allow_nan=False)
    accounts.update(aa)
    return s

