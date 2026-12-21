"""Aggregate independent paper accounts and compare forecasts on identical fills."""
from pathlib import Path
import collections as co,csv,json,gzip,datetime as dt,sys,random,statistics as st
d=Path(sys.argv[1])
folder=d/'results'
folder.mkdir(exist_ok=True)
def load(k):return json.load(gzip.open(d/(k+'.json.gz')))
a=load('fills')
x=load('signalsAudit')
start=1797454800
cut=1797865200
assert max(r[2] for r in a)<cut
def index(r):return tuple(r[:6])
def date(r):return dt.datetime.fromtimestamp(r[2]+(10800 if r[0]=='signals' else 0),dt.timezone.utc).date().isoformat()
def slices(r):
 src=r[0];t=r[2]
 if src=='older':yield '08–13.08 UTC'
 elif src=='archive':
  yield '10 дней UTC'
  if t<1786752000:yield '14.08 UTC'
  elif t<1796000000:yield '15–21.08 UTC'
  else:yield '09+13.12 UTC'
 elif t>=start:
  yield '17–21.12 МСК'
  if t>=cut-86400:yield 'Последние 24 ч'
  else:yield 'До последних суток'
  if 1797465600<=t<1797811200:yield '17–20.12 UTC'
 else:return
 yield date(r)+(' МСК' if src=='signals'else ' UTC')
def stats(rows):
 by=co.Counter();days=co.Counter()
 fills=[z for z in rows if z[8]]
 for z in fills:
  by[z[2]]+=z[9];days[date(z)]+=z[9]
 peak=dd=net=0
 for t in sorted(by):
  net+=by[t];peak=max(peak,net);dd=max(dd,peak-net)
 cost=sum(r[11]for r in fills)
 assert 4114+net>0 and abs(sum(r[9]for r in fills)-net)<1e-6
 return [net,dd,len(fills),len(by),len(rows),sum(r[9]>0 for r in fills),sum(r[10]for r in fills),cost,
         net-max(days.values(),default=0),net-sum(sorted(by.values())[-3:]),len(days),sum(v>0 for v in days.values())]
def csvout(name,head,vals):
 with (folder/(name+'.csv')).open('w',newline='',encoding='utf-8-sig')as f:
  w=csv.writer(f,delimiter=';');w.writerow(head.split('|'))
  for r in vals:
   w.writerow([str(round(z,6)).replace('.',',')if isinstance(z,float)else z for z in r])
groups=co.defaultdict(list);cal=co.defaultdict(list)
tr={index(row):row for row in x}
assert len(tr)==len(x)
for row in a:
 for period in slices(row):
  groups[period,row[1],row[6],int(row[7]*100)].append(row)
  if row[6] not in ('control','original','shift')or row[7]!=1 or not row[8]:continue
  q=tr[index(row)]
  if q[12] is None:continue
  fore=[q[13],q[12],q[11]]
  if row[5]:fore=[1-p for p in fore]
  if not (q[20] and 0<q[20]<q[7]):mid=None
  else:mid=(q[7]+q[20])/2
  for cat in ['Все','50 долей' if row[4] in ('early','big') else '$5']:
   cal[period,row[1],row[6],cat].append([int(row[9]>0),*fore,mid,row[11]/row[13],row[9]])
cols='Период|Модель|Фильтр|Доступно %|PnL $|Просадка $|Сделок|Рынков|Заявок|В плюс|Комиссии $|Затраты с комиссиями $|Без лучшего дня $|Без 3 лучших рынков $|Дней со сделками|Из них в плюс'
csvout('comparison',cols,[(*k,*stats(v)) for k,v in sorted(groups.items())])
def calibration(key,rows):
 # Same denominator for all models on the row. At 50/50 we count a predicted win of the chosen side.
 pred=['без сдвига','сдвиг','Стьюдент']
 if all(z[4]!=None for z in rows):pred+=['середина стакана']
 for j,m in enumerate(pred,1):
  yield [*key,m,len(rows),st.mean(z[0]for z in rows),st.mean(z[j]for z in rows),st.mean((z[0]-z[j])**2 for z in rows),
   st.mean((z[j]>=.5)==bool(z[0]) for z in rows),st.mean(z[5]for z in rows),sum(z[6]for z in rows)]
