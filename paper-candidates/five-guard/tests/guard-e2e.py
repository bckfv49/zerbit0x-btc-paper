"""Run with Python 3.10+ and Node 24. No network, temporary paper SQLite only."""
from pathlib import Path
import sys, json, tempfile
p=Path(__file__).resolve().parents[1]
# Use the exact offline fixtures from the preceding archive, not its test runner.
driver=(p/'recovery.py').read_text(encoding='utf-8-sig')
prefix=driver[:driver.index("def check(name,data,ok):")]
exec(prefix.replace("p=Path(__file__).resolve().parent\n",""))
yy=rep(rec, """ advance(T-910)
 for(const lane of feeds.lanes)lane.socket.onclose({code:1006})""",""" const firstChange=delta(2,-930,20)
 const bad=grid(-920,0.003)
 if(scenario.includes('snap')){
  const alt=snapshot(-910,2,-930)
  alt[0].asks[0].size='20'
  alt[1].bids[0].size='20'
  alt[1].tick_size='0.003'
  send(-910,alt)
 }else if(scenario.includes('split')){
  send(-915,firstChange)
  send(-910,bad)
 }else if(scenario.includes('normal')){
  send(-915,firstChange)
  advance(T-910)
  for(const lane of feeds.lanes)lane.socket.onclose({code:1006})
 }else send(-910,[firstChange,...(scenario.includes('three')?[delta(3,-925,0)]:[]),bad])""")
yy=yy.split(" const base=snapshot(-20,2,-50)")[0]+""" const fresh=scenario.includes('newer')
 const base=snapshot(-20,fresh?4:2,-50)
 send(-20,base)
 record('after input',{skipped:feeds.lanes.map(l=>l.book?.skipped),seq:feeds.lanes.map(l=>l.book?.cursors[0]?.seq),ask:feeds.lanes.map(l=>l.book?.books[0]?.ask)})
 await run(0)
}
async function stop()"""+rec.split("async function stop()")[1].split("const entry=state('decision')")[0]+"""const entry=state('decision')
if(!peer.destroyed)send(190,delta(scenario.includes('newer')?5:3,185,96))
const result=state('end')
await stop()
write(JSON.stringify({scenario,entry,result,events}))"""
yy=rep(yy,"  send(-915,firstChange)\n  send(-910,bad)", """  send(-910,scenario.includes('three')?[firstChange,delta(3,-925,0)]:firstChange)
  send(-910,bad)""")
yy=rep(yy," }else if(scenario.includes('normal')){", """ }else if(scenario.includes('oneLane')){
  advance(T-910)
  for(const l of feeds.lanes){
   if(l.id===0){
    const packet=[firstChange,delta(3,-925,0)]
    record('primary seen',{packet,tail:bad})
    if(scenario.includes('separate')){
     l.socket.onmessage({data:JSON.stringify(packet)})
     l.socket.onmessage({data:JSON.stringify(bad)})
    }else l.socket.onmessage({data:JSON.stringify([...packet,bad])})
   }else l.socket.onclose({code:1006})
  }
 }else if(scenario.includes('normal')){""")
rz=rep(rec,"const base=snapshot(-20,2,-50)", """if(scenario.includes('warm'))send(-31,snapshot(-31,2,-70))
 const base=snapshot(-20,4,scenario.includes('fresh')?-30:scenario.includes('one')?-41:-50)""")
rz=rz.split("const entry=state('decision')")[0]+"""const entry=state('decision')
if(!peer.destroyed)send(190,delta(5,185,96))
const result=state('end')
await stop()
write(JSON.stringify({scenario,entry,result,events}))"""
mid2=rep(mid,"const dup=snapshot(60,2,50)","""const dup=snapshot(60,2,50)
 if(scenario.includes('step'))for(const v of dup)v.tick_size=scenario.includes('change')?'0.01':'0.001'""")
mid2=rep(mid2,"const l=feeds.lanes[1]","const l=feeds.lanes[scenario.includes('primary')?0:1]")
fz=rep(freeze,"const dup=snapshot(-900,2,-915)", """const dup=snapshot(-900,2,-915)
  if(scenario.includes('step'))for (const x of dup)x.tick_size='0.001'""")
fz=rep(fz," feeds.tick(feeds.meta,clock)\n await run(off)", """ if(scenario.includes('series')){
  const dup=snapshot(off-5,3+i,off-15)
  if(scenario.includes('step'))for(const x of dup)x.tick_size='0.001'
  const l=feeds.lanes[1]
  advance(m.target+off-5)
  l.socket.onmessage({data:JSON.stringify(scenario.includes('onlyUp')?dup[0]:dup)})
 }
 feeds.tick(feeds.meta,clock)
 await run(off)""")
