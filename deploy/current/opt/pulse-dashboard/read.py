from coverage import coverage, save_coverage, cache
from legacy import load_legacy, RESUMED
import json,sqlite3,time,collections
accounts={}
paired=collections.defaultdict(dict)
starts={}
names=dict(zip('replica replicaFast replicaGravia v3 v3Fast v3Gravia lateControl late5 late6 lateGravia5 lateGravia6'.split(),['Replica','Replica Fast','Replica + Gravia','V3','V3 Fast','V3 + Gravia','Late Control','Late $5','Late $6','Late $5 + Gravia','Late $6 + Gravia']))
def read(m,variants,db='paper'):
 path='/var/lib/zerbit-'+m+'/'
 status=json.load(open(path+'status.json'))
 con=sqlite3.connect('file:'+path+db+'.sqlite?mode=ro',uri=True)
 info=coverage(m,status)
 if status.get('common'):starts[m]=status['common']['start']
 groups={}
 def init(name):
  groups[name]=collections.defaultdict(lambda:[0,0])
  accounts[name]=dict(**info,attempts=0,pending=0,open=0,points=[],time=status['time'],started=status.get('models',{}).get(db,{}).get('started',status.get('started')),source=status.get('transport'),lag=status.get('rxLag'),age=status.get('age'),ready=status.get('ready'),rx=status.get('rxAt'),backlog=status.get('faults',{}).get('nex_backlog',0))
 scenes=['control','queue','half','thin','slowHalf']
 if m=='competition':
  for k in names:
   for s in scenes:init(s+'|'+names[k])
 else:
  for name in variants:init(name)
 test=m in ('replica','fast-replica','latency-v3','fast-v3','gravia-replica','gravia-v3')
 if test:
  base=next(iter(variants))
  filtered='minute|'+base+' · 60с'
  init(filtered)
 for data, in con.execute('select data from samples'):
  r=json.loads(data)
  if m=='competition':pairs=((s+'|'+names[k],s) for k in r['accounts'] for s in scenes)
  else:
   pairs=list(variants.items())
   if test and (r['leg'] not in ('big','early') or r['sec']>=60):
    pairs.append((filtered,variants[base]))
  for name,key in pairs:
   if m=='late' and r['leg']!='late':key='trade'
   if m=='late' and r['leg']=='late' and key not in r:continue
   accounts[name]['attempts']+=1
   if r.get('commonId') and (m!='competition' or key=='control') and not name.startswith('minute|'):
    signal=r['signal'+key[-1]] if m=='late' and r['leg']=='late' else r['commonId']
    paired[name][signal]=(r['start'],r['sec'],r['at'],r['leg'],r['side'],r['condition'],r.get('nex'),
                          r.get('payouts'),r.get('settledMs'),(r.get(key) or {}).get('fill'))
   f=(r.get(key) or {}).get('fill')
   if not f:continue
   if 'payouts' not in r:
    accounts[name]['pending']+=1
    accounts[name]['open']+=f['cost']
    continue
   a=groups[name][r['start']]
   a[0]+=r['payouts'][r['side']]/1e6*f['qty']-f['cost']
   a[1]+=1
 con.close()
 for name,g in groups.items():
  accounts[name]['points']=[[t+300,round(p,7),n] for t,(p,n) in sorted(g.items())]
 if test:accounts['minute|'+base]=accounts[base]
for m,k in [('replica','replica'),('latency-v3','v3'),('fast-replica','replicaFast'),('fast-v3','v3Fast'),('gravia-replica','replicaGravia'),('gravia-v3','v3Gravia'),('down','down'),('vega-paper','vega-paper')]:
 read(m,{names.get(k,'Vega Paper' if k=='vega-paper' else 'Replica Down'):'175' if 'v3' in m else 'trade'})
read('late',dict(zip(list(names.values())[6:],['base','plain5','plain6','gravia5','gravia6'])))
for k in ['confirmed','retry']:read('replica-twap',{'TWAP '+k.title():'trade'},k)
read('competition',{})
try:
 with open('/var/cache/pulse-dashboard/wallets.json') as f: accounts.update(json.load(f))
except FileNotFoundError: pass
experiments,missing=load_legacy(coverage,cache.setdefault('legacy_journals',{}))
accounts.update(experiments)
common=None
if 'competition' in starts:
 start=starts['competition']
 waiting=[]
 for model in names.values():
  control='control|'+model
  if (starts.get(accounts[model]['service'])!=start or paired[model]!=paired[control]
      or any(time.time()-accounts[n]['time']/1000>45 for n in (model,control))):
   waiting.append(model)
 common=dict(start=start,waiting=waiting,active=sum(bool(paired[n]) for n in names.values()))
save_coverage()
print(json.dumps(dict(now=int(time.time()),accounts=accounts,legacyErrors=missing,resumed=RESUMED,common=common),separators=(',',':'),allow_nan=False))