csvout('forecast','Период|Модель|Набор входов|Размер|Прогноз|Исполнений|Факт|Средняя вероятность|Brier|Точность|Средняя цена с комиссией|PnL $',
 [x for k,z in sorted(cal.items())for x in calibration(k,z)])
# Freeze budget decisions at control and filter its executed trades:
# the difference from the end-to-end account is explicitly reported.
def selected(z):
 q=tr[index(z)]
 if q[12] is None:return False
 p=q[7]
 return (1-q[12] if q[5] else q[12])>=p+.05*p*(1-p)+.02
def select_audit(rule):
 rng=random.Random(175)
 for key,rows in sorted(groups.items()):
  period,model,method,share=key
  if method!='control' or share!=100 or period not in ['17–21.12 МСК','Последние 24 ч','10 дней UTC','До последних суток','14.08 UTC','15–21.08 UTC','09+13.12 UTC']:continue
  if rule=='flipAvailable' and period not in ['10 дней UTC','14.08 UTC','15–21.08 UTC','09+13.12 UTC']:continue
  # The execution clock and budget can change which candidates reach the gate.
  base=[z for z in rows if z[8] and (rule=='flipAvailable' or tr[index(z)][12]!=None)]
  if rule=='flipAvailable':
   chosen=[z for z in base if index(z) in veto_pass]
   other=[z for z in base if index(z) not in veto_pass]
  else:
   chosen=[z for z in base if selected(z)]
   other=[z for z in base if not selected(z)]
  if not chosen:continue
  def bucket(z):return date(z),z[4],z[5]
  sizes=co.Counter(bucket(z)for z in chosen)
  bank=co.defaultdict(list)
  for z in base:bank[bucket(z)].append(z[9])
  tests=sorted(sum(sum(rng.sample(bank[k],n)) for k,n in sizes.items())for _ in range(3000))
  live=[z for z in groups[period,model,rule,100]if z[8]]
  actual=sum(z[9]for z in chosen)
  yield [period,model,rule,len(base),len(chosen),actual,tests[1499],tests[149],tests[2849],
         sum(z[9]>0 for z in other),sum(z[9]<0 for z in other),sum(z[9] for z in other),
         len(live),sum(z[9]for z in live)]
veto_pass={index(q) for q in x if q[21]}
csvout('selection','Период|Модель|Фильтр|Общий набор|Прошло|PnL тех же входов $|Медиана случайного отбора $|5% $|95% $|Отсекли прибыльных|Отсекли убыточных|Сумма отсева $|С новым бюджетом сделок|С новым бюджетом PnL $',list(select_audit('shift'))+list(select_audit('flipAvailable')))
def diag():
 for key,rows in sorted(groups.items()):
  period,model,method,share=key
  if method not in ('original','skip60','control','shift') or share!=100 or period not in ['17–21.12 МСК','Последние 24 ч','10 дней UTC','До последних суток']:continue
  split=co.defaultdict(list)
  for z in rows:
   q=tr[index(z)]
   tag='0–59' if q[6]<60 else ('60–149' if q[6]<150 else ('150–239' if q[6]<240 else '240–299'))
   split[tag,'Up' if z[5]==0 else 'Down','50 долей' if z[4] in ('big','early') else '$5'].append(z)
  for k,v in sorted(split.items()):yield [*key,*k,*stats(v)]
csvout('segments',cols.replace('Доступно %','Доступно %|Секунды|Сторона|Размер'),list(diag()))
# Snapshot cross-checks using the six-model export up to 21 Dec 18:00.
for name,val in [('replica',-584.93),('v3Gravia',-390.07),('v3Fast',-499.99)]:
 verify=groups['Последние 24 ч',name,'skip60',100]
 if verify:assert abs(stats(verify)[0]-val)<.01
print('Summary written',len(tr),'decisions',len(a),'account observations',len(groups),'groups')
