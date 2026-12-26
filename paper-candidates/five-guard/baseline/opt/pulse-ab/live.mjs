import {trace,recordingStatus,closeRecorder,recordingEnabled} from '../zerbit-competition/recorder.mjs'
import {gridReason,onGrid} from '../zerbit-competition/execution-clock.mjs'
const fiveOnly=process.env.PULSE_KEEP_FIVE==='1'
import {execute as executeDepth,preview} from '../zerbit-competition/depth.mjs'
import {applyTick} from '../zerbit-competition/tick-rules.mjs'
// A/B runner. No wallet, signer, API keys, order endpoint or access to the original ledgers.
import fs from 'node:fs'
import {all,name,signals,largeOrSmall,momentum,makerPlan,reaction} from './rules.mjs'
import {Ledger} from './ledger.mjs'
import {mature,risk,expire,sellPrint,queueGap} from './execution.mjs'
import {Tape,decision} from './tape.mjs'
import {Books,failure} from './base/nex-book.mjs'
import {Releases} from './base/release.mjs'
import {TradeWindow} from './base/trade-window.mjs'
import {MarketGate} from './base/gate.mjs'
import {probe} from './base/paired-core.mjs'
import {wsWinner} from './base/result.mjs'
import {settleDue} from './settlement.mjs'
import {Oracle,market,candles} from './inputs.mjs'
import {network} from './network.mjs'
const dir=process.env.STATE_DIRECTORY
if(!dir||process.env.PAPER_ONLY!=='1')throw Error('paper only')
const config=JSON.parse(fs.readFileSync('start.json'))
if(!fs.existsSync(dir+'/paper.sqlite')&&fs.existsSync(dir+'/status.json'))throw Error('state missing')
const ledger=new Ledger(dir+'/paper.sqlite',config)
const tape=new Tape(),oracle=new Oracle('twap60.jsonl',tape),ticks=new TradeWindow(),channels=new Map()
const faults={},holds={},counts={},quotes=[],samples=[],lag=[]
const boot=Date.now(),net=network(config.bench)
const inc=(d,k)=>{d[k]=(d[k]||0)+1}
const fault=k=>inc(faults,k)
const hold=(a,k)=>inc(holds[a.id]??={},k)
// The entire original profile remains bound to the ledger. Only admission changes.
const selectedIds=new Set(['vgNear','tickFair','fav150','adaptive150','moment','tick'])
const entries=fiveOnly?all.filter(p=>selectedIds.has(p.id)):all
if(fiveOnly&&entries.length!==selectedIds.size)throw Error('paper selection missing')
const core=entries.filter(a=>a.kind==='core'),moment=entries.filter(a=>a.kind==='moment'),makers=entries.filter(a=>a.kind==='maker'),fav=entries.filter(a=>a.kind==='a1')
const spot=candles(tape,fault,(t,at)=>{
 const closes=[]
 for(let k=6;k>=0;k--){
  const c=tape.candles.get(t-k*1000)
  if(!c)return trace('pulse-ab','reject',{source:'candle',reason:'missing_close',t},at)
  closes.push({c})
 }
 drive(false,closes,t,Date.now())
})
let fast,rx=0,next=0,stopped=false,regime=null,entered=0
const startAt=ms=>Math.floor(ms/300000)*300
const lastPrice=now=>ticks.last&&now-ticks.last.t<=1800?ticks.last.c:null
function connect(){
 const s=fast=new WebSocket('wss://stream.binance.com:443/ws/btcusdt@trade')
 ticks.reset();rx=Date.now()
 const reset=()=>{
  if(fast!==s)return
  trace('pulse-ab','disconnect',{source:'@trade'})
  fast=null;next=Date.now()+1400;ticks.reset();fault('tickReconnect');s.close()
  const c=channels.get(startAt(Date.now()));if(c)c.protect(Date.now())
 }
 s.onclose=s.onerror=reset
 s.onmessage=e=>{
  if(fast!==s)return
  const at=Date.now()
  if(recordingEnabled)trace('pulse-ab','@trade',{raw:String(e.data)},at)
  let raw
  try{raw=JSON.parse(e.data)}catch{return reset()}
  const x=ticks.push(raw,at)
  if(!x)return trace('pulse-ab','reject',{source:'@trade',reason:'invalid_or_duplicate'},at)
  rx=at
  if(x.gap){fault('tickGap');trace('pulse-ab','gap',{source:'@trade',id:x.id},at)}
  if(x.t>at||at-x.t>500)return trace('pulse-ab','reject',{source:'@trade',reason:x.t>at?'future':'stale',id:x.id},at)
  const c=channels.get(startAt(at))
  if(c?.protected)c.protect(at)
  if(x.closes[0])drive(true,x.closes,x.t,Date.now())
  else trace('pulse-ab','reject',{source:'@trade',reason:'warmup',id:x.id},at)
 }
}
function drive(isFast,closes,t,at){
 const start=startAt(t),c=channels.get(start)
 const audit={start,t,at,isFast,version:tape.version}
 const reject=(reason,model,leg)=>trace('pulse-ab','reject',{...audit,reason,model,leg},at)
 if(start!==entered||start<config.start||startAt(at)!==start||!c?.m)return reject('market')
 const sec=t/1000-start,ss=signals(sec,closes)
 if(!ss.rep.length&&!ss.v3.length)return reject('no_signal')
 if(recordingEnabled)trace('pulse-ab','candidates',{...audit,ss,closes:closes.map(x=>[x.c,x.id])},at)
 if(!c.usable(at)){inc(counts,'no_fresh_book');return reject(c.gate.blocked(at)||'no_fresh_book')}
 const b=c.book,m=c.m
 const cache=[]
 const levels=(model,side,orders)=>preview({model,side,market:start},orders,cache[side]??=b.levels(side,at))
 const gap=closes[6].c-tape.mean(start*1000,60)
 const ctx={sec,m,frame:()=>c.frame(at),gap,gate:regime}
 for(const a of core){
  if(isFast!==a.fast)continue
  for(const z of a.v3?ss.v3:ss.rep){
   const {leg,side,move,cap}=z
   trace('pulse-ab','signal',{...audit,model:a.id,leg,side,move,cap,seq:b.cursors[side].seq,epoch:b.cursors[side].epoch,step:m.tickSize},at)
   if((leg==='big'||leg==='early')&&b.books[side].ask>.46){reject('price_cap',a.id,leg);continue}
   const orders=ledger.active(a.id,start),prior=orders.filter(o=>o.leg===leg).map(o=>o.sec)
   if(prior.length&&(leg==='big'||leg==='early')){reject('repeat',a.id,leg);continue}
   const i=largeOrSmall(a,leg,side,prior,move,cap,ctx,levels(a.id,side,orders),why=>reject(why,a.id,leg))
   if(i)c.submit(a,i,sec,at)
  }
 }
 if(ss.v3[0]?.leg!=='late')return
 for(const a of moment){
  if(isFast!==a.fast)continue
  const prev=ledger.active(a.id,start)
  trace('pulse-ab','signal',{...audit,model:a.id,leg:'moment',move:ss.move,step:m.tickSize,seq:b.cursors[0].seq,epoch:b.cursors[0].epoch},at)
  if(prev.some(o=>o.waiting)||prev.length&&sec-prev.at(-1).sec<2){reject('pending_or_cooldown',a.id,'moment');continue}
  const side=ss.move>0?0:1
  const i=momentum(a,prev.filter(o=>o.qty).map(o=>o.sec),{sec,move:ss.move},side,levels(a.id,side,prev),ctx.frame,m,why=>reject(why,a.id,'moment'))
  if(i)c.submit(a,i,sec,at)
 }
}
const url='wss://ws-subscriptions-clob.polymarket.com/ws/market'
class Channel{
 constructor(start){
  this.start=start;this.end=(start+300)*1000
  this.gate=new MarketGate();this.rel=new Releases(this.gate,{wait:5000,clock:true,batch:rows=>ledger.releaseBatch(rows)})
  this.gate.onRefine=at=>{
   this.m.gridRx=at
   trace('pulse-ab','tick',{start:this.start,step:this.m.tickSize,source:'audit'},at)
  }
  this.next=0
 }
 async lookup(){
  this.loading=true
  try{
   const m=await market(this.start)
   if(this.closed)return
   this.m=m;this.gate.open(m)
   trace('pulse-ab','market',{start:this.start,condition:m.condition,tokens:m.tokens,rate:m.rate,min:m.min,step:m.tickSize,official:m.official})
  }catch{this.next=Date.now()+2000;fault('metadata')}
  finally{this.loading=false}
 }
 frame(at){
  if(this.cachedAt!==at||this.cachedVersion!==tape.version||this.cachedAnchor!==this.m?.official){
   const v=tape.frame(this.start,at)
   this.cachedAt=at;this.cachedVersion=tape.version;this.cachedAnchor=this.m?.official
   this.cached=this.m?.official&&v.exact&&Math.abs(v.K-this.m.official)>.005?{hold:'anchor_mismatch'}:v
  }
  return this.cached
 }
 clear(reason,at){
  trace('pulse-ab','reset',{start:this.start,reason},at)
  this.rel.cancel(at,reason)
  for(const o of ledger.open)if(o.market===this.start&&o.live)ledger.end(o,reason,{at})
  this.protected=null
 }
 disconnect(why){
  const s=this.sock
  this.sock=null;this.book=null;this.next=Date.now()+1100
  s?.close();this.clear(why,Date.now())
  if(why!=='rotation'&&why!=='shutdown')fault(why)
 }
 usable(at){
  const g=this.gate
  return !!(this.m&&!this.closed&&at<this.end&&at>=this.start*1000&&g.confirmed&&!g.blocked(at)&&
   g.audit&&at-g.audit.at<=70000&&this.book?.ready(at)&&this.book.cursors.every(Boolean)&&!this.winner)
 }
 protect(at){
  const o=this.protected
  if(!o)return
  if(!o.live&&!o.waiting){this.protected=null;return}
  risk(ledger,o,at,lastPrice(at),this.frame(at))
 }
 submit(a,intent,sec,at){
  const audit={model:a.id,start:this.start,at,version:tape.version,step:this.m.tickSize,leg:intent.leg,side:intent.side}
  const reject=reason=>{hold(a,reason);trace('pulse-ab','reject',{...audit,reason},at)}
  if(intent.hold)return reject(intent.hold)
  const invalid=gridReason(intent.order.maxPrice,this.m.tickSize,this.book.levels(intent.side,at))
  if(invalid||this.m.tickAt>at||this.m.gridRx>at)return reject(invalid||'future_tick')
  intent.placedStep=this.m.tickSize
  intent.placedEpoch=this.book.cursors[intent.side]?.epoch
  intent.placedSeq=this.book.cursors[intent.side]?.seq
  if(at+a.delay>=this.end)return reject('end')
  if(a.reaction&&['early','big'].includes(intent.leg)&&!reaction(regime,this.start))return reject('reaction')
  if(a.oracle||a.safe||a.kind==='a1'){
   const f=this.frame(at)
   intent.snapshot={p:f.p,exact:f.exact,K:f.K,spot:f.spot,u:f.u,avg:f.avg,basis:f.basis,left:f.left}
  }
  const o=ledger.post(a,this.m,at,sec,intent)
  if(!o)return reject('cash')
  if(a.safe)this.protected=o
  trace('pulse-ab','submit',{...audit,id:o.id,intent,target:at+a.delay},at)
  this.rel.add(this.book,o.side,at,a.delay,false,(v,recorded)=>{
   if(ledger.halted)return
   if(!recorded)mature(ledger,o,v,this.m,executeDepth)
   if(v.reason)hold(a,v.reason)
   if(recordingEnabled){
    const {levels,...proof}=v
    trace('pulse-ab','result',{...audit,id:o.id,proof,reason:o.ended,qty:o.qty,cost:o.cost,live:o.live},v.observedAt)
   }
   if(!v.reason){lag.push(v.observedAt-at);if(lag.length>500)lag.shift()}
  },undefined,o.id,o.order.maxPrice)
 }
 begin(at){
  const s=this.sock=new WebSocket(url),m=this.m,b=this.book=new Books(m,500)
  this.opened=at;this.ping=at+8500
  s.onopen=()=>{if(s===this.sock)s.send(JSON.stringify({type:'market',assets_ids:m.tokens,custom_feature_enabled:true,initial_dump:true}))}
  s.onclose=s.onerror=()=>{if(s===this.sock)this.disconnect('ws')}
  s.onmessage=e=>{
   if(ledger.halted||s!==this.sock||e.data==='PONG')return
   const t=Date.now()
   // Detect a period without a usable maker queue BEFORE a fresh frame
   // overwrites the last receipt time. Pending takers still use Releases.
   if(b.last&&t-b.last>1400)for(const o of ledger.open)
    if(o.market===this.start&&o.live&&o.placedStep!=null)ledger.end(o,'quarantine',{at:t})
   if(recordingEnabled)trace('pulse-ab','book_frame',{start:this.start,connection:at,raw:String(e.data)},t)
   let items
   try{items=JSON.parse(e.data)}catch{return this.disconnect('parse')}
   for(const v of Array.isArray(items)?items:[items]){
    if(v.market!==m.condition)continue
    if(v.event_type==='market_resolved'){
     const side=wsWinner(m,v,t)
     if(side==null){fault('unverified');continue}
     this.winner={ms:t,side};this.clear('resolved',t)
     settle(t);return
    }
    const before=b.snapshots
    if(v.event_type==='book'||v.event_type==='price_change'){
     try{this.rel.read(b,v,t)}catch(err){if(!b.failed)throw err;return this.disconnect(['snapshot_jump','snapshot_conflict','epoch_reset','time_regression'].includes(err.message)?err.message:failure(err))}
     if(b.blocked)this.clear('book',t)
    }
    if(v.event_type==='tick_size_change'||b.snapshots>before){
     try{
      if(applyTick(m,v,t,this.gate)){
       inc(counts,'ticks')
       trace('pulse-ab','tick',{start:this.start,source:'ws',step:m.tickSize,exchange:m.tickAt},t)
       for(const o of ledger.open)if(o.live&&o.market===this.start&&!onGrid(o.order.maxPrice,m.tickSize))ledger.end(o,'off_tick',{at:t})
      }
     }catch(err){if(err.message!=='tick')throw err;return this.disconnect('step')}
    }
    if(v.event_type!=='last_trade_price'||t>=this.end)continue
    const usable=this.usable(t)
    for(const o of ledger.open)if(o.placedStep!=null&&o.market===this.start)queueGap(ledger,o,v,t,usable)
    if(!usable)continue
    this.protect(t)
    const batch=[]
    for(const o of ledger.open)if(o.live&&o.market===this.start){
     if(!onGrid(o.order.maxPrice,m.tickSize)||!onGrid(+v.price,m.tickSize)||m.tickAt>+v.timestamp){ledger.end(o,'off_tick',{at:t});continue}
     if(o.epoch!==b.cursors[o.side].epoch){batch.push({id:o.id,print:{epoch:o.epoch,reset:true,ms:t}});continue}
     const level=b.books[o.side]
     sellPrint(ledger,o,v,t,(level.ask+level.bid)/2,batch)
    }
    if(batch.length){
    ledger.releaseBatch(batch)
    trace('pulse-ab','maker_result',{start:this.start,batch},t)
   }
   }
  }
 }
 run(t){
  if(this.closed||this.winner||this.restOnly)return
  if(!this.m){if(t>=this.next&&!this.loading&&t<this.end)void this.lookup();return}
  if(t>=this.end&&!this.after){this.after=true;this.clear('expired',t)}
  if(t<this.end)void this.gate.poll(this.m,t)
  if(!this.sock){if(t>=this.next)this.begin(t);return}
  const b=this.book
  if(t<this.end&&(t-(b.last||this.opened)>12000||b.blocked&&t-b.blocked>1500))return this.disconnect('stale')
  if(this.sock.readyState===1&&t>=this.ping){this.sock.send('PING');this.ping=t+8500}
  if(t>=this.end||t<this.start*1000||this.start<config.start)return
  // A stale timer or blocked gate cannot settle a live queue.
  const usable=this.usable(t)
  if(usable)for(const o of ledger.open)if(o.market===this.start)expire(ledger,o,t-500)
  this.protect(t)
  if(!usable){
   trace('pulse-ab','reject',{start:this.start,source:'timer',reason:this.gate.blocked(t)||'book_not_ready'},t)
   if(b.blocked||this.gate.blocked(t))this.clear('quarantine',t)
   else if(b.last&&t-b.last>1400){
    // A silent socket cannot support a live queue. Pending takers may
    // still receive a contiguous venue-time proof within the deadline.
    for(const o of ledger.open)if(o.market===this.start&&o.live)ledger.end(o,'quarantine',{at:t})
   }
   return
  }
  const sec=t/1000-this.start
  const f=this.frame(t)
  if(sec>=15&&sec<76)for(const a of makers){
   const prior=ledger.active(a.id,this.start)
   if(prior.some(o=>o.waiting||o.live||o.until)||prior.length&&sec-prior.at(-1).sec<2){
    trace('pulse-ab','reject',{start:this.start,model:a.id,reason:'pending_or_cooldown'},t);continue
   }
   const p=makerPlan(a,b.books,f,lastPrice(t))
   trace('pulse-ab',p?'signal':'reject',{model:a.id,start:this.start,intent:p,reason:p?undefined:'maker_price',version:tape.version},t)
   if(p)this.submit(a,p,sec,t)
  }
  if(!spot.live(t)||f.hold||t<(this.a1At||0)){
   trace('pulse-ab','reject',{start:this.start,source:'fav',reason:!spot.live(t)?'spot':f.hold||'timer',version:tape.version},t)
   return
  }
  this.a1At=t+195
  for(const a of fav){
   const list=ledger.active(a.id,this.start)
   const used={last:list.at(-1)?.at||0,spent:list.reduce((n,o)=>n+o.gross,0),count:list.filter(o=>o.qty>0).length,waiting:list.some(o=>o.waiting)}
   const z=decision(a.base,f,b.books,this.m,t,used,a.w)
   trace('pulse-ab','signal',{model:a.id,start:this.start,leg:'fav',version:tape.version,intent:z,frame:f,used,step:this.m.tickSize,seq:b.cursors[0].seq,epoch:b.cursors[0].epoch},t)
   if(z.hold){this.submit(a,z,sec,t);continue}
   const levels=preview({model:a.id,market:this.start,side:z.side},list,b.levels(z.side,t))
   if(levels[0]?.[0]!==z.ask){this.submit(a,{hold:'depth_consumed',leg:'fav',side:z.side},sec,t);continue}
   if(!probe(levels,z.order,this.m.rate,this.m.min).fill){this.submit(a,{hold:'depth',leg:'fav',side:z.side},sec,t);continue}
   this.submit(a,{...z,leg:'fav'},sec,t)
  }
 }
}

