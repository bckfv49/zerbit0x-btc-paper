from score import *
import sys
sys.path.insert(0,str(P.parents[1]/'opt'/'pulse-dashboard'))
from risk import simulate,DEPOSIT,LIMIT
def asrecord(r):
 return {**r,'ask':r['initial'][0][0],'tr':r['control'],'payouts':[0,1000000]if r['winner'] else [1000000,0]}
def compare(seq,period):
 out=[]
 for model in MODELS:
  trials=sub(seq,model,'focus')
  records=sorted([asrecord(x)for x in trials],key=lambda q:q['at'])
  old=score(sub(seq,model,'base'))
  focus=score(trials)
  rows=[dict(stage='base',**old),dict(stage='focus',**focus)]
  for label,cap in [('band',DEPOSIT),('risk',LIMIT)]:
   view=simulate(model,records,0,10**14,cap)
   s=pointscore(view['points'])
   assert view['pending']==0 and abs(view['balance']-s['balance'])<1e-5
   rows.append(dict(stage=label,**s,skips=view['skips']))
  for r in rows:out.append(dict(period=period,model=model,**r))
  if period in ['days','dev','extra60','stress30']:print(period,model,*['%d/%+.0f/%.0f'%(v['n'],v['pnl'],v['dd']) for v in rows])
 return out
if __name__=='__main__':
 import csv
 days=rows(DAYS)
 actual=compare(days,'days')
 valid=rows(['08-14']);stress=rows(HIDDEN[:-1])
 actual+=compare(valid,'extra60')+compare(stress,'stress30')+compare(valid+days,'all60')
 if not legacy:
  assert len(actual)==96 and actual==json.loads((P/'audited-risk.json').read_bytes())
  print('Verified 96 corrected comparisons, excluding the private development journal.')
  sys.exit()
 with (P/'risk.csv').open(encoding='utf-8-sig',newline='')as f:
  expected=[r for r in list(csv.reader(f,delimiter=';'))[1:] if r[0]!='dev']
 assert len(expected)==len(actual)==96
 for row,ref in zip(actual,expected):
  assert [row['period'],MODELS[row['model']],row['stage']]==ref[:3]
  assert [row[k]for k in ('n','pnl','dd','balance')]==[float(n.replace(',','.'))for n in ref[3:7]]
  assert [str(row.get('skips',{}).get(k,'')) for k in ('band','limit')]==ref[7:]
 print('Verified 96 historical comparisons, excluding the private development journal.')
