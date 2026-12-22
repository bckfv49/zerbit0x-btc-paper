from contextlib import closing
import sys, traceback
from legacy import load_legacy, RESUMED
import json,sqlite3,time,collections,hashlib
def unavailable(label,error):
 # Keep locations for operators without exposing raw exchange data in logs.
 frames=traceback.extract_tb(error.__traceback__)[-4:]
 where=' > '.join(f"{frame.name}@{frame.lineno}" for frame in frames)
 print(label,type(error).__name__,where,file=sys.stderr)

accounts={}
observations=[]
first_obs=int(time.time()*1000)-480000
# These are derived comparisons only. A simulation failure must never
# interrupt ingestion or suppress the original account histories.
try:
 from guard import START, derive
except Exception as error:
 unavailable("guard unavailable",error)
 START,derive=10**14,None
journals={}
near_start=10**12
near_logs={n:dict(fills=[],pending=10**12) for n in ('Replica','Replica Near')}

paired=collections.defaultdict(dict)
starts={}
names=dict(zip('replica replicaFast replicaGravia v3 v3Fast v3Gravia lateControl late5 late6 lateGravia5 lateGravia6'.split(),['Replica','Replica Fast','Replica + Gravia','V3','V3 Fast','V3 + Gravia','Late Control','Late $5','Late $6','Late $5 + Gravia','Late $6 + Gravia']))
minute_pending={}
minute_unfunded={}
def read(m,variants,db='paper'):
 path='/var/lib/zerbit-'+m+'/'
 with open(path+'status.json') as f:status=json.load(f)
 with closing(sqlite3.connect('file:'+path+db+'.sqlite?mode=ro',uri=True)) as con:
  read_samples(m,variants,db,status,con)