function settle(t){
 settleDue(t,{channels,ledger,tape,fault,count:k=>inc(counts,k)})
}
function quote(k,side,target,now){
 const b=channels.get(k)?.book,l=b?.books?.[side]
 if(!l||now>=(k+300)*1000||!b.ready(now)||l.rx<target||l.t<target||l.t>now||l.rx>now)return null
 return (l.bid+l.ask)/2
}
function output(path,value){
 const out=dir+'/'+path
 fs.writeFileSync(out+'.tmp',JSON.stringify(value)+'\n',{mode:0o600})
 fs.renameSync(out+'.tmp',out)
}
function report(t){
 const c=channels.get(startAt(t)),ready=!!c?.usable(t),age=c?.book?.age(t)??null
 const readyPercent=samples.length?100*samples.filter(Boolean).length/samples.length:null
 const accounts={}
 for(const a of all){
  const recent=ledger.active(a.id,entered)
  accounts['ab|'+name(a)]={...ledger.state(a,t),group:a.group,label:a.label,delay:a.delay,age,ready,readyPercent,time:t,readySpan:samples.length,spotTime:a.fast?rx:tape.newest,blocked:holds[a.id]||{},recent:recent.length}
 }
 const stale=[...new Set(ledger.open.filter(x=>t>(x.market+360)*1000&&x.qty).map(x=>x.market))]
 const ages=[...lag].sort((a,b)=>a-b)
 const health={recording:recordingStatus(),entryIds:entries.map(p=>p.id),now:t,boot,start:config.start,paper:true,accounts,ready,age,connected:!!fast&&rx>t-10000&&spot.live(t)&&!stopped,
  oracle:tape.lastReport,spot:tape.newest,tick:rx,step:c?.m?.tickSize,gate:c?.gate.report(t),market:entered,
  exact:c?.frame(t)?.exact===true,regime,allow:reaction(regime,entered),counts,faults,stale,latency:net(),proofMedian:ages[Math.floor(ages.length/2)]??null,
  profile:all,polygon:config.polygon}
 output('status.json',health);output('quotes.json',quotes)
}
let nextReport=0,nextRead=0,nextTrim=0,nextSample=0,nextQuote=0
function run(){
 if(ledger.halted)throw Error("paper ledger halted after failed batch")
 const t=Date.now(),start=startAt(t)
 if(entered!==start){
  entered=start
  regime=fiveOnly?null:ledger.regime(start)
  if(!channels.has(start))channels.set(start,new Channel(start))
 }
 if(t>(start+275)*1000&&!channels.has(start+300))channels.set(start+300,new Channel(start+300))
 if(t>=nextRead){nextRead=t+120;try{oracle.poll(t)}catch{fault('twap')}}
 if(t>=nextTrim){nextTrim=t+30000;tape.trim(t)}
 spot.tick(t)
 if(!fast&&t>=next)connect()
 if(fast&&t-rx>12000)fast.onclose()
 for(const c of channels.values())c.run(Date.now())
 ledger.measure(t,quote);settle(t)
 const c=channels.get(start)
 if(t>=nextQuote){
  nextQuote=t+49
  const p=quote(start,0,0,t)
  if(p!=null){
   const [u,d]=c.book.books
   quotes.push([t,start,p,Math.min(u.t,d.t),Math.min(u.rx,d.rx)])
  }
  while(quotes.length&&quotes[0][0]<t-150000)quotes.shift()
 }
 if(t>=nextSample){
  nextSample=t+1000
  if(start>=config.start){samples.push(!!c?.usable(t));if(samples.length>300)samples.shift()}
 }
 if(t>=nextReport){nextReport=t+3000;report(t)}
}
async function close(){
 if(stopped)return
 stopped=true;clearInterval(timer);spot.close();fast?.close()
 for(const c of channels.values())c.disconnect('shutdown')
 await closeRecorder()
 report(Date.now());ledger.db.close();process.exit(0)
}
for(const o of ledger.open){
 if(o.market>=startAt(boot)||channels.has(o.market))continue
 const c=new Channel(o.market)
 c.m={condition:o.condition,start:c.start,end:c.start+300,slug:'btc-updown-5m-'+c.start,tokens:o.tokens}
 channels.set(o.market,c)
}
console.info('paper revision 2026-12-21 REST recovery, rg vg tickFair',boot)
const timer=setInterval(run,50)
process.on('SIGINT',close);process.on('SIGTERM',close)
run()

