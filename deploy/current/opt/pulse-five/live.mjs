import {applyTick} from '../zerbit-competition/tick-rules.mjs'
// Public feeds in, five virtual ledgers out. No trading account or signing key.
import fs from 'node:fs'
import {execute as executeDepth} from '../zerbit-competition/depth.mjs'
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
const mirrors=Object.fromEntries(Object.keys(routes).map(k=>[k,subscribe(k,ledger,fault)]))
const tape=new Tape(),oracle=new Oracle('twap60.jsonl',tape),spot=candles(tape,fault)
const gate=new MarketGate(),rel=new Releases(gate,{wait:5000})
const reasons={},usage={}
let meta,book,sock,next=0,ping=0,opened=0,lookup=0,loading=false,nowMarket=0
let reportAt=0,resolveAt=0,settling=false,trimAt=0,frame,oldReady=0,liveReady=false
function disconnect(reason){
 const s=sock
 sock=null;book=null
 rel.cancel(Date.now(),reason||'disconnect')
 if(s){s.close();if(reason)fault(reason)}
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
  let messages
  try{const item=JSON.parse(e.data);messages=Array.isArray(item)?item:[item]}catch{return disconnect('parse')}
  for(const x of messages){
   const before=b.snapshots
   try{rel.read(b,x,at)}catch(err){if(!b.failed)throw err;return disconnect(failure(err))}
   if(x?.event_type==='tick_size_change'||b.snapshots>before){
    try{applyTick(m,x,at,gate)}catch{return disconnect('tick')}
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
   gate.open(meta)
  }
 }catch{fault('metadata')}finally{loading=false}
}
function decide(id,at,why){
 const hold=k=>{inc(holds[id]??={},k);reasons[id]=k}
 if(why)return hold(why)
 const use=usage[id]??=ledger.use(id,meta.start)
 const intent=decision(id,frame,book.books,meta,at,use)
 if(intent.hold)return hold(intent.hold)
 const {side,order}=intent
 const {start,condition,rate,min}=meta
 const depth=book.levels(side,at)
 if(!probe(depth,order,rate,min).fill)return hold('thin')
 const r={...intent,start,condition,rate,at,age:book.age(at),sec:(at-start*1000)/1000,frame,seq:book.cursors[side].seq}
 if(!ledger.submit(id,r))return hold('cash')
 delete usage[id]
 reasons[id]='submitted';inc(visits,id)
 rel.add(book,side,at,delay,false,x=>{
  const {levels,...tr}=x
  const row={model:id,start,side}
  const out=tr.reason?tr:executeDepth(row,ledger.depthHistory(id,start),levels,d=>probe(d,order,rate,min))
  const v={...tr,...out,ownDepth:row.ownDepth,executionVersion:row.executionVersion}
  ledger.complete(id,at,v)
  if(tr.reason)hold(tr.reason)
  delete usage[id]
 })
}
const samples=[]
function report(now){
 const accounts={}
 const percent=id=>samples.length?Math.round(1000*samples.reduce((n,x)=>n+Number(x[id]),0)/samples.length)/10:null
 for(const [id,name]of Object.entries(names)){
  const shared=!!routes[id]
  const status=shared?mirrors[id].health():{time:now,ready:liveReady,age:book?.age(now)??null}
  accounts['five|'+name]={...ledger.state(id),...status,gaps,readyPercent:percent(id),readySpan:samples.length,source:shared?'shared':sock?.source||'waiting',spotTime:shared?null:tape.newest}
 }
 const status={paper:true,start,version:1,now,accounts,market:meta?.start,gravia:tape.lastReport,binance:tape.newest,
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
 frame=tape.frame(current,t)
 if(meta?.official&&frame.exact&&Math.abs(frame.K-meta.official)>.005)frame={hold:'anchor_mismatch'}
 liveReady=!!book?.ready(t)&&!!book.cursors[0]&&!!book.cursors[1]
 if(t>=start*1000){
  const why=!meta?'market':gate.blocked(t)||(!liveReady?'book':!spot.live(t)?'spot':frame.hold)
  for(const id of takers)decide(id,Date.now(),why)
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
function shutdown(){
 clearInterval(timer);disconnect('shutdown');spot.close()
 for(const s of Object.values(mirrors))s.close()
 report(Date.now());ledger.close();process.exit(0)
}
const timer=setInterval(tick,200)
process.on('SIGINT',shutdown);process.on('SIGTERM',shutdown)
tick()

