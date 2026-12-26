import {trace,recordingStatus,closeRecorder,recordingEnabled} from '../zerbit-competition/recorder.mjs'
import {gridReason} from '../zerbit-competition/execution-clock.mjs'
const fiveOnly=process.env.PULSE_KEEP_FIVE==='1'
import {applyTick} from '../zerbit-competition/tick-rules.mjs'
// Public feeds in, five virtual ledgers out. No trading account or signing key.
import fs from 'node:fs'
import {execute as executeDepth,preview} from '../zerbit-competition/depth.mjs'
import {Ledger} from './ledger.mjs'
import {Tape,routes,names,takers,decision,delay} from './rules.mjs'
import {Oracle,candles,market,subscribe,payouts} from './inputs.mjs'
import {follow} from './base/public-feed.mjs'
import {Books,failure} from './base/nex-book.mjs'
import {Releases} from './base/release.mjs'
import {MarketGate} from './base/market-gate.mjs'
import {probe,maxAge} from './base/paired-core.mjs'
const dir=process.env.STATE_DIRECTORY
if(!dir||process.env.PAPER_ONLY!=='1')throw Error('paper service only')
const config=JSON.parse(fs.readFileSync('start.json','utf8'))
const {start}=config
const path=dir+'/paper.sqlite'
if(!fs.existsSync(path)&&fs.existsSync(dir+'/status.json'))throw Error('refuse to reset missing ledger')
const ledger=new Ledger(path,config)
const faults={},holds=ledger.get('holds')||{},visits=ledger.get('visits')||{},gaps=ledger.get('gaps')||[]
const inc=(o,k)=>{o[k]=(o[k]||0)+1}
const fault=k=>inc(faults,k)
const last=ledger.get('heartbeat')
if(last&&Date.now()-last>15000&&Date.now()>start*1000){
 gaps.push([Math.max(start,Math.floor(last/1000)),Math.ceil(Date.now()/1000),'пауза теста'])
 ledger.set('gaps',gaps)
}
const entries=fiveOnly?['late']:takers
if(fiveOnly&&!takers.includes('late'))throw Error('S1 Late missing')
// Existing copies may still need the original payout broadcasts. The main
// producer is relay-only and creates no new signals.
const mirrors=Object.fromEntries(Object.keys(routes).map(k=>[k,subscribe(k,ledger,fault)]))
const tape=new Tape(),oracle=new Oracle('twap60.jsonl',tape),spot=candles(tape,fault)
const gate=new MarketGate(),rel=new Releases(gate,{wait:5000,clock:true})
gate.onRefine=at=>{
 if(!meta)return
 meta.gridRx=at
 trace('pulse-five','tick',{start:meta.start,step:meta.tickSize,source:'audit'},at)
}
const reasons={},usage={}
let meta,book,sock,next=0,ping=0,opened=0,lookup=0,loading=false,nowMarket=0
let reportAt=0,resolveAt=0,settling=false,trimAt=0,frame,oldReady=0,liveReady=false
function disconnect(reason){
 const s=sock
 sock=null;book=null
 rel.cancel(Date.now(),reason||'disconnect')
 if(s){
  trace('pulse-five','disconnect',{reason:reason||'rotation',source:s.source,start:nowMarket})
  s.close();if(reason)fault(reason)
 }
 next=Date.now()+(reason?600:0)
}
function connect(m){
 const s=sock=follow(m,'wss://ws-subscriptions-clob.polymarket.com/ws/market',undefined,true)
 const b=book=new Books(m,maxAge)
 opened=Date.now();ping=opened+8000
 s.onopen=()=>{if(sock===s)s.send(JSON.stringify({type:'market',assets_ids:m.tokens,custom_feature_enabled:true,initial_dump:true}))}
 s.onmessage=e=>{
  if(s!==sock||e.data==='PONG')return
  const at=Date.now()
  if(recordingEnabled)trace('pulse-five','book_frame',{start:m.start,source:s.source,connection:opened,raw:String(e.data)},at)
  let messages
  try{const item=JSON.parse(e.data);messages=Array.isArray(item)?item:[item]}catch{return disconnect('parse')}
  // Notices missed by a disconnected subscriber are attached to the
  // initial snapshot. Apply them before that book can authorize a decision.
  const alert=messages.length===1&&messages[0]?.event_type==='paired_dispute'
  const alerts=alert?messages:messages[0]?.pairedAlerts
  if(Array.isArray(alerts))for(const notice of alerts){
   if(notice?.market!==m.condition||notice.start!==m.start)continue
   for(const id of ledger.dispute(notice)){
    delete usage[id]
    inc(holds[id]??={},'evidence_conflict')
    reasons[id]='evidence_conflict'
    trace('pulse-five','evidence_conflict',{model:id,notice},at)
   }
  }
  if(alert)return
  if(!rel.prepareFrame(b,messages,at))return disconnect('ambiguous_frame')
  for(const x of messages){
   const before=b.snapshots
   try{rel.read(b,x,at)}catch(err){if(!b.failed)throw err;return disconnect(['snapshot_jump','snapshot_conflict','epoch_reset','time_regression'].includes(err.message)?err.message:failure(err))}
   if(x?.event_type==='tick_size_change'||b.snapshots>before){
    try{
     if(applyTick(m,x,at,gate))trace('pulse-five','tick',{start:m.start,step:m.tickSize,source:'ws',exchange:m.tickAt},at)
    }catch{return disconnect('tick')}
   }
   if(b.blocked)rel.cancel(at,'unverified_book')
  }
 }
 s.onclose=()=>{if(s===sock)disconnect('book_reconnect')}
}
async function load(t){
 loading=true;lookup=Date.now()+3500
 try{
  const fresh=await market(t)
  if(t===Math.floor(Date.now()/300000)*300){
   meta=fresh
   trace('pulse-five','market',{start:t,condition:meta.condition,tokens:meta.tokens,step:meta.tickSize,rate:meta.rate,min:meta.min,official:meta.official})
   gate.open(meta)
  }
 }catch{fault('metadata')}finally{loading=false}
}
function decide(id,at,why){
 const audit={model:id,at,start:meta?.start??nowMarket,version:tape.version,step:meta?.tickSize,seq:book?.cursors[0]?.seq,epoch:book?.cursors[0]?.epoch}
 const hold=k=>{inc(holds[id]??={},k);reasons[id]=k;trace('pulse-five','reject',{...audit,reason:k},at)}
 if(why)return hold(why)
 const use=usage[id]??=ledger.use(id,meta.start)
 const intent=decision(id,frame,book.books,meta,at,use)
 trace('pulse-five','signal',{...audit,intent,frame,use},at)
 if(intent.hold)return hold(intent.hold)
 const {side,order}=intent
 const {start,condition,rate,min}=meta
 const raw=book.levels(side,at)
 const invalid=gridReason(order.maxPrice,meta.tickSize,raw)
 if(invalid||meta.tickAt>at||meta.gridRx>at)return hold(invalid||'future_tick')
 const history=ledger.depthHistory(id,start)
 const depth=preview({model:id,start,side},history,raw)
 // A signal based on an exhausted ask cannot silently pay the next level.
 if(intent.ask!=null&&depth[0]?.[0]!==intent.ask)return hold('depth_consumed')
 if(!probe(depth,order,rate,min).fill)return hold('thin')
 const r={...intent,placedStep:meta.tickSize,placedEpoch:book.cursors[side].epoch,
  placedSeq:book.cursors[side].seq,start,condition,tokens:meta.tokens,rate,min,at,age:book.age(at),sec:(at-start*1000)/1000,frame,seq:book.cursors[side].seq}
 if(!ledger.submit(id,r))return hold('cash')
 delete usage[id]
 reasons[id]='submitted';inc(visits,id)
 trace('pulse-five','submit',{...audit,side,order,target:at+delay},at)
 rel.add(book,side,at,delay,false,x=>{
  const {levels,depthProof,...tr}=x
  const row={model:id,start,side}
  const out=tr.reason?tr:executeDepth(row,ledger.depthHistory(id,start),levels,d=>probe(d,order,rate,min))
  const v={...tr,...out,ownDepth:row.ownDepth,executionVersion:row.executionVersion}
  if(depthProof&&['cap_or_depth','depth_consumed'].includes(v.reason))v.depthProof=depthProof
  ledger.complete(id,at,v)
  if(v.lateBook?.shadow){
   const {shadow,...lateBook}=v.lateBook
   trace('pulse-five','result',{...audit,side,tr:{...v,lateBook}},v.observedAt)
   trace('pulse-five','late_shadow',{...audit,side,shadow},v.observedAt)
  }else trace('pulse-five','result',{...audit,side,tr:v},v.observedAt)
  if(v.reason){inc(holds[id]??={},v.reason);reasons[id]=v.reason}
  delete usage[id]
 },undefined,String(at),order.maxPrice,{model:id,intent:r,history})
}
const samples=[]
function report(now){
 const accounts={}
 const percent=id=>samples.length?Math.round(1000*samples.reduce((n,x)=>n+Number(x[id]),0)/samples.length)/10:null
 for(const [id,name]of Object.entries(names)){
  const shared=!!routes[id]
  const status=shared?mirrors[id].health():{time:now,ready:liveReady,age:book?.age(now)??null}
  accounts['five|'+name]={...ledger.state(id,now),...status,gaps,readyPercent:percent(id),readySpan:samples.length,source:shared?'shared':sock?.source||'waiting',spotTime:shared?null:tape.newest}
 }
 const status={recording:recordingStatus(),entryIds:entries,paper:true,start,version:1,now,accounts,market:meta?.start,gravia:tape.lastReport,binance:tape.newest,
   source:sock?.source,frame:frame?.hold?null:frame,hold:frame?.hold||null,reasons,holds,visits,faults,gate:gate.report(now)}
 const file=dir+'/status'
 fs.writeFileSync(file+'.tmp',JSON.stringify(status)+'\n',{mode:0o600})
 fs.renameSync(file+'.tmp',file+'.json')
 ledger.tx(()=>{
  ledger.set('visits',visits);ledger.set('holds',holds);ledger.set('heartbeat',now)
 })
}
function tick(){
 const t=Date.now(),current=Math.floor(t/300000)*300
 if(current!==nowMarket){
  nowMarket=current;meta=null;lookup=0
  disconnect(null)
  for(const id of takers)delete usage[id]
 }
 spot.tick(t)
 if(t>=trimAt){tape.trim(t);trimAt=t+30000}
 try{oracle.poll(t)}catch{fault('oracle_read')}
 if(!loading&&!meta&&t>=lookup)void load(current)
 if(meta){
  void gate.poll(meta,t)
  if(!sock&&t>=next)connect(meta)
  else if(sock){
   if(t-(book.last||opened)>10000||book.blocked&&t-book.blocked>3000)disconnect('book_idle')
   else if(sock.readyState===1&&t>=ping){ping=t+8000;sock.send('PING')}
  }
 }
 const decisionAt=Date.now()
 if(Math.floor(decisionAt/300000)*300!==current)return
 frame=tape.frame(current,decisionAt)
 if(meta?.official&&frame.exact&&Math.abs(frame.K-meta.official)>.005)frame={hold:'anchor_mismatch'}
 liveReady=!!book?.ready(decisionAt)&&!!book.cursors[0]&&!!book.cursors[1]
 if(t>=start*1000){
  const why=!meta?'market':gate.blocked(decisionAt)||(!liveReady?'book':!spot.live(decisionAt)?'spot':frame.hold)
  for(const id of entries)decide(id,Date.now(),why)
  if(t>=oldReady+1000){
   oldReady=t
   const s={}
   for(const id in names)s[id]=routes[id]?t-mirrors[id].health().time<10000&&mirrors[id].health().ready:liveReady
   samples.push(s);if(samples.length>300)samples.shift()
  }
 }
 if(!settling&&t>=resolveAt){resolveAt=t+15000;settling=true;void payouts(ledger,fault).finally(()=>{settling=false})}
 if(t>=reportAt){reportAt=t+4000;report(t)}
}
let closing=false
async function shutdown(){
 if(closing)return
 closing=true
 clearInterval(timer);disconnect('shutdown');spot.close()
 for(const s of Object.values(mirrors))s.close()
 await closeRecorder()
 report(Date.now());ledger.close();process.exit(0)
}
const timer=setInterval(tick,200)
process.on('SIGINT',shutdown);process.on('SIGTERM',shutdown)
tick()

