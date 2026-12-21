import sys
import random
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'opt/pulse-dashboard'))
from guard import simulate, START, DAY, budget

late = dict(leg='late',rate=0)
for label in ('plain','gravia'):
    for size in (5,6):
        assert budget(late,label+str(size)) == size*1000000+100
try:
    budget(late,'plain10')
except ValueError as exc:
    assert str(exc)=='unknown_order'
else:
    raise AssertionError('undeclared Late order accepted')
base = START*1000
def row(i=0, lag=303000, win=False, gap=0, qty=50):
    at = base+i*1000
    return (dict(start=at//300000*300,at=at,side=0,rate=.05,leg='early',
        order=dict(shares=qty,maxPrice=.46),refGap=gap,initial=[[.4,50],[.41,100]],
        depth={'175':{'valid':True,'offers':[[.38,20],[.40,30]]}},
        settledMs=at+lag,payouts=[1000000,0] if win else [0,1000000],
        control={'fill':{'qty':qty,'cost':qty*.405}}),'control')

def run(items, mode='guard', t=base+DAY*10):
    return simulate(items, mode, t)
assert run([row(0),row(10),row(20)])['stopped']==1
assert run([row(0),row(10),row(20)],'base')['attempts']==3
assert run([row(0),row(10),row(20,win=True)])['stopped']==1
assert run([row(0),row(10),row(310)])['stopped']==1
assert run([row(0),row(10),row(86400+304)])['stopped']==0
assert run([row(0),row(10),row(86400+303)])['stopped']==1
assert run([row(0,win=True),row(10),row(303)])['stopped']==1
assert run([row(0,win=True),row(10),row(304)])['stopped']==0
assert run([row(0,win=True),row(10),row(500),row(880)])['stopped']==1
overlap = run([row(0),row(10),row(20)],t=base+302000)
assert overlap['pending']==2 and not overlap['points'] and overlap['reserved']>48
for gap,n in [(-25,1),(-25.01,0),(None,0),(25,1)]:
    assert run([row(gap=gap)],'near')['attempts']==n
x,k = row(gap=30)
x['side']=1
assert run([(x,k)],'both')['distant']==1
assert run([row()],'cap')['points'][0][1]==-20.25
x,k = row()
x['depth']['175']['offers']=[[.37,49],[.41,1]]
assert not run([(x,k)],'cap')['points']
assert run([(x,k)],'cap50')['missed']==1
x['initial']=[[.40,49],[.41,1]]
assert run([(x,k)],'cap')['thin']==1
x['order']={'maxPrice':.45,'dollars':5}
x[k]['fill']={'cost':5.16,'qty':13}
assert run([(x,k)],'cap')['points'][0][1]==-5.16
x['depth']['175']['valid']=False
assert not run([(x,k)],'cap')['points']
x['settledMs']=None
assert run([(x,k)],'guard')['reserved']>5
# Independent slow reference with explicit rolling settlement replay.
def brute(entries):
    accepted=[]
    for r,key in sorted(entries,key=lambda pair:pair[0]['at']):
        t=r['at']
        in_flight=0
        events={}
        for prev,slot in accepted:
            ts=prev.get('settledMs')
            if not ts or ts>=t:
                in_flight+=budget(prev,slot)
            elif t-DAY<=ts:
                f=prev[slot]['fill']
                events[ts]=events.get(ts,0)+round(1e6*(f['qty']*prev['payouts'][0]/1e6-f['cost']))
        loss=0
        for ts in sorted(events):
            loss=max(0,loss-events[ts])
        if loss+in_flight+budget(r,key)<=50000000:
            accepted.append((r,key))
    return len(accepted)
rng=random.Random(162026)
for _ in range(25):
    items=[row(i*500,lag=rng.choice([100000,500000,920000]),win=rng.random()<.54) for i in range(580)]
    rng.shuffle(items)
    assert run(items)['attempts']==brute(items)
print('Rolling limit, pending cash, time boundary, side, missing prices and full depth OK')