def read_samples(m,variants,db,status,con):
 from coverage import coverage
 info=coverage(m,status)
 if m=='vega-paper':
  free=(status.get('summary')or{}).get('available')
  if isinstance(free,(float,int)) and 0<=free<21.01:info['lowCash']=round(free,2)
 if m in ('replica','replica-near'):
  near_logs[next(iter(variants))]=dict(fills=[],pending=10**12)
 if status.get('common'):starts[m]=status['common']['start']
 groups={}
 def init(name):
  groups[name]=collections.defaultdict(lambda:[0,0])
  accounts[name]=dict(**info,attempts=0,pending=0,open=0,points=[],time=status['time'],started=status.get('models',{}).get(db,{}).get('started',status.get('started')),source=status.get('transport'),lag=status.get('rxLag'),age=status.get('age'),ready=status.get('ready'),rx=status.get('rxAt'),backlog=status.get('faults',{}).get('nex_backlog',0))
 scenes=['control','queue','half','thin','slowHalf']
 if m=='competition':
  journals.clear()
  journals.update({name:[] for name in names.values()})
  for k in names:
   for s in scenes:init(s+'|'+names[k])
 else:
  for name in variants:
   init(name)
   if name not in names.values():journals[name]=[]
 test=m in ('replica','fast-replica','latency-v3','fast-v3','gravia-replica','gravia-v3')
 if test:
  base=next(iter(variants))
  filtered='minute|'+base+' · 60с'
  init(filtered)
 identifiers={v:k for k,v in names.items()}
 for data, in con.execute('select data from samples'):
  r=json.loads(data)
  if r['start']>=START:
   if m=='competition':
    # One and the same decision, depth proof and fill as normal vs control.
    row={k:r[k] for k in ('solo','leg','order','rate','start','at','side','settledMs','payouts','control','refGap','strictV1') if k in r}
    if r['model'].startswith('v3') or r['model']=='replicaFast':
     row['initial']=r.get('initial')
     row['depth']={'175':(r.get('depth') or {}).get('175')}
    for k in r['accounts']:
     if not (r.get('entryRisk') or {}).get('reason') and k not in r.get('cashSkips',[]):journals[names[k]].append((row,'control'))
   elif m in ('down','vega-paper','replica-twap'):
    for name,key in variants.items():journals[name].append((r,key))
  if m=='competition':pairs=((s+'|'+names[k],s) for k in r['accounts'] for s in scenes)
  else:
   pairs=list(variants.items())
   if test and (r['leg'] not in ('big','early') or r['sec']>=60):
    pairs.append((filtered,variants[base]))
  for name,key in pairs:
   if m=='competition':
    model=identifiers[name.split('|',1)[1]]
    skip_scene=model+'/'+key in r.get('cashSkips',[])
   if m=='late' and r['leg']!='late':key='trade'
   skipped_late=m=='late' and r['leg']!='late' and identifiers[name] in r.get('cashSkips',[])
   if m=='late' and r['leg']=='late' and key not in r:continue
   accounts[name]['attempts']+=1
   if r.get('commonId') and (m!='competition' or key=='control') and not name.startswith('minute|'):
    signal=r['signal'+key[-1]] if m=='late' and r['leg']=='late' else r['commonId']
    expected=None if skipped_late or (m=='competition' and model in r.get('cashSkips',[])) else (r.get(key) or {}).get('fill')
    paired[name][signal]=hashlib.sha256(json.dumps(
       [r['start'],r['sec'],r['at'],r['leg'],r['side'],r['condition'],r.get('nex'),
        r.get('payouts'),r.get('settledMs'),expected],sort_keys=True,separators=(',',':')).encode()).digest()
   if skipped_late or (m=='competition' and skip_scene):continue
   f=(r.get(key) or {}).get('fill')
   if name in near_logs and r['start']>=near_start:
    log=near_logs[name]
    if f and r.get('payouts'):log['fills'].append((r['start'],r['side'],r['leg'],r['sec']))
    elif f or not r.get(key):log['pending']=min(log['pending'],r['start'])
   if test and name==base and (r.get(key) or {}).get('reason')=='cash':
    minute_unfunded.setdefault(name,set()).add(r['start']+300)
   if test and name==base and not r.get('payouts') and (f or not r.get(key) or r[key].get('resting')):
    minute_pending[name]=min(r['start'],minute_pending.get(name,r['start']))
   if not f:continue
   if r.get('at',0)>=first_obs and (r.get(key) or {}).get('prints'):
    observations.append((name,r,r[key]))
   if 'payouts' not in r:
    accounts[name]['pending']+=1
    accounts[name]['open']+=f['cost']
    continue
   a=groups[name][r['start']]
   a[0]+=r['payouts'][r['side']]/1e6*f['qty']-f['cost']
   a[1]+=1
 for name,g in groups.items():
  accounts[name]['points']=[[t+300,round(p,7),n] for t,(p,n) in sorted(g.items())]
 if test:accounts['minute|'+base]=accounts[base]
def paired_snapshot():
 paired.clear()
 minute_pending.clear()
 minute_unfunded.clear()
 starts.clear()
 read('competition',{})
 for m,k in [('replica','replica'),('latency-v3','v3'),('fast-replica','replicaFast'),('fast-v3','v3Fast'),('gravia-replica','replicaGravia'),('gravia-v3','v3Gravia')]:
  read(m,{names[k]:'175' if 'v3' in m else 'trade'})
 read('late',dict(zip(list(names.values())[6:],['base','plain5','plain6','gravia5','gravia6'])))
 if 'competition' not in starts:return None
 start=starts['competition']
 waiting=[]
 for model in names.values():
  control='control|'+model
  if (starts.get(accounts[model]['service'])!=start or paired[model]!=paired[control]
      or any(time.time()-accounts[n]['time']/1000>45 for n in (model,control))):
   waiting.append(model)
 return dict(start=start,waiting=waiting,active=sum(bool(paired[n]) for n in names.values()))

def synchronized_snapshot():
 first=paired_snapshot()
 if not first or not first['waiting']:return first
 # The writer commits before the readers. During a settlement they can
 # straddle a refresh. Wait at most one heartbeat and read BOTH sides again.
 pending={accounts[n]['service']:accounts[n]['time'] for n in first['waiting']}
 if any(time.time()*1000-stamp>45000 for stamp in pending.values()):return first
 until=time.monotonic()+8
 while pending and time.monotonic()<until:
  for service,stamp in list(pending.items()):
   with open('/var/lib/zerbit-'+service+'/status.json') as file:
    if json.load(file)['time']>stamp:del pending[service]
  if pending:time.sleep(.25)
 return paired_snapshot()

