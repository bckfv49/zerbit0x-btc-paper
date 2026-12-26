from pathlib import Path
import sys, copy
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'opt/pulse-dashboard'))
from first_entry import START, LEGS, derive_first, select

at = START*1000 + 42000
now = at + 310000
trade = dict(at=at+175, observedAt=at+181,
             fill=dict(qty=50, gross=20, fee=.60, cost=20.60))
proof = dict(at=at+175, observedAt=at+181, valid=True, offers=[[.40,50]])
row = dict(leg='big', start=START, at=at, side=0, rate=.05, order=dict(shares=50,maxPrice=.46),
           refGap=-25, initial=[[.40,50]], depth={'175':proof}, control=trade,
           settledMs=at+300000, payouts=[1000000,0])

def run(data, model='Replica Fast', end=now):
    a = {name:dict(gaps=[[START-300, START, 'old']]) for name in LEGS}
    journals = {k:([(data,'control')] if k==model else []) for k in a}
    before = copy.deepcopy(journals)
    result = derive_first(a,journals,end)
    assert before==journals and len(result)==4
    return result['first|'+model+' · отбор']

assert not run(dict(row,start=START-300,at=at-300000))['signals']
result=run(row)
assert result['balance']==4143.4 and result['points']==[[START+300,29.4,1]] and not result['gaps']
assert run(dict(row,side=1,refGap=25,leg='early'),'V3 + Gravia')['balance']==4093.4
assert run(dict(row,side=1,refGap=25.001))['distant']==1
assert run(dict(row,refGap=-25.01))['distant']==1
assert run(dict(row,refGap=None))['missing']==1
assert run(dict(row,initial=[[.4,49],[.41,40]]))['thin']==1
assert run(dict(row,leg='small'))['secondary']==1
for bad in (dict(proof,valid=False),dict(proof,at=at+350),dict(proof,offers=[[.4,49],[.41,40]])):
    r=dict(row,depth={'175':bad})
    assert select(r,'big') is None
    assert run(r)['balance']==4114 and run(r)['failed']==1 and run(r)['attempts']==1
assert run(dict(row,depth={}))['failed']==1
assert run(dict(row,control=dict(trade,prints=[1])))['failed']==1
assert run(dict(row,control=dict(trade,fill=dict(trade['fill'],qty=49))))['failed']==1
assert run(dict(row,control=dict(trade,resting=True)))['failed']==1
assert run(row,end=at+180)['pending']==0
assert run(row,end=at+181)['pending']==1 and run(row,end=at+200)['available']<4094
assert run(row,end=row['settledMs'])['balance']==4114
assert run(row,end=row['settledMs']+1)['balance']==4143.4
assert run(dict(row,payouts=[0,1000000]))['attempts']==result['attempts']
print('PASS first entry, signal time, FOK proof, pending, cutoff and isolated accounts')
