"""Historical export for the 19:00 MSK cutoff. Requires local VPS ledgers and Pulse cache. Run in a separate writable directory."""
import json,collections,sqlite3
from pathlib import Path
names=dict(zip('replica replicaFast replicaGravia v3 v3Fast v3Gravia lateControl late5 late6 lateGravia5 lateGravia6'.split(),['Replica','Replica Fast','Replica + Gravia','V3','V3 Fast','V3 + Gravia','Late Control','Late $5','Late $6','Late $5 + Gravia','Late $6 + Gravia']))
groups={}
def run(m,variants,db='paper'):
 con=sqlite3.connect('file:/var/lib/zerbit-'+m+'/'+db+'.sqlite?mode=ro',uri=True)
 for data, in con.execute('select data from samples'):
  r=json.loads(data)
  if not r.get('payouts') or r['start']+300>1797350400:continue
  if m=='competition':
   pairs=((s+'|'+names[k],s) for k in r['accounts'] for s in ['control','queue','half','thin','slowHalf'])
  else:pairs=variants.items()
  for name,key in pairs:
   if m=='late' and r['leg']!='late':key='trade'
   f=(r.get(key) or {}).get('fill')
   if not f:continue
   p=r['payouts'][r['side']]/1e6*f['qty']-f['cost']
   groups.setdefault(name,[]).append([r['start']+300,p,r['leg'] in ('big','early') and r['sec']<60])
 con.close()
for m,k in [('replica','replica'),('latency-v3','v3'),('fast-replica','replicaFast'),('fast-v3','v3Fast'),('gravia-replica','replicaGravia'),('gravia-v3','v3Gravia'),('down','down'),('vega-paper','vega-paper')]:
 run(m,{names.get(k,'Vega Paper' if k=='vega-paper' else 'Replica Down'):'175' if 'v3' in m else 'trade'})
run('late',dict(zip(list(names.values())[6:],['base','plain5','plain6','gravia5','gravia6'])))
for k in ['confirmed','retry']:run('replica-twap',{'TWAP '+k.title():'trade'},k)
run('competition',{})
out=json.load(open('/var/cache/pulse-dashboard/data'))
def metrics(rows):
 g=collections.defaultdict(float)
 for t,p,_ in rows:g[t]+=p
 pnl=peak=dd=0
 for t in sorted(g):
  pnl+=g[t];peak=max(peak,pnl);dd=max(dd,peak-pnl)
 return [len(rows),round(pnl,2),round(dd,2)]
tab={}
for k,v in out['accounts'].items():
 if k.startswith('minute|'):continue
 rows=groups.get(k,[])
 if v.get('external'):rows=[[t,p/n,False] for t,p,n in v['points'] if t<=1797350400 for _ in range(n)]
 assert abs(sum(r[1] for r in rows)-sum(p for t,p,n in v['points'] if t<=1797350400))<.001,k
 tests=[]
 for lo,hi in [(0,1797350400),(0,1797280054),(1797280054,1797350400),(1797280054,1797324900),(1797324900,1797350400)]:
  selected=[r for r in rows if lo<r[0]<=hi]
  tests.append([metrics(selected),metrics([r for r in selected if not r[2]])])
 tab[k]=dict(tests=tests,started=v.get('started'),external=v.get('external',False))
assert len(tab)==72
json.dump(tab,open('audit-digest.json','w'))
for k,v in tab.items():
 if '|' in k and k.endswith('Fast'): print(k,v['tests'][2],v['tests'][4])
for i in [1,2,3,4]:
 vals=[v['tests'][i] for k,v in tab.items() if '|' in k]
 print(i,len(vals),sum(b[1]>a[1] for a,b in vals),sum(b[2]<a[2] for a,b in vals))