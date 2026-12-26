"""Paper-only end-to-end replay, run with Python 3.10+ and Node 24."""
from pathlib import Path
import tempfile,subprocess,sys,os,time,contextlib,sqlite3,json
p=Path(__file__).resolve().parent
root=sys.argv[1]
assert __debug__ and root in ('baseline','candidate')
def read(f):return f.read_text(encoding="utf-8-sig")
def write(f,s):f.write_bytes(s.encode('utf-8'))
def rep(s,q,w):
 assert s.count(q)==1, (q,s.count(q))
 return s.replace(q,w)
src=read(p/'depth-live.mjs')
denv={k:v for k,v in os.environ.items() if k.upper() in ('PATH','SYSTEMROOT','TEMP','TMP','TMPDIR','HOME','USERPROFILE','WINDIR','LOCALAPPDATA','COMSPEC','PATHEXT')}
denv.update(PAPER_ONLY='1',PULSE_NATIVE='off',NODE_NO_WARNINGS='1',NO_COLOR='1',PULSE_KEEP_FIVE='1',PULSE_WIRE='js')
def cmd(scen,mode='same'):
 return ['node','--input-type=module','-',str((p/root/'opt').resolve()),scen,mode]
def do(w,js,scen,mode='same',**more):
 w.mkdir(exist_ok=True)
 res=subprocess.run(cmd(scen,mode),input=js.encode(),env=dict(denv,STATE_DIRECTORY=str(w),**more),cwd=w,capture_output=True,timeout=60)
 if res.returncode:
  raise RuntimeError((scen,res.returncode,res.stdout.decode(errors='replace')[-250:],res.stderr.decode(errors='replace')[:680]))
 return json.loads(res.stdout)
def seedDb(w):
 db=w/'seed'
 outcome=do(db,src,'seed')
 assert outcome['outcome']['available']==39.9806
 return db/'paper.sqlite'
def setup(w,src=None):
 w.mkdir(exist_ok=True)
 if src:
  with contextlib.closing(sqlite3.connect(src)) as f,contextlib.closing(sqlite3.connect(w/'paper.sqlite')) as t:
   f.backup(t)
def dbinfo(w):
 with contextlib.closing(sqlite3.connect(w/'paper.sqlite')) as f:
  f.row_factory=sqlite3.Row
  assert f.execute("pragma integrity_check").fetchone()[0]=='ok'
  rows=[dict(z) for z in f.execute("select start,at,state,hold,reason,spent,pnl,json_extract(detail,'$.unknownAt') as unknownAt,json_extract(detail,'$.tr.observedAt') as observedAt, json_extract(detail,'$.tr.depthProof.seq') as proofSeq from trades where model='late' and start>=1797991200 order by at")]
  return dict(rows=rows,**dict(f.execute("select count(*) n,sum(state='unknown') as unknown,round(4114-sum(hold)+sum(pnl),7) as free from trades where model='late'").fetchone()))
def startscript():
 js=src.split('if(seed){\n for(let i=0;i<194;i++)')[0]
 assert js.endswith('}\n')
 js=rep(js,"fs.writeFileSync('twap60.jsonl','')","if(!fs.existsSync('twap60.jsonl'))fs.writeFileSync('twap60.jsonl','')")
 js=rep(js,'target:start*1000+200100','target:start*1000+200100+Number(process.env.SHIFT||0)')
 return js
rec=startscript()
rec=rep(rec,' for(let t=-1000;t<=-200;t+=200)await run(t)',""" await run(-1000)
 const old=snapshot(-960)
 old[0].asks[0].size='20'
 old[1].bids[0].size='20'
 send(-960,old)
 feeds.tick(feeds.meta,clock)
 advance(T-910)
 for(const lane of feeds.lanes)lane.socket.onclose({code:1006})
 record('lines down')
 for(let t=-800;t<=-200;t+=200)await run(t)
 advance(T-110)
 feeds.tick(feeds.meta,clock)
 for(const lane of feeds.lanes){
  assert.ok(lane.socket,'awaiting reconnect')
  lane.socket.onopen()
 }
 record('lines reconnected')""")
rec=rep(rec,' send(-50,snapshot(-50))',""" const base=snapshot(-20,2,-50)
 base[0].bids=[row(.87)]
 base[1].asks=[row(.13)]
 if(!scenario.includes('single'))base[0].asks.push(row(.93))
 if(!scenario.includes('single'))base[1].bids.push(row(.07))
 const change=delta(3,-40,scenario.includes('thin')?20:0)
 const ordered=scenario.includes('ordered')
 if(scenario.includes('staggered')){
  for(const [offset,msg] of [[-25,change],[-20,base]]){
   advance(T+offset)
   for(const l of feeds.lanes)l.socket.onmessage({data:JSON.stringify(msg)})
  }
 }else send(-20,ordered?[...base,change]:[change,...base])
 record('after input',{skipped:feeds.lanes.map(l=>l.book?.skipped),seq:feeds.lanes.map(l=>l.book?.cursors[0]?.seq),ask:feeds.lanes.map(l=>l.book?.books[0]?.ask)})""")
rec+="""
await begin(194,true)
const entry=state('decision')
if(!scenario.includes('noReplay'))send(50,delta(3,-40,scenario.includes('thin')?20:0))
if(!peer.destroyed){
 const fourth=delta(4,185,96)
 fourth.price_changes.forEach((v,i)=>{v.price=i?'0.07':'0.93'})
 send(190,fourth)
}
const result=state('end')
await stop()
const rep=JSON.parse(fs.readFileSync('status.json','utf8')),a=rep.accounts['five|S1 Late']
write(JSON.stringify({scenario,entry,result,holds:rep.holds.late,faults:rep.faults,events,available:a.available}))
"""
freeze=startscript()
freeze=rep(freeze,"assert.ok(peer&&!peer.destroyed,'peer unavailable '+rx)","if(peer.destroyed)record('between subscriptions')")
freeze=rep(freeze,' for(let t=-1000;t<=-200;t+=200)await run(t)',""" await run(-1000)
 send(-960,snapshot(-960))
 feeds.tick(feeds.meta,clock)
 send(-910,delta(2,-915,100))
 if(!scenario.includes('normal')){
  const dup=snapshot(-900,2,-915)
  const l=feeds.lanes[1]
  advance(m.target-900)
  const msg=scenario.includes('onlyUp')?dup[0]:dup
  record('delivery of snapshot identical to current depth',{msg,lane:l.id})
  l.socket.onmessage({data:JSON.stringify(msg)})
  record('after snapshot',{reset:feeds.health.lastPairedReset})
 }
 for(let t=-800;t<=-200;t+=200)await run(t)""")
