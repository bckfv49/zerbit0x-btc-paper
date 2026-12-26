from contextlib import closing
from pathlib import Path
import sys, traceback
from legacy import load_legacy, RESUMED
import json,sqlite3,time,collections,hashlib
def unavailable(label,error):
 # Keep locations for operators without exposing raw exchange data in logs.
 frames=traceback.extract_tb(error.__traceback__)[-4:]
 where=' > '.join(f"{frame.name}@{frame.lineno}" for frame in frames)
 print(label,type(error).__name__,where,file=sys.stderr)

# Optional process-local memo supplied only by the refresh loop.
# No SQLite connection or live account object survives a refresh.
memo=globals().get('_memo')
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

def execution_version(path=Path('/var/lib/pulse-dashboard/execution-version.json')):
 try:
  payload=json.loads(path.read_bytes())
  since,version=payload['since'],payload['version']
  if type(since) is not int or not 1_600_000_000<=since<10_000_000_000 or not isinstance(version,str) or not version.strip():
   raise ValueError('bad execution version')
  return dict(since=since,version=version.strip()[:80])
 except FileNotFoundError:
  return None
 except (OSError,ValueError,TypeError,KeyError) as error:
  unavailable('execution version unavailable',error)
  return dict(invalid=True)

def execution_reasons(accounts,root=Path('/var/lib')):
 # The status file and SQLite commit are independent. Publish reasons only
 # when attempts and outcomes still reconcile with the account snapshot.
 five_ids={'A1 Fav':'fav','A1 Adaptive':'adaptive','S1 Late':'late',
           'Replica Fast · фильтр 10¢':'clean','V3 + Gravia · 60с':'minute'}
 for group in ('ab','five'):
  selected={k.split('|',1)[1]:a for k,a in accounts.items() if k.startswith(group+'|')}
  if not selected:continue
  folder=root/('pulse-'+group)
  path=folder/'paper.sqlite'
  try:
   if not path.is_file():continue
   if group=='five':
    status=json.loads((folder/'status.json').read_bytes())
    holds=status.get('holds',{})
    for label,a in selected.items():
     if status.get('start',0)*1000==a.get('started') and isinstance(holds.get(five_ids.get(label)),dict):
      a['checks']=holds[five_ids[label]]
   with closing(sqlite3.connect(path.as_uri()+'?mode=ro',uri=True,timeout=.15)) as db:
    if group=='ab':
     sql="""SELECT model, CASE WHEN json_extract(body,'$.qty')>0 THEN 'fill'
         WHEN json_extract(body,'$.ended') IS NOT NULL THEN 'miss' ELSE 'open' END AS phase,
         json_extract(body,'$.ended'), count(*) FROM orders GROUP BY 1,2,3"""
    else:
     sql='SELECT model,state,reason,count(*) FROM trades GROUP BY 1,2,3'
    by_id=collections.defaultdict(collections.Counter)
    for model,state,why,count in db.execute(sql):
     by_id[model][state,why]+=count
   for label,a in selected.items():
    counter=by_id.get(a.get('id') if group=='ab' else five_ids.get(label),{})
    counts=lambda state:sum(n for (s,_),n in counter.items() if s==state)
    if sum(counter.values())!=a['attempts']+counts('excluded'):continue
    if group=='ab' and (counts('miss')!=a['miss'] or counts('fill')!=a['filled']):continue
    if group=='five' and counts('excluded')!=a['blocked']:continue
    for state,key in [('excluded','beforeOrder'),('miss','unfilledReasons')]:
     a[key]={why or 'unknown':n for (s,why),n in counter.items() if s==state}
  except (OSError,sqlite3.Error,ValueError,TypeError,KeyError,AttributeError) as error:
   unavailable(group+' reasons unavailable',error)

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
  if m=='replica-near':
   holds=status.get('models',{}).get(db,{}).get('skips',{})
   accounts[name]['checks']={k:n for k,n in holds.items() if not k.startswith('entry_') and type(n) is int}
  if status.get('transport')=='shared' and m!='competition':
   late=(status.get('sourceSkips') or {}).get('no_fresh_book')
   if type(late) is int:accounts[name]['sharedBookChecks']=late
 # Control is required for reconciliation only. Stress cases are internal.
 scenes=['control']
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
 templates={k:[(scene+'|'+label,scene,k) for scene in scenes] for k,label in names.items()}
 standard=[(name,key,None) for name,key in variants.items()]

 def project(batch):
  # Only effects that depend on the exact bytes in this batch. The current
  # cutoff, liveness, reservation limits and settlement clock stay outside.
  attempts=collections.defaultdict(int)
  outcomes=collections.Counter()
  fingerprints=collections.defaultdict(dict)
  history=collections.defaultdict(list)
  changes,outstanding,comparisons,unfunded,pending,trades=[],[],[],[],[],[]
  for data, in batch:
   r=json.loads(data)
   if r['start']>=START:
    if m=='competition':
     # One and the same decision, depth proof and fill as normal vs control.
     row={k:r[k] for k in ('solo','leg','order','rate','start','at','side','settledMs','payouts','control','refGap','strictV1') if k in r}
     if r['model'].startswith('v3') or r['model']=='replicaFast':
      row['initial']=r.get('initial')
      row['depth']={'175':(r.get('depth') or {}).get('175')}
     for k in r['accounts']:
      if not (r.get('entryRisk') or {}).get('reason') and k not in r.get('cashSkips',[]):history[names[k]].append((row,'control'))
    elif m in ('down','vega-paper','replica-twap'):
     for name,key in variants.items():history[name].append((r,key))
   if m=='competition':pairs=(p for k in r['accounts'] for p in templates[k])
   else:
    pairs=standard.copy()
    if test and (r['leg'] not in ('big','early') or r['sec']>=60):
     pairs.append((filtered,variants[base],None))
   for name,key,model in pairs:
    if m=='competition':
     skip_scene=model+'/'+key in r.get('cashSkips',[])
    if m=='late' and r['leg']!='late':key='trade'
    skipped_late=m=='late' and r['leg']!='late' and identifiers[name] in r.get('cashSkips',[])
    if m=='late' and r['leg']=='late' and key not in r:continue
    attempts[name]+=1
    if r.get('commonId') and (m!='competition' or key=='control') and not name.startswith('minute|'):
     signal=r['signal'+key[-1]] if m=='late' and r['leg']=='late' else r['commonId']
     expected=None if skipped_late or (m=='competition' and model in r.get('cashSkips',[])) else (r.get(key) or {}).get('fill')
     fingerprints[name][signal]=hashlib.sha256(json.dumps(
        [r['start'],r['sec'],r['at'],r['leg'],r['side'],r['condition'],r.get('nex'),
         r.get('payouts'),r.get('settledMs'),expected],sort_keys=True,separators=(',',':')).encode()).digest()
    if skipped_late or (m=='competition' and skip_scene):
     outcomes[name,'beforeOrder','cash']+=1
     continue
    f=(r.get(key) or {}).get('fill')
    tr=r.get(key) or {}
    if not f and not (tr.get('resting') or tr.get('pending')):
     why=tr.get('reason') or tr.get('endReason') or ('unknown' if tr else None)
     if isinstance(why,str):
      phase='beforeOrder' if why=='cash' or why.startswith('entry_') else 'unfilledReasons'
      outcomes[name,phase,why]+=1
    if name in near_logs:
     if f and r.get('payouts'):comparisons.append((name,r['start'],(r['start'],r['side'],r['leg'],r['sec'])))
     elif f or not r.get(key):comparisons.append((name,r['start'],None))
    if test and name==base and (r.get(key) or {}).get('reason')=='cash':
     unfunded.append((name,r['start']+300))
    if test and name==base and not r.get('payouts') and (f or not r.get(key) or r[key].get('resting')):
     pending.append((name,r['start']))
    if not f:continue
    if (r.get(key) or {}).get('prints'):
     trades.append((name,r,r[key]))
    if 'payouts' not in r:
     outstanding.append((name,f['cost']))
    else:
     changes.append((name,r['start'],r['payouts'][r['side']]/1e6*f['qty']-f['cost']))
  return attempts,fingerprints,history,changes,outstanding,comparisons,unfunded,pending,trades,outcomes

 cursor=con.execute('select data from samples')
 source=(m,db,tuple(variants.items()),START)
 index=0
 while batch:=cursor.fetchmany(256):
  key=(source,index)
  index+=1
  if memo is None:
   result=project(batch)
  else:
   result=memo.get(key,batch,project)
  attempts,fingerprints,history,changes,outstanding,comparisons,unfunded,pending,trades,outcomes=result
  for (name,phase,why),n in outcomes.items():
   bucket=accounts[name].setdefault(phase,{})
   bucket[why]=bucket.get(why,0)+n
  for name,n in attempts.items():accounts[name]['attempts']+=n
  for name,values in fingerprints.items():paired[name].update(values)
  for name,items in history.items():journals[name].extend(items)
  for name,t,item in comparisons:
   if t<near_start:continue
   log=near_logs[name]
   if item is not None:log['fills'].append(item)
   else:log['pending']=min(log['pending'],t)
  for name,t in unfunded:minute_unfunded.setdefault(name,set()).add(t)
  for name,t in pending:minute_pending[name]=min(t,minute_pending.get(name,t))
  for item in trades:
   if item[1].get('at',0)>=first_obs:observations.append(item)
  for name,cost in outstanding:
   accounts[name]['pending']+=1
   accounts[name]['open']+=cost
  # Preserve row order, including rounding at the same market boundaries.
  for name,t,value in changes:
   a=groups[name][t]
   a[0]+=value
   a[1]+=1
 for name,g in groups.items():
  accounts[name]['points']=[[t+300,round(p,7),n] for t,(p,n) in sorted(g.items())]
  accounts[name].setdefault('beforeOrder',{})
  accounts[name].setdefault('unfilledReasons',{})