zz=startscript()+"""
await begin(194,true)
const entry=state('decision')
const thick=scenario.includes('thick')
const prior=delta(2,100,thick?100:20)
send(110,prior)
const mark=delta(3,185,96)
const dissent=scenario.includes('latest')?delta(3,185,25):delta(2,100,thick?20:100)
if(scenario.includes('packed')) send(190,[mark,dissent])
else if(scenario.includes('reverse'))send(190,[dissent,mark])
else if(scenario.includes('early')){
 advance(m.target+190)
 for(const l of feeds.lanes){
    l.socket.onmessage({data:JSON.stringify(mark)})
    if(!l.id)l.socket.onmessage({data:JSON.stringify(dissent)})
 }
 record('alternate lane ordering',{reset:feeds.health.lastPairedReset})
}else{
 send(190,mark)
 if(!peer.destroyed)send(scenario.includes('plus')?191:190,dissent)
}
const trialFirst=state('first')
await begin(195,false)
const second=state('second')
if(!peer.destroyed)send(190,delta(2,185,96))
const end=state('end')
await stop()
write(JSON.stringify({scenario,entry,first:trialFirst,second,end,events}))"""
tt=rep(startscript(),'  l.socket.onmessage({data:JSON.stringify(payload)})',"""  if(rx===-50){
   const data=structuredClone(payload)
   const keep=scenario.startsWith('same')||scenario.startsWith('coarse')
   const alt=scenario.startsWith('coarse')||(!keep&&l.id===Number(scenario.includes('backup')))
   for(const x of data) x.tick_size=alt?'0.01':'0.001'
   record('initial step by line',{lane:l.id,data})
   l.socket.onmessage({data:JSON.stringify(data)})
  }else l.socket.onmessage({data:JSON.stringify(payload)})""")
tt+="""
await begin(194,true)
const entry=state('decision')
if(scenario.includes('lift')&&!peer.destroyed){
 const up=delta(2,95,0),high=delta(3,105,100)
 high.price_changes[0].price='.943'
 high.price_changes[1].price='.057'
 send(110,[up,high])
}
if(!peer.destroyed)send(190,delta(scenario.includes('lift')?4:2,185,96))
const end=state('end')
await stop()
write(JSON.stringify({scenario,entry,end,events}))"""
tt=rep(tt,"for(const l of feeds.lanes){\n  const payload=", "for(const l of (rx===-50&&scenario.includes('swap')?feeds.lanes.slice().reverse():feeds.lanes)){\n  const payload=")
pathbody=src[src.index('  for(let t=200;t<=1400;t+=200)'):src.rindex("  state('after_second_target')")]+"""
const end=state('end')
await stop()
const {Ledger}=await import(pathToFileURL(join(root,'pulse-five/ledger.mjs')))
const again=[]
for(let i=0;i<2;i++){
 const a=new Ledger(path,cfg)
 again.push({rows:a.db.prepare("select at,state,reason,hold,spent from trades where model='late' and start=? order by at").all(m.start),available:a.state('late').available})
 a.close()
}
write(JSON.stringify({scenario,entry,midState,end,again,events,checks,reported:JSON.parse(fs.readFileSync("status.json","utf8")).holds.late}))"""
pathbody=rep(pathbody,"else send(1160,delta(feeds.primary.cursors[0].seq+1,1155))","else send(1160,snapshot(1160,feeds.primary.cursors[0].seq+1,1155))")
sim1=zz.split("const trialFirst=")[0].replace('thick?100:20',"thick?100:scenario.includes('tiny')?'0.00000002':20")+"const midState=state('first')\n"+pathbody
sim2=tt.split("const end=state('end')")[0]+"const midState=state('first')\n"+pathbody
test=startscript()+"""
await begin(194,true)
const [when,lag,volume,kind]=scenario.split('-')
const t=+when
const delayMS=+lag
const msg=delta(2,t,+volume)
const mark=delta(kind==='restore'?4:3,200,96)
if(kind==='pack')send(210,[msg,mark])
else {
 send(t+delayMS,msg)
 if(kind==='restore')send(t+delayMS+1,delta(3,t+1,100))
 send(210,mark)
}
const end=state('end')
const dbRow=reader.prepare("select * from trades where model='late' and start=?").get(m.start)
await stop()
write(JSON.stringify({scenario,end,row:dbRow,events}))"""
cases=[str(t)+'-'+str(lag)+'-'+str(v) for t,lag in [(174,1),(174,2),(175,0),(175,1),(176,0),(174,24)] for v in [100,80,20]]
cases+=['174-1-43.95','174-1-43.96','174-2-43.95','174-2-43.96','173-3-20-restore','173-0-20-restore','174-36-80-pack','174-36-20-pack']