freeze=rep(freeze,' send(-50,snapshot(-50))',' send(-50,delta(3,-55,100))')
freeze+="""
await begin(194,true)
const observed=[]
for(let i=1;i<=150;i++){
 const off=i*200
 if(i%5===0){
  advance(m.target+off-80)
  candleWS(m.target+off-100)
  oracle(m.target+off-100,47000)
 }
 const recover=scenario.includes('restore')&&i===50
 if(recover)send(off-10,snapshot(off-10,3+i,off-15))
 else send(off-10,delta(3+i,off-15,100))
 feeds.tick(feeds.meta,clock)
 await run(off)
 const q=reader.prepare("select state,hold from trades where model='late' and start=?").get(m.start)
 observed.push([off,feeds.lanes.every(l=>l.book?.synced(clock)),feeds.lanes[1].book?.cursors[0]?.seq,peer.destroyed,q?.state])
}
await stop()
const rep=JSON.parse(fs.readFileSync('status.json','utf8')),a=rep.accounts['five|S1 Late']
const rec=events.filter(e=>e.kind==='paired feed received').map(e=>e.rx)
write(JSON.stringify({scenario,observed,first:observed.find(x=>x[4]),attempts:a.attempts,unknown:a.unknown,available:a.available,pending:a.pending,readyPercent:a.readyPercent,
 faults:rep.faults,holds:rep.holds.late,rec,initial:events.filter(e=>e.rx<=0),resets:events.filter(e=>e.kind==='after snapshot'||e.kind==='paired reset')}))
"""
mid=startscript()+"""
await begin(194,true)
const entry=state('decision')
send(55,delta(2,50,100))
const before=state('after depth')
if(scenario!=='control'){
 const dup=snapshot(60,2,50)
 if(scenario.includes('conflict'))dup[0].asks[0].size='25'
 const a=scenario.includes('onlyUp')?dup[0]:dup
 const l=feeds.lanes[1]
 advance(m.target+60)
 record('snapshot',{a})
 l.socket.onmessage({data:JSON.stringify(a)})
 record('after snapshot',{reset:feeds.health.lastPairedReset})
}
const after=state('after snapshot')
if(!peer.destroyed)send(190,delta(3,185,96))
const end=state('after confirm')
await stop()
const rep=JSON.parse(fs.readFileSync('status.json','utf8')),a=rep.accounts['five|S1 Late']
write(JSON.stringify({scenario,entry,before,after,end,holds:rep.holds.late,faults:rep.faults,events,available:a.available}))
"""
processJS=startscript()+"""
const sleep=(await import('node:timers/promises')).setTimeout
const stage=process.env.STAGE
await begin(194,true)
const state0=state('entry')
if(stage==='afterDelta')send(110,delta(2,100,20))
if(stage==='dust'){
 send(110,delta(2,100,'0.00000002'))
 send(190,delta(3,185,96))
}
if(stage==='twins-dust')send(110,[delta(2,100,'0.00000002'),delta(2,100,100)])
if(stage==='conflict-tiny'||stage==='conflict-thin'){
 send(110,[delta(2,100,stage==='conflict-tiny'?'0.00000002':20),delta(2,100,100)])
 if(!peer.destroyed)send(190,delta(3,185,96))
}
if(stage==='twins')send(110,[delta(2,100,20),delta(2,100,100)])
if(stage==='parts'){
 send(110,delta(2,100,20))
 const up=delta(3,170,96),down=delta(3,180,96)
 up.price_changes.shift() // keep down token for first, later timestamp below
 down.price_changes.pop()
 send(190,[down,up])
}
if(stage==='drop')feeds.lanes[1].socket.onclose({code:1006})
if(stage==='miss'||stage==='fill'||stage==='retry'){
 send(110,delta(2,100,stage==='miss'?20:100))
 send(190,delta(3,185,96))
}
if(stage==='shutdown'||stage==='retry'){
 const last=state('end')
 await stop()
 const report=JSON.parse(fs.readFileSync('status.json','utf8')),a=report.accounts['five|S1 Late']
 write(JSON.stringify({at:clock,stage,inflight:state0.waiting,submitted:state0.rows.some(x=>x.at===m.target),holds:report.holds.late,
  available:a.available,unknown:a.unknown,alert:a.unknownExposure.alert,interrupted:a.unknownByReason.interrupted}))
}else{
 fs.writeFileSync('ready.json',JSON.stringify({stage,at:clock,initial:state0.waiting,late:state('beforeCrash').rows.map(x=>[x.reason,x.state,x.hold])}))
 await sleep(60000)
}
"""
def preparewait(folder,js,stage,**etc):
 w=folder
 h=subprocess.Popen(cmd('checking'),stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,env=dict(denv,STATE_DIRECTORY=str(w),STAGE=stage,**etc),cwd=w)
 h.stdin.write(js.encode())
 h.stdin.close()
 for i in range(500):
  if h.poll() is not None:raise RuntimeError(h.stderr.read().decode()[:550])
  if (folder/'ready.json').is_file() and (folder/'ready.json').stat().st_size>0:return h
  time.sleep(.025)
 h.kill();h.wait()
 raise RuntimeError('timeout')
def sequential(w,stage,seed):
 f=w/stage
 setup(f,seed)
 if stage!='shutdown':
  proc=preparewait(f,processJS,stage)
  try:
   entry=json.loads(read(f/'ready.json'))
   assert entry['initial']==1
  finally:proc.kill();proc.wait()
 else:entry=do(f,processJS,'checking',STAGE=stage)
 pre=dbinfo(f)
 steps=[dict(before=entry,db=pre)]
 for delta in [10000,20000]:
  info=do(f,processJS,'checking',STAGE='retry',SHIFT=str(delta))
  steps.append(dict(run=info,db=dbinfo(f)))
 return steps
overJS=startscript()
overJS=rep(overJS," send(-50,snapshot(-50))",""" const firstBook=snapshot(-50)
 firstBook[0].asks[0].size='20'
 firstBook[1].bids[0].size='20'
 send(-50,firstBook)""")
overJS=rep(overJS," await run(0)",""" if(process.env.STAGE==='first')send(-1,delta(2,-2,100))
 await run(0)""")
