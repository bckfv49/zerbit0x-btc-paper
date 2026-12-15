CUT=1797332400
import sqlite3,json,collections,time
def replay(m):
 db=sqlite3.connect('file:/var/lib/zerbit-'+m+'/paper.sqlite?mode=ro',uri=True)
 events=[]
 for i, in db.execute('select data from samples'):
  r=json.loads(i)
  f=(r.get('175' if 'v3' in m else 'trade') or {}).get('fill')
  if not f: continue
  events.append((r['at'],0,r['start'],0))
  if 'payouts' in r:
   assert r['settledMs']>=r['at']
   events.append((r['settledMs'],1,r['start'],r['payouts'][r['side']]*f['qty']/1e6-f['cost']))
 ref=collections.OrderedDict();keep={};log=[]
 for t,end,w,p in sorted(events):
  if not end:
   if w not in keep:keep[w]=sum(list(ref.values())[-12:])>-50
  else:
   ref[w]=ref.get(w,0)+p
   log.append((w,p,keep[w]))
 def stats(lo,hi,gate):
  grouped=collections.defaultdict(float);n=0
  for w,p,k in log:
   if lo<=w<hi and (k or not gate):grouped[w]+=p;n+=1
  total=peak=dd=0
  for p in grouped.values():
   total+=p;peak=max(peak,total);dd=max(dd,peak-total)
  return [n,round(total,2),round(dd,2)]
 return [[stats(a,b,g) for g in (False,True)] for a,b in [(0,1797280200),(1797280200,1797324900),(1797324900,2e9),(0,2e9),(CUT,2e9)]]
print(json.dumps({m:replay(m) for m in ['replica','latency-v3']}))
