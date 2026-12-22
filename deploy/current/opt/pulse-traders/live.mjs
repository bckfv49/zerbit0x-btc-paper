import {applyTick} from '../zerbit-competition/tick-rules.mjs'
// Public data only. This process has no exchange account, wallet, signing or order endpoint.
import fs from 'node:fs'
import {Quality,wsWinner,closingSide,recover} from './quality.mjs'
import {Store} from './store.mjs'
import {Books,failure} from './nex-book.mjs'
import {MarketGate} from './market-gate.mjs'
import {candles,Oracle} from './inputs.mjs'
import {Tape} from './tape.mjs'
import {targets,fetchMarket} from './markets.mjs'
import {ids,specs,frame} from './rules.mjs'
import {trade,printFill,tick,cancel} from './engine.mjs'
import {guarded,TradeSpot,watchOrders} from './protection.mjs'
const dir=process.env.STATE_DIRECTORY
if(!dir||process.env.PAPER_ONLY!=='1')throw Error('paper simulation only')
const config=JSON.parse(fs.readFileSync('start.json'))
const file=dir+'/paper.sqlite'
if(!fs.existsSync(file)&&fs.existsSync(dir+'/status.json'))throw Error('missing ledger')
const store=new Store(file,config,Date.now())
const tape=new Tape(),oracle=new Oracle('twap60.jsonl',tape)
const faults={},fault=k=>{faults[k]=(faults[k]||0)+1}
const spot=candles(tape,fault),channels=new Map(),resolutions=new Map()
const quality=new Quality(store,channels,Date.now())
const riskSpot=new TradeSpot((price,now)=>{
 for(const id of guarded){
  const a=store.a[id]
  for(const p of Object.values(a.markets))if(p.orders.length)
   watchOrders(a,p,price,now,store.rec(id))
 }
},fault)
let stopped=false
const url='wss://ws-subscriptions-clob.polymarket.com/ws/market'
class Channel{
 constructor(req){
  this.req=req;this.models=ids.filter(id=>specs[id][1].includes(req.period))
  this.gate=new MarketGate();this.book=null;this.sock=null
  this.gate.onRefine=at=>this.clear('tick',at)
  this.next=0;this.closed=false;this.seen=new Set();this.prints=0
 }
 clear(reason,now){
  for(const id of this.models){
   const a=store.a[id],p=a.markets[this.req.slug]
   if(p?.orders.length)cancel(a,p,reason,now,store.rec(id))
  }
 }
 reset(why){
  const s=this.sock
  this.sock=null;this.book=null;this.next=Date.now()+1500
  if(s)try{s.close()}catch{}
  this.clear(why,Date.now());this.ready=false
  if(why!=='rotation')fault(why)
 }
 stop(){
  this.closed=true;this.reset('rotation')
  store.release(this.req.slug,'rotation',Date.now())
 }
 async lookup(){
  this.loading=true
  try{
   const m=await fetchMarket(this.req)
   if(this.closed)return
   if(!this.meta){this.meta=m;this.gate.open(m)}
   else if(m.condition!==this.meta.condition||m.rate!==this.meta.rate||m.tokens.join()!==this.meta.tokens.join()){
    this.reset('identity');this.invalid=true
   }else if(m.official)this.meta.official=m.official
  }catch(e){
   if(!this.meta)this.next=Date.now()+6000
   if(this.req.end*1000>Date.now())fault(e.message==='inactive'?'inactive':'lookup')
  }finally{this.loading=false;this.checkAnchor=Date.now()+20000}
 }
 usable(now){
  const m=this.meta
  if(this.closed||this.invalid||!m||this.gate.blocked(now)||!this.gate.audit||!this.gate.confirmed||
    now-this.gate.audit.at>70000||(now<m.end*1000&&!spot.live(now))||!this.book?.cursors[0]||!this.book.cursors[1])return false
  if(now>=m.end*1000){
   return m.period===300&&now<(m.end+20)*1000&&this.gate.checked>=m.end*1000&&
    now-this.gate.checked<=2500&&closingSide(tape,m,now)!==null&&this.book.synced(now)
  }
  return this.book.ready(now)
 }
 connect(){
  const m=this.meta,book=this.book=new Books(m,m.period>900?2200:500)
  const s=this.sock=new WebSocket(url)
  this.opened=Date.now();this.ping=this.opened+8500
  s.onopen=()=>{if(s===this.sock)s.send(JSON.stringify({type:'market',initial_dump:true,custom_feature_enabled:true,assets_ids:m.tokens}))}
  s.onerror=s.onclose=()=>{if(this.sock===s)this.reset('socket')}
  s.onmessage=e=>{
   if(s!==this.sock||e.data==='PONG')return
   let items
   try{items=JSON.parse(e.data)}catch{return this.reset('parse')}
   const now=Date.now()
   for(const v of Array.isArray(items)?items:[items]){
    if(v.market!==m.condition)continue
    if(v.event_type==='market_resolved'){
     const w=wsWinner(m,v,now)
     this.invalid=true;this.reset('rotation')
     if(w===null)fault('resolution_unverified')
     else{quality.confirm(m,w,'ws',now);quality.release(now);resolutions.delete(m.slug)}
     store.flush()
     return
    }
    if(v.event_type==='book'||v.event_type==='price_change'||v.event_type==='tick_size_change'){
     const before=book.snapshots
     if(v.event_type!=='tick_size_change'){
      try{book.read(v,now)}catch(err){return this.reset(failure(err))}
     }
     if(v.event_type==='tick_size_change'||book.snapshots>before){
      let changed
      try{changed=applyTick(m,v,now,this.gate)}catch{return this.reset('tick')}
      if(changed)this.clear('tick',now)
     }
     if(book.blocked)this.clear('blocked',now)
     continue
    }
    if(v.event_type!=='last_trade_price')continue
    const event=trade(m,v,now)
    if(!event||this.seen.has(event.uid))continue
    this.seen.add(event.uid)
    if(this.seen.size>6000)this.seen.delete(this.seen.values().next().value)
    this.prints++
    if(!this.usable(now)||now<config.start*1000)continue
    for(const id of this.models){
     if(id!=='shark'&&now>=m.end*1000)continue
     const a=store.a[id]
     if(a.markets[m.slug]?.orders.length)printFill(a,id,m,event,now,store.rec(id))
    }
   }
   if(store.events.length)store.flush()
  }
 }
 run(now){
  const m=this.meta
  if(this.invalid)return
  if(!m){if(!this.loading&&now>=this.next)void this.lookup();return}
  if(now<m.end*1000&&!m.official&&!this.loading&&now>m.start*1000+3000&&now>=this.checkAnchor)void this.lookup()
  if(now>=m.end*1000&&!this.after){this.after=true;this.gate.next=0;this.clear('end',now)}
  if(m.period===300&&now>=(m.end-17)*1000&&now<(m.end+20)*1000&&!this.gate.busy&&now-this.gate.checked>1200)
    this.gate.next=0
  void this.gate.poll(m,now)
  if(!this.sock){
   if(now>=this.next&&!this.closed)this.connect()
   return
  }
  const b=this.book
  if(now<m.end*1000&&now-(b.last||this.opened)>15000||b.blocked&&now-b.blocked>1500)return this.reset('idle')
  if(this.sock.readyState===1&&now>=this.ping){this.sock.send('PING');this.ping=now+8500}
  this.ready=this.usable(now)
  for(const id of this.models){
   const a=store.a[id],p=a.markets[m.slug]
   if(p?.orders.length)cancel(a,p,'expired',now,store.rec(id),o=>o.deadline<=now)
  }
  if(!this.ready||now<config.start*1000){
   if((now<m.end*1000&&!spot.live(now))||b.blocked||this.gate.blocked(now)||b.last&&now-b.last>b.limit+1250)
    this.clear('feed',now)
   return
  }
  const x=now>=m.end*1000?
   {sec:now/1000-m.start,up:null,K:tape.reports.get(m.start*1000)?.p,final:closingSide(tape,m,now)}:frame(m,tape,now)
  if(!x){this.clear('spot',now);return}
  x.refSpot=riskSpot.price(now)
  if(m.period===300&&x.sec>=285){
   x.accepting=!!this.gate.acceptedAt&&now-this.gate.acceptedAt<=2500&&
    (x.sec<300||this.gate.acceptedAt>=m.end*1000)&&(!m.official||Math.abs(x.K-m.official)<=.01)
  }
  this.lastFrame={at:now,up:x.up,anchor:Boolean(x.K),close:x.final}
  for(const id of this.models){
   if(x.sec<0&& !['pre','bone','wex'].includes(id))continue
   if(x.sec>=m.end-m.start&&id!=='shark')continue
   if(id==='shark'&&m.period===300&&!x.accepting){
    const a=store.a[id]
    cancel(a,a.markets[m.slug],'acceptance',now,store.rec(id));continue
   }
   if(id==='pre'&&x.sec>=0){const a=store.a[id];cancel(a,a.markets[m.slug],'open',now,store.rec(id));continue}
   if(id==='mo'&&x.up===null){const a=store.a[id];cancel(a,a.markets[m.slug],'oracle',now,store.rec(id));continue}
   const signal=id==='wex'?frame(m,tape,now,true):x
   if(tick(store.a[id],id,m,signal,b,now,store.rec(id)))store.dirty.add(id)
  }
 }
 report(now){
  return {period:this.req.period,start:this.req.start,ready:!!this.ready&&!this.invalid,age:this.book?.age(now)??null,
   prints:this.prints,frame:this.lastFrame||null,itode:this.gate.audit?.takerDelay,tick:this.meta?.tickSize,reason:this.gate.blocked(now),rate:this.meta?.rate,
   updates:this.book?.changes||0,checked:this.gate.checked??null}
 }
}
let timer,rotateAt=0,reportAt=0,resolveAt=0,trimAt=0,pollAt=0,sampleAt=0
const samples=Object.fromEntries(ids.map(id=>[id,[]]))
function rotate(now){
 const next=targets(now,config.start)
 // Keep already subscribed expired markets long enough to receive the resolution event.
 for(const [k,c] of channels)if(!c.closed&&!c.invalid&&c.meta&&now>=c.meta.end*1000&&now<(c.meta.end+90)*1000)
  next.set(k,c.req)
 for(const [k,c] of channels)if(!next.has(k)){c.stop();channels.delete(k)}
 for(const [k,m] of next)if(!channels.has(k))channels.set(k,new Channel(m))
 for(const a of Object.values(store.a))for(const p of Object.values(a.markets)){
  if(p.end*1000<=now&&!next.has(p.slug)&&!p.executions)store.release(p.slug,'empty',now)
 }
}
async function settle(m){
 resolutions.set(m.slug,Infinity)
 let w=null
 try{w=await recover(m)}catch{fault('payout')}
 if(stopped)return
 if(w!==null){
  const c=channels.get(m.slug)
  if(c){c.invalid=true;c.stop()}
  quality.confirm(m,w,'clob',Date.now())
  quality.release(Date.now())
  resolutions.delete(m.slug)
 }else resolutions.set(m.slug,Date.now()+15000)
}
function snapshot(now){
 store.flush(now)
 const accounts={}
 const stream=[...channels.values()].map(c=>c.report(now))
 for(const id of ids){
  const [name,periods]=specs[id]
  const feeds=stream.filter(x=>periods.includes(x.period)&&x.start*1000<=now&&(x.start+x.period)*1000>now)
  const ages=feeds.map(x=>x.age).filter(x=>x!=null)
  const t=samples[id]
  accounts['traders|'+name]={...store.status(id,now),id,source:'direct',time:now,ready:feeds.some(x=>x.ready),age:ages.length?Math.min(...ages):null,
   readyPercent:t.length?Math.round(t.reduce((sum,k)=>sum+k,0)*1000/t.length)/10:null,readySpan:t.length,spotTime:tape.newest||null}
 }
 const status={...config,accounts,now,stream,releases:quality.s.releases,spot:tape.newest,oracle:tape.lastReport,
  riskTick:riskSpot.last?.t??null,connected:spot.live(now)&&!stopped,faults}
 fs.writeFileSync(dir+'/status.tmp',JSON.stringify(status)+'\n',{mode:0o600})
 fs.renameSync(dir+'/status.tmp',dir+'/status.json')
}
function loop(){
 const now=Date.now()
 spot.tick(now)
 riskSpot.tick(now)
 if(now>=pollAt){pollAt=now+250;try{oracle.poll(now)}catch{fault('oracle')}}
 if(now>=trimAt){trimAt=now+30000;tape.trim(now)}
 if(now>=rotateAt){rotateAt=now+900;rotate(now)}
 for(const c of channels.values())c.run(now)
 quality.measure(now);quality.release(now)
 if(now>=sampleAt&&now>=config.start*1000){
  sampleAt=now+1000
  for(const id of ids){
   const current=[...channels.values()].filter(c=>c.models.includes(id)&&c.req.start*1000<=now&&now<c.req.end*1000)
   if(current.length){const a=samples[id];a.push(+current.some(c=>c.ready));if(a.length>300)a.shift()}
  }
 }
 if(now>=resolveAt){
  resolveAt=now+2000
  for(const m of store.pending(now)){
   if(now<(m.end+45)*1000||quality.s.payouts[m.slug])continue
   if(now>=(resolutions.get(m.slug)||0))void settle(m)
  }
 }
 if(now>=reportAt){reportAt=now+4000;snapshot(now)}
 else store.flush()
}
function shutdown(){
 stopped=true;clearInterval(timer);spot.close();riskSpot.close()
 for(const c of channels.values())c.stop()
 snapshot(Date.now());store.db.close();process.exit(0)
}
console.info('paper revision 2026-12-21 TWAP, edge, maker protection, Sharky',Date.now())
process.on('SIGINT',shutdown);process.on('SIGTERM',shutdown)
loop();timer=setInterval(loop,70)