INDEPENDENT={'Replica','Replica Near','Replica Fast','Replica + Gravia','V3','V3 Fast','V3 + Gravia',
             'five|A1 Fav','five|A1 Adaptive','five|S1 Late','legacy|Отмена по дисбалансу'}
AB_IDS={prefix+suffix for prefix in ('rep','rf','rg','v3','vf','vg') for suffix in ('','20','rx15','rx20')} | {
 'vgNear','fav','fav150','fav240','adaptive','adaptive150','adaptive240','maker','safe','moment','tick','tickFair'}
TRADER_IDS=set('mo rat egh shark grid gridT wex dust purple tms bone pre zer z46 turn split'.split())

def execution_class(key,a):
 if a.get('external'):return 'reference'
 if key in INDEPENDENT:return 'paper'
 if key.startswith('ab|') and a.get('id') in AB_IDS and a.get('delay') in (175,750):return 'paper'
 if key.startswith('traders|') and a.get('id') in TRADER_IDS:return 'paper'
 return 'comparison'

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
 retired=set(['Late Control', 'Late $5', 'Late $6', 'Late $5 + Gravia', 'Late $6 + Gravia', 'Replica Down', 'Vega Paper', 'TWAP Confirmed', 'TWAP Retry', 'legacy|Maker · 46¢', 'legacy|Replica Strict', 'guard|Late Control · база', 'guard|Late Control · $50', 'guard|Late $5 · база', 'guard|Late $5 · $50', 'guard|Late $6 · база', 'guard|Late $6 · $50', 'guard|Late $5 + Gravia · база', 'guard|Late $5 + Gravia · $50', 'guard|Late $6 + Gravia · база', 'guard|Late $6 + Gravia · $50', 'guard|Replica Down · база', 'guard|Replica Down · $50', 'guard|Vega Paper · база', 'guard|Vega Paper · $50', 'guard|TWAP Confirmed · база', 'guard|TWAP Confirmed · $50', 'guard|TWAP Retry · база', 'guard|TWAP Retry · $50'])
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
 # Keep controls until all dependencies (including Strict) have been read.
 # A journal replay can test a rule but cannot prove independent execution.
 for key in list(accounts):
  if key.startswith(('control|','minute|')):del accounts[key]
  else:accounts[key]['executionClass']=execution_class(key,accounts[key])
 for key in retired:
  if key in accounts:accounts[key]['archived']=True
 execution_reasons(accounts)
 with open('/var/lib/zerbit-competition/status.json') as f:
  entrySince=(json.load(f).get('entrySince') or 0)//1000
 lag=None
 try:
  from lag_history import snapshot
  value=snapshot()
  json.dumps(value,allow_nan=False)
  lag=value
 except Exception as error:
  unavailable('lag_history',error)
 print(json.dumps(dict(lag=lag,executionVersion=execution_version(),entrySince=entrySince,ab=ab,traders=traders,fastCombo=fastCombo,reactionLive=reactionLive,minute=minute,risk=risk,now=int(time.time()),accounts=accounts,focus=focus,five=five,near=near,legacyErrors=missing,shadowError=shadowError,reaction=reactionInfo,resumed=RESUMED,common=common),separators=(',',':'),allow_nan=False))

