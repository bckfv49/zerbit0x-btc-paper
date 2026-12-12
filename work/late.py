import json,collections,datetime,csv,statistics
C=collections.Counter
def dt(t):return datetime.datetime.fromtimestamp(t+10800,datetime.timezone.utc).strftime('%m-%d %H:%M:%S')
a=json.load(open('work/late.json'))
b=[]
for w,t,s,p,q,c,v,h in a:
 if .00999999<=p<=.0500001:
  prev=[r for r in a if r[0]==w and r[1]<t]
  b.append(dict(window=w,msk=dt(t),left=w+300-t,side=['Up','Down'][s],price=p,qty=q,gross=round(p*q,2),cost=c,pnl=round(v*q/1e6-c,6),prior=len(prev),same=sum(r[2]==s for r in prev),tx=h))
def stats(l):
 win=sum(r['pnl'] for r in l if r['pnl']>0);loss=sum(r['pnl'] for r in l if r['pnl']<0)
 bal=hi=dd=0
 for w in sorted(set(r['window'] for r in l)):
  bal+=sum(r['pnl'] for r in l if r['window']==w);hi=max(hi,bal);dd=max(dd,hi-bal)
 print(len(l),len(set(r['window'] for r in l)),sum(r['pnl']>0 for r in l),*[round(j,3) for j in (win,loss,bal,dd,sum(r['cost'] for r in l))])
stats(b)
d=[r for r in b if 0<r['left']<=60]
stats(d)
m=json.load(open('work/moves.json'));z=json.load(open('work/controls.json'))
print(len(m),sum(None in r for r in m),len(set(r[0] for r in z)))
for r,x in zip(d,m):
 r['signed5']=x[12];r['signed5_lag1']=round(sum(x[3:7]),2)
print('six',[(r['msk'],r['left']) for r in d if r['gross']==6][:5])
print('lag',C(round(r['signed5']) for r in d))
for r,x in zip(d,m):
 if x[12]<5:print(r['msk'],r['gross'],x[3:8])
for lo,hi in [(-999,0),(0,5),(5,10),(10,20),(20,30),(30,999)]:
 print(lo,hi,end=' ');stats([r for r in d if lo<=r['signed5']<hi])
print('split')
for r in [d[:-1],sorted(d,key=lambda x:x['pnl'])[:-3],d[:]]:
 print(sum(i['pnl'] for i in r))
print('multiple')
for w,n in C(r['window'] for r in d).items():
 if n>1:print(dt(w),[(r['side'],r['left'],r['gross']) for r in d if r['window']==w])
print('prior',C(('same' if r['same'] else 'opp' if r['prior'] else 'none') for r in d))
print('med',statistics.median(r['left'] for r in d))
for r in b:
 r['link']='https://polymarket.com/event/btc-updown-5m-'+str(r['window'])
with open('outputs/zerbit-late.csv','w',encoding='utf-8-sig',newline='') as f:
 wr=csv.DictWriter(f,fieldnames=d[0].keys());wr.writeheader();wr.writerows(b)