# The process supervisor launches the specified replay and only kills that test child.
exec(rep(driver[driver.index('def preparewait'):driver.index('def sequential')],"cmd('checking')","cmd(sc)"))
results=[]
def check(name,passed,out):
 print('PASS' if passed else 'FAIL',name,flush=True)
 results.append(dict(name=name,ok=bool(passed),data=out))
def rows(d):
 return d.get('result',d.get('end'))['rows']
def states(d):
 return [r['state'] for r in rows(d)]
with tempfile.TemporaryDirectory(prefix="guard-") as tmp:
 w=Path(tmp).resolve()
 for n in ('2','3'):
  def visit(js,sc):
   return do(w/(n+'-'+sc),js,sc,THREE='1' if n=='3' else '0')
  for sc in ['three','three-split','snap','oneLane','three-newer','three-split-newer']:
   r=visit(yy,sc)
   check('P0 floor '+n+' '+sc, states(r)==(['open'] if 'newer' in sc else []),r)
  for sc in ['primary-lift','primary-lift-swap','same-lift','coarse-lift']:
   r=visit(tt,sc)
   expected=[] if 'primary' in sc else ['open'] if 'same' in sc else ['miss']
   check('P0 tick '+n+' '+sc,states(r)==expected and (expected or not r['entry']['rows']),r)
  for sc in ['same-step','same-step-onlyUp','same-step-primary','conflict-step','step-change']:
   r=visit(mid2,sc)
   check('P1 duplicate '+n+' '+sc,states(r)==(['open'] if sc.startswith('same') else ['unknown']),r)
  for sc in ['early-one','staggered','early-fresh','warm-one']:
   r=visit(rz,sc)
   check('P1 time '+n+' '+sc,states(r)==(['open'] if 'fresh' in sc else []),r)
 for sc in ['series-step','series-step-onlyUp']:
  r=do(w/sc,fz,sc)
  check('P1 repeats '+sc,len(r['rec'])==153 and not r['faults'].get('book_reconnect') and r['unknown']==0,r)
 seed=seedDb(w)
 for sc in ['packed','split','split-tiny','split-thick','split-plus','early','latest-split']:
  wd=w/('follow-'+sc)
  setup(wd,seed)
  r=do(wd,sim1,sc)
  check('P1 evidence '+sc,states(r)==['unknown'] and all(k['available']==18.9805 for k in r['again']) and r['again'][0]==r['again'][1],r)
 for sc in ['packed','split','split-tiny','split-thick','sent','pre-tick']:
  wd=w/('crash-'+sc);setup(wd,seed)
  js=sim1.split('const midState=')[0]
  if sc=='sent':js=js.split("const entry=state('decision')")[0]
  if sc=='pre-tick':js=js.split('const mark=')[0]
  js+="""
fs.writeFileSync('ready.json',JSON.stringify({snapshot:state('beforeCrash'),events}))
await (await import('node:timers/promises')).setTimeout(60000)"""
  proc=preparewait(wd,js,'interrupt')
  try:
   entry=json.loads(read(wd/'ready.json'))
  finally:
   proc.kill();proc.wait()
  log=[{'run':entry,'db':dbinfo(wd)}]
  for shift in (2000,10000):
   r=do(wd,processJS,'checking',STAGE='retry',SHIFT=str(shift))
   log.append({'run':r,'db':dbinfo(wd)})
  check('P1 crash '+sc,all(len(x['db']['rows'])==1 and x['db']['rows'][0]['state']=='unknown' and not x['run']['submitted'] and x['db']['free']==18.9805 for x in log[1:]),log)
 for sc in cases:
  r=do(w/sc,test,sc)
  tr=rows(r)[0]['tr']
  shadow=tr.get('lateBook',{}).get('shadow',{})
  t,lag,volume,*kind=sc.split('-')
  t,lag,volume=int(t),int(lag),float(volume)
  thin=volume<43.96
  restored='restore' in kind
  late=t<=175 and t+lag>175
  if late:
   correct=states(r)==['unknown'] and tr['reason']=='late_book' and rows(r)[0]['hold']==21.0001 and shadow.get('shadowOnly') is True
   got=[(v['ms'],v['verdict']) for v in shadow.get('cases',[])]
   want=[(u,'open' if not thin or restored and t+1<175-u else 'miss' if t<175-u and not restored else 'unknown')for u in (0,1,2,6)]
   check('shadow '+sc,correct and got==want,r)
  else:
   check('control '+sc,not shadow and states(r)==(['miss']if t<=175 and thin and not restored else ['open']),r)
with Path(sys.argv[2]).open('x',encoding='utf8') as f:json.dump(results,f,ensure_ascii=False,indent=1)
failed=sum(not x['ok'] for x in results)
print('RUNS',len(results),'FAIL',failed)
sys.exit(int(bool(failed)))