def main():
 global near_start
 from coverage import coverage, save_coverage, cache
 try:
  with open('/var/lib/zerbit-replica-near/status.json') as f:near_start=int(json.load(f)['started'])//1000
 except FileNotFoundError:
  near_start=10**12
 except Exception as error:
  unavailable("near start unavailable",error)
  near_start=10**12
 common=synchronized_snapshot()
 read('down',{'Replica Down':'trade'})
 read('vega-paper',{'Vega Paper':'trade'})
 for k in ['confirmed','retry']:read('replica-twap',{'TWAP '+k.title():'trade'},k)
 try:
  with open('/var/cache/pulse-dashboard/wallets.json') as f: accounts.update(json.load(f))
 except FileNotFoundError: pass
 experiments,missing=load_legacy(coverage,cache.setdefault('legacy_journals',{}))
 accounts.update(experiments)
 try:
  from strict import derive as strict_account
  if not derive:raise RuntimeError('missing journal')
  accounts['legacy|Replica Strict']=strict_account(accounts['control|Replica'],[item for item in journals['Replica'] if not item[0].get('solo')],int(time.time()*1000))
 except Exception as error:
  unavailable('strict comparison unavailable',error)
 shadowError=False
 try:
  accounts.update(derive(accounts,journals,int(time.time()*1000)))
 except Exception as error:
  unavailable('shadow comparisons unavailable',error)
  shadowError=True
 try:
  from first_entry import derive_first
  accounts.update(derive_first(accounts,journals,int(time.time()*1000)))
 except Exception as error:
  unavailable('first entry comparison unavailable',error)
 reactionInfo=None
 try:
  from reaction import derive as reaction_accounts
  tabs,reactionInfo=reaction_accounts(accounts,journals,int(time.time()*1000),common)
  accounts.update(tabs)
 except Exception as error:
  unavailable('reaction comparison unavailable',error)
 near=None
 near_rows=accounts.get('zerbit0x',{}).pop('nearEntries',None)
 try:
  from near_compare import compare
  read('replica-near',{'Replica Near':'trade'})
  near=compare(accounts,near_logs,near_rows)
 except Exception as error:
  unavailable('near comparison unavailable',error)
 five=None
 try:
  from five import read_five
  extra,five=read_five()
  if accounts.keys() & extra.keys():raise ValueError('duplicate paper account')
  accounts.update(extra)
 except Exception as error:
  unavailable('five accounts unavailable',error)
  five=None
 focus=None
 try:
  from focus import read_focus
  selected,focus=read_focus()
  if accounts.keys() & selected.keys():raise ValueError('duplicate paper account')
  accounts.update(selected)
 except Exception as error:
  unavailable('focus unavailable',error)
  focus=None
 risk=None
 if focus:
  try:
   from risk import read_synced
   from pathlib import Path
   start_risk=int(Path(__file__).with_name('risk-start.txt').read_text('ascii').strip())
   extra,meta,recent,sample=read_synced(accounts,focus,start_risk,read_focus)
   if accounts.keys() & extra.keys():raise ValueError('duplicate paper account')
   accounts.update(recent)
   focus=sample
   accounts.update(extra)
   risk=meta
  except Exception as error:
   unavailable('risk comparison unavailable',error)
 minute=None
 try:
  from minute import read_minute
  fresh,meta=read_minute(accounts,minute_pending,unfunded=minute_unfunded)
  if accounts.keys() & fresh.keys():raise ValueError('duplicate paper account')
  accounts.update(fresh)
  minute=meta
 except Exception as error:
  unavailable('minute test unavailable',error)
 reactionLive=None
 try:
  from reaction_live import read_live
  fresh,meta=read_live(accounts,minute_pending,minute_unfunded)
  if accounts.keys() & fresh.keys():raise ValueError('duplicate paper account')
  accounts.update(fresh)
  reactionLive=meta
 except Exception as error:
  unavailable('reaction accounts unavailable',error)
 fastCombo=None
 try:
  from fast_combo import compare as compare_fast, KEY as fast_key
  live,meta=compare_fast(accounts,minute_pending)
  if fast_key in accounts:raise ValueError('duplicate paper account')
  accounts[fast_key]=live
  fastCombo=meta
 except Exception as error:
  unavailable('fast combo unavailable',error)
 traders=None
 try:
  from traders import read_traders
  extra,meta=read_traders()
  if accounts.keys() & extra.keys():raise ValueError('duplicate paper account')
  accounts.update(extra)
  traders=meta
 except Exception as error:
  unavailable('traders unavailable',error)
 save_coverage()
 for tag,v in accounts.items():
  for r,tr in v.pop('_impact',[]):observations.append((tag,r,tr))
 ab=None
 try:
  from ab import load_ab
  ab=load_ab(accounts)
 except Exception as error:
  unavailable('AB unavailable',error)
 if ab:
  try:
   from impact import update,prints
   events=[e for tag,r,tr in observations for e in prints(tag,r,tr,first_obs)]
   ab['impact']=update(accounts,ab,events)
  except Exception as error:
   unavailable('markouts unavailable',error)
 retired=set(['control|Late Control', 'queue|Late Control', 'half|Late Control', 'thin|Late Control', 'slowHalf|Late Control', 'control|Late $5', 'queue|Late $5', 'half|Late $5', 'thin|Late $5', 'slowHalf|Late $5', 'control|Late $6', 'queue|Late $6', 'half|Late $6', 'thin|Late $6', 'slowHalf|Late $6', 'control|Late $5 + Gravia', 'queue|Late $5 + Gravia', 'half|Late $5 + Gravia', 'thin|Late $5 + Gravia', 'slowHalf|Late $5 + Gravia', 'control|Late $6 + Gravia', 'queue|Late $6 + Gravia', 'half|Late $6 + Gravia', 'thin|Late $6 + Gravia', 'slowHalf|Late $6 + Gravia', 'Late Control', 'Late $5', 'Late $6', 'Late $5 + Gravia', 'Late $6 + Gravia', 'Replica Down', 'Vega Paper', 'TWAP Confirmed', 'TWAP Retry', 'legacy|Maker · 46¢', 'legacy|Replica Strict', 'guard|Late Control · база', 'guard|Late Control · $50', 'guard|Late $5 · база', 'guard|Late $5 · $50', 'guard|Late $6 · база', 'guard|Late $6 · $50', 'guard|Late $5 + Gravia · база', 'guard|Late $5 + Gravia · $50', 'guard|Late $6 + Gravia · база', 'guard|Late $6 + Gravia · $50', 'guard|Replica Down · база', 'guard|Replica Down · $50', 'guard|Vega Paper · база', 'guard|Vega Paper · $50', 'guard|TWAP Confirmed · база', 'guard|TWAP Confirmed · $50', 'guard|TWAP Retry · база', 'guard|TWAP Retry · $50'])
 # Retain exact balances and timestamps when an operator parks a forward test.
 from pathlib import Path
 parked=Path(__file__).with_name('paused.json')
 if parked.exists():
  cutoff=json.loads(parked.read_text('utf-8'))
  for key,ts in cutoff.items():
   if key not in accounts:continue
   a=accounts[key]
   if a.get('open') or a.get('pending') or a['time']>1000*ts:continue
   a.update(stoppedAt=ts,ready=None,readyPercent=None)
   retired.add(key)
  for prefix,meta,count in (('m60|',minute,6),('mix|',fastCombo,1)):
   keys=[k for k in cutoff if k.startswith(prefix)]
   if meta and len(keys)==count and all(k in retired for k in keys):
    through=min(cutoff[k] for k in keys)//300*300
    meta.update(archived=True,through=through,waiting=[] if count==6 else False)
    if count==1:meta.update(ready=True,previous=False)
 for key in retired:
  if key in accounts:accounts[key]['archived']=True
 with open('/var/lib/zerbit-competition/status.json') as f:
  entrySince=(json.load(f).get('entrySince') or 0)//1000
 print(json.dumps(dict(entrySince=entrySince,ab=ab,traders=traders,fastCombo=fastCombo,reactionLive=reactionLive,minute=minute,risk=risk,now=int(time.time()),accounts=accounts,focus=focus,five=five,near=near,legacyErrors=missing,shadowError=shadowError,reaction=reactionInfo,resumed=RESUMED,common=common),separators=(',',':'),allow_nan=False))

if __name__=='__main__':
 main()
