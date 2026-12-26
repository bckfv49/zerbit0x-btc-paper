from pathlib import Path
import json,collections,zipfile,datetime as dt,os
P=Path(__file__).resolve().parent
legacy=os.environ.get('PULSE_LEGACY')=='1'
if legacy and os.environ.get('PULSE_REPLAY_OUTPUT'):raise ValueError('Legacy mode reads the original ZIP only.')
manifest=json.loads((P/('frozen.json' if legacy else 'audited.json')).read_text())
def rate(start):
 if legacy:return manifest['fee']
 return next(r for ts,r in reversed(manifest['feeSchedule']) if start>=ts)
DAYS=manifest['days']
HIDDEN=['08-%02d'%i for i in range(8,15)]
MODELS={'rep':'Replica','v3':'V3','repFast':'Replica Fast','v3Fast':'V3 Fast','repG':'Replica + Gravia','v3G':'V3 + Gravia'}
def clock(t):return dt.datetime.fromtimestamp(t,dt.timezone.utc).strftime('%m-%d')
def rows(days,verbose=False):
 seq=[]
 for day in days:
  name='day-'+day+'.json'
  if os.environ.get('PULSE_REPLAY_OUTPUT'):
   data=(Path(os.environ['PULSE_REPLAY_OUTPUT'])/name).read_bytes()
  else:
   with zipfile.ZipFile(P/('signals.zip' if legacy else 'audited-signals.zip')) as archive:data=archive.read(name)
  a=json.loads(data);s=a['stats']
  if verbose:print(day,*[s[k] for k in ('markets','ticks','gaps','mismatch','invalid','disagree','truth','other','signals','proof')])
  assert len(a['eligible'])==s['markets'] and len(a['rows'])==s['signals']
  for r in a['rows']:
   t=r['start'];tr=r['control'];o=r['order']
   assert t%300==0 and day==clock(t) and t*1000<=r['at']<tr['at']<=(t+300)*1000<=r['settledMs']
   assert tr['at']-r['at']==175 and (o.get('shares')==50 or o.get('dollars')==5) and r['rate']==rate(t)
   if not legacy and 'observedAt' in tr:
    assert tr['at']<=tr['snapshotAt']<=tr['observedAt']<=tr['at']+500
    assert tr['snapshotAt']>r['at']
   for name,test in r['options'].items():
    if not test.get('skip'):
     assert r['leg'] in ['early','big'] and 60<=r['sec']<150 and .1<r['initial'][0][0]<=.46
     if name=='repG':assert test['diag']['edge']>=.03
   if 'fill' in tr:
    assert tr['at']<=tr['observedAt']<=tr['at']+500
    a1=tr['fill'];assert abs(a1['cost']-a1['gross']-a1['fee'])<1e-6 and 0<a1['qty'] and 0<a1['cost']<(o.get('dollars',23)*(1+r['rate'])+.0001) and a1['price']<=o['maxPrice']+1e-6
   seq.append(r)
 return sorted(seq,key=lambda r:r['at'])
def sub(rr,id,k):
 if k=='base':return [r for r in rr if r['original']==id]
 a=[r for r in rr if id in r['options'] and not r['options'][id].get('skip')]
 assert len({r['start'] for r in a})==len(a)
 return a
def net(r,taker=False):
 tr=r['control']
 f=tr.get('fill')
 if not f:return 0,0,0,0
 q=f['qty'];p=f['cost']
 if taker:
  passive=q-tr.get('takerQty',q)
  q-=passive;p-=passive*.46
 if q<=1e-7:return 0,0,0,0
 return int(q>0),q*(r['side']==r['winner'])-p,f['fee'],p
def pointscore(points):
 pnl=hi=dd=cnt=up=down=0
 for t,amt,n in sorted(points):
  pnl+=amt;hi=max(pnl,hi);dd=max(dd,hi-pnl);cnt+=n
  up+=amt>0;down+=amt<0
 return dict(pnl=round(pnl,6),dd=round(dd,6),n=cnt,balance=round(pnl+4114,6),win=up,loss=down)
def score(xs,taker=False):
 by=collections.defaultdict(lambda:[0,0]);fees=cost=passive=miss=0
 for r in xs:
  n,v,f,p=net(r,taker)
  if n:
   a=by[r['start']];a[0]+=v;a[1]+=1;fees+=f;cost+=p
   if r['control'].get('prints') and (legacy or any(v['n']>0 for v in r['control']['prints'])):passive+=1
  if r['control'].get('reason')=='no_book':miss+=1
 points=[[s+300,*v] for s,v in sorted(by.items())]
 ret=pointscore(points)
 # Full reserve on every order including concurrent settlements. If even
 # this bound fits there cannot be a missed authorization due to capital.
 free=4114;low=free
 for _,v in sorted([(r['at'],-(r['order'].get('dollars',23)*(1+r['rate'])+.0001)) for r in xs]+[(r['settledMs'],net(r,taker)[1]+r['order'].get('dollars',23)*(1+r['rate'])+.0001) for r in xs]):
  free+=v;low=min(low,free)
 assert low>=0 and abs(free-ret['balance'])<.00001
 return dict(**ret,attempts=len(xs),passive=passive,fee=round(fees,6),cost=round(cost,6),noProof=miss)
def table(rr,days=DAYS):
 ret=[]
 for period,ds in [('all',days),('aug',[x for x in days if x.startswith('08-')])]+[(d,[d]) for d in days]:
  items=[r for r in rr if clock(r['start']) in ds]
  for model in MODELS:
   vals=[]
   for k in ['base','focus']:
    x=sub(items,model,k);res=score(x);to=score(x,True)
    ret.append(dict(period=period,model=model,group=k,**res,noMakerPnl=to['pnl'],noMakerDD=to['dd']))
    vals.extend((res['n'],round(res['pnl'],2),round(res['dd'],2),round(to['pnl'],2)))
   if period in ['all','aug','12-09']:print(period,model,*vals)
 return ret
if __name__=='__main__':
 rr=rows(DAYS,True);ret=table(rr)
 assert ret==json.loads((P/('fixed-results.json' if legacy else 'audited-results.json')).read_bytes())