overJS+="""
const st=process.env.STAGE
const sleep=(await import('node:timers/promises')).setTimeout
await begin(194,true)
if(st==='other'){
 fs.writeFileSync('ready.json',JSON.stringify(state('standby')))
 while(!fs.existsSync('first-ended'))await sleep(12)
 send(1,delta(2,-2,100))
 send(192,delta(3,185,100))
 await run(200)
 const next=state('overlapSend')
 send(390,delta(4,385,96))
 const final=state('overlapFinal')
 let err=null
 try{await stop()}catch(e){err=e.message}
 const rep=JSON.parse(fs.readFileSync('status.json','utf8'))
 write(JSON.stringify({next,final,err,holds:rep.holds.late,reasons:rep.reasons.late}))
}else{
 send(190,delta(3,185,100))
 const first=state('first')
 await stop()
 write(JSON.stringify(first))
}
"""
def overlap(w,seed=None):
 setup(w,seed)
 h=preparewait(w,overJS,'other',SHIFT='0')
 try:
  standby=json.loads(read(w/'ready.json'))
  try:
   do(w,overJS,'checking',STAGE='first')
   denied=False
  except RuntimeError as err:
   if "five_ledger_in_use" not in str(err):raise
   denied=True
  afterFirst=dbinfo(w)
  write(w/'first-ended','1')
  h.wait(15)
  if h.returncode:raise RuntimeError(h.stderr.read().decode()[:550])
  second=json.loads(h.stdout.read())
  afterSecond=dbinfo(w)
  return dict(denied=denied,standby=standby,afterFirst=afterFirst,second=second,final=afterSecond)
 finally:
  if h.poll() is None:h.kill();h.wait()
clock=startscript()+"""
await begin(194,true)
const [age,d,size]=scenario.split('-').map(Number)
send(175-age+d,delta(2,175-age,size))
send(176+d,delta(3,176,96))
const end=state('end')
await stop()
write(JSON.stringify(end))
"""
results=[]
def check(name,data,ok):
 print('PASS' if ok else 'FAIL',name,flush=True)
 results.append(dict(name=name,ok=ok,data=data))
with tempfile.TemporaryDirectory(prefix='five-recovery-') as name:
 w=Path(name).resolve()
 seed=seedDb(w)
 for sc in ['early','ordered','early-noReplay','ordered-noReplay','early-thin','staggered','staggered-noReplay']:
  d=do(w/sc,rec,sc)
  check('pre-snapshot '+sc,d,not d['entry']['rows'] and not d['result']['rows'] and d['available']==4114)
 for sc in ['normal','repeat','repeat-onlyUp']:
  d=do(w/sc,freeze,sc)
  check('availability '+sc,d,len(d['rec'])==153 and d['pending']==1 and d['unknown']==0 and all(x[1] for x in d['observed']))
 for sc in ['control','same','same-onlyUp','conflict']:
  d=do(w/sc,mid,sc)
  row=d['end']['rows'][0]
  check('in flight '+sc,d,(row['state'],row['hold'])==( ('unknown',21.0001) if sc=='conflict' else ('open',20.09)))
 for k,orig in [('full',None),('limited',seed)]:
  d=overlap(w/k,orig)
  final=d['final']
  check('owner '+k,d,d['denied'] and len(final['rows'])==1 and final['rows'][0]['state']=='open' and final['free']==(19.8906 if orig else 4093.91))
 for stage in ['sent','afterDelta','twins','parts','drop','fill','miss','shutdown','dust','twins-dust','conflict-thin','conflict-tiny']:
  d=sequential(w,stage,seed)
  retried=stage in ('miss','dust')
  bought=retried or stage=='fill'
  result=d[2]['db']
  valid=(d[1]['run']['submitted']==retried and not d[2]['run']['submitted']
   and len(result['rows'])==1+int(retried) and result['free']==(19.8906 if bought else 18.9805)
   and result['rows'][-1]['state']==('open' if bought else 'unknown'))
  check('restart '+stage,d,valid)
 for age in [0,1,2]:
  for lag in [0,1,2,24]:
   for volume in [100,20]:
    sc=f'{age}-{lag}-{volume}'
    d=do(w/sc,clock,sc)
    row=d['rows'][0]
    tr=row['tr']
    if lag>age:
     good=row['state']=='unknown' and row['hold']==21.0001 and row['reason']=='late_book' and tr.get('lateBook',{}).get('changed')==[volume!=100]*2
    else:
     good=(row['state'],row['hold'])==( ('open',20.09) if volume==100 else ('miss',0))
    check('clock age-lag-volume '+sc,d,good)
with Path(sys.argv[2]).open('x',encoding='utf-8') as f:json.dump(results,f,ensure_ascii=False,indent=1)
failed=sum(not x['ok'] for x in results)
print('RUNS',len(results),'FAIL',failed)
sys.exit(int(bool(failed)))