def selected_snapshot(root=Path('/var/lib')):
 # Publish only the entries enabled by the A/B service. The ledger still
 # contains all past profiles, including the ones that remain on pause.
 from ab import load_ab
 from five import read_five
 from traders import read_suite,EXPECTED
 keep=['traders|Sharky6999','ab|V3 + Gravia · TWAP · Near','ab|Taker 155–255 · Тики · TWAP','ab|A1 Fav · ≤150 с','five|S1 Late']
 rows={}
 suite=load_ab(rows,root/'pulse-ab')
 original={'vgNear','tickFair','fav150'}
 resumed=('adaptive150','moment','tick')
 enabled=set(suite['entryIds'])
 if enabled not in (original,original.union(resumed)):raise ValueError('unexpected A/B selection')
 if enabled!=original:
  by_id={a['id']:key for key,a in rows.items()}
  intervals=root/'pulse-dashboard/ab-resume.json'
  history=json.loads(intervals.read_bytes()) if intervals.exists() else {}
  for ident in resumed:
   key=by_id[ident]
   keep.append(key)
   if ident in history:
    start,end=history[ident]
    if not (type(start)==type(end)==int and 0<start<end):raise ValueError('invalid model pause')
    rows[key].setdefault('gaps',[]).append([start,end,'пауза модели'])
    rows[key]['resumedAt']=end
 rows.update(read_five(root/'pulse-five/status.json')[0])
 rows.update(read_suite(root/'pulse-traders/status.json',EXPECTED)[0])
 selected={key:rows[key] for key in keep}
 for key,a in selected.items():
  if execution_class(key,a)!='paper':raise ValueError('unexpected selection')
  a['executionClass']='paper'
 execution_reasons(selected,root)
 lag=None
 try:
  from lag_history import snapshot
  lag=snapshot()
 except Exception as error:
  unavailable('lag_history',error)
 return dict(fiveOnly=True,executionVersion=execution_version(),now=int(time.time()),accounts=selected,
             lag=lag,legacyErrors=[],shadowError=False,common=dict(active=len(selected),waiting=[]))

if __name__=='__main__':
 import os
 if os.environ.get('PULSE_KEEP_FIVE')=='1':
  print(json.dumps(selected_snapshot(),separators=(',',':'),allow_nan=False))
 else:
  main()
