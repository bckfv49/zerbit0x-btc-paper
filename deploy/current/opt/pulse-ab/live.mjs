// A/B runner. No wallet, signer, API keys, order endpoint or access to the original ledgers.
import fs from 'node:fs'
import {all,name,signals,largeOrSmall,momentum,makerPlan,reaction} from './rules.mjs'
import {Ledger} from './ledger.mjs'
import {mature,risk,expire,sellPrint} from './execution.mjs'
import {Tape,decision} from './tape.mjs'
import {Books,failure} from './base/nex-book.mjs'
import {Releases} from './base/release.mjs'
import {TradeWindow} from './base/trade-window.mjs'
import {MarketGate} from './base/gate.mjs'
import {probe} from './base/paired-core.mjs'
import {wsWinner} from './base/result.mjs'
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
const core=all.filter(a=>a.kind==='core'),moment=all.filter(a=>a.kind==='moment'),makers=all.filter(a=>a.kind==='maker'),fav=all.filter(a=>a.kind==='a1')
const spot=candles(tape,fault,(t,at)=>{
 const closes=[]
 for(let k=6;k>=0;k--){
  const c=tape.candles.get(t-k*1000)
  if(!c)return
  closes.push({c})
 }
 drive(false,closes,t,at)
})
let fast,rx=0,next=0,stopped=false,regime=null,entered=0
const startAt=ms=>Math.floor(ms/300000)*300
const lastPrice=now=>ticks.last&&now-ticks.last.t<=1800?ticks.last.c:null
function connect(){
 const s=fast=new WebSocket('wss://stream.binance.com:443/ws/btcusdt@trade')
 ticks.reset();rx=Date.now()
 const reset=()=>{
  if(fast!==s)return
  fast=null;next=Date.now()+1400;ticks.reset();fault('tickReconnect');s.close()
  const c=channels.get(startAt(Date.now()));if(c)c.protect(Date.now())
 }
 s.onclose=s.onerror=reset
 s.onmessage=e=>{
  if(fast!==s)return
  const at=Date.now()
  let raw
  try{raw=JSON.parse(e.data)}catch{return reset()}
  const x=ticks.push(raw,at)
  if(!x)return
  rx=at
  if(x.gap)fault('tickGap')
  if(x.t>at||at-x.t>500)return
  const c=channels.get(startAt(at))
  if(c?.protected)c.protect(at)
  if(x.closes[0])drive(true,x.closes,x.t,at)
 }
}
function drive(isFast,closes,t,at){
 const start=startAt(t),c=channels.get(start)
 if(start!==entered||start<config.start||startAt(at)!==start||!c?.m)return
 const sec=t/1000-start,ss=signals(sec,closes)
 if(!ss.rep.length&&!ss.v3.length)return
 if(!c.usable(at))return
 const b=c.book,m=c.m
 const cache=[]
 const levels=side=>cache[side]??=b.levels(side,at)
 const gap=closes[6].c-tape.mean(start*1000,60)
 const ctx={sec,m,frame:()=>c.frame(at),gap,gate:regime}
 for(const a of core){
  if(isFast!==a.fast)continue
  for(const z of a.v3?ss.v3:ss.rep){
   const {leg,side,move,cap}=z
   if((leg==='big'||leg==='early')&&b.books[side].ask>.46)continue
   const prior=ledger.active(a.id,start).filter(o=>o.leg===leg).map(o=>o.sec)
   if(prior.length&&(leg==='big'||leg==='early'))continue
   const i=largeOrSmall(a,leg,side,prior,move,cap,ctx,levels(side))
   if(i)c.submit(a,i,sec,at)
  }
 }
 if(ss.v3[0]?.leg!=='late')return
 for(const a of moment){
  if(isFast!==a.fast)continue
  const prev=ledger.active(a.id,start)
  if(prev.some(o=>o.waiting)||prev.length&&sec-prev.at(-1).sec<2)continue
  const side=ss.move>0?0:1
  const i=momentum(a,prev.filter(o=>o.qty).map(o=>o.sec),{sec,move:ss.move},side,levels(side),ctx.frame,m)
  if(i)c.submit(a,i,sec,at)
 }
}
const url='wss://ws-subscriptions-clob.polymarket.com/ws/market'
class Channel{
 constructor(start){
  this.start=start;this.end=(start+300)*1000
  this.gate=new MarketGate();this.rel=new Releases(this.gate)
  this.next=0;this.seen=new Set()
 }
 async lookup(){
  this.loading=true
  try{
   const m=await market(this.start)
   if(this.closed)return
   this.m=m;this.gate.open(m)
  }catch{this.next=Date.now()+2000;fault('metadata')}
  finally{this.loading=false}
 }
 frame(at){
  if(this.cachedAt!==at){
   const v=tape.frame(this.start,at)
   this.cachedAt=at
   this.cached=this.m?.official&&v.exact&&Math.abs(v.K-this.m.official)>.005?{hold:'anchor_mismatch'}:v
  }
  return this.cached
 }
 clear(reason,at){
  this.rel.cancel(at,reason)
  for(const o of ledger.open)if(o.market===this.start&&o.live)ledger.end(o,reason)
  this.protected=null
 }
 disconnect(why){
  const s=this.sock
  this.sock=null;this.book=null;this.next=Date.now()+1100
  s?.close();this.clear(why,Date.now())
  if(why!=='rotation')fault(why)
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
  if(intent.hold){hold(a,intent.hold);return}
  if(!Number.isFinite(intent.order.maxPrice)||Math.abs(intent.order.maxPrice/this.m.tickSize-Math.round(intent.order.maxPrice/this.m.tickSize))>1e-6)return hold(a,'off_tick')
  if(at+a.delay>=this.end)return hold(a,'end')
  if(a.reaction&&['early','big'].includes(intent.leg)&&!reaction(regime,this.start))return hold(a,'reaction')
  if(a.oracle||a.safe||a.kind==='a1'){
   const f=this.frame(at)
   intent.snapshot={p:f.p,exact:f.exact,K:f.K,spot:f.spot,u:f.u,avg:f.avg,basis:f.basis,left:f.left}
  }
  const o=ledger.post(a,this.m,at,sec,intent)
  if(!o)return hold(a,'cash')
  if(a.safe)this.protected=o
  this.rel.add(this.book,o.side,at,a.delay,false,v=>{
   mature(ledger,o,v,this.m)
   if(!v.reason){lag.push(v.observedAt-at);if(lag.length>500)lag.shift()}
  })
 }
 begin(at){
  const s=this.sock=new WebSocket(url),m=this.m,b=this.book=new Books(m,500)
  this.opened=at;this.ping=at+8500
  s.onopen=()=>{if(s===this.sock)s.send(JSON.stringify({type:'market',assets_ids:m.tokens,custom_feature_enabled:true,initial_dump:true}))}
  s.onclose=s.onerror=()=>{if(s===this.sock)this.disconnect('ws')}
  s.onmessage=e=>{
   if(s!==this.sock||e.data==='PONG')return
   let items
   try{items=JSON.parse(e.data)}catch{return this.disconnect('parse')}
   const t=Date.now()
   for(const v of Array.isArray(items)?items:[items]){
    if(v.market!==m.condition)continue
    if(v.event_type==='market_resolved'){
     const side=wsWinner(m,v,t)
     if(side==null){fault('unverified');continue}
     this.winner={ms:t,side};this.clear('resolved',t)
     settle(t);return
    }
    if(v.event_type==='tick_size_change'||v.event_type==='book'&&v.tick_size!=null){
     const x=Number(v.new_tick_size??v.tick_size)
     if(!m.tokens.includes(v.asset_id)||![.1,.01,.005,.0025,.001,.0001].includes(x))return this.disconnect('step')
     if(x!==m.tickSize){m.tickSize=x;this.gate.nextAudit=0;inc(counts,'ticks')}
    }
    if(v.event_type==='book'||v.event_type==='price_change'){
     try{this.rel.read(b,v,t)}catch(err){if(!b.failed)throw err;return this.disconnect(failure(err))}
     if(b.blocked)this.clear('book',t)
    }
    if(v.event_type!=='last_trade_price'||t>=this.end||!this.usable(t)||v.side!=='SELL')continue
    const id=[v.transaction_hash,v.asset_id,v.timestamp,v.price,v.size].join(':')
    if(this.seen.has(id))continue
    this.seen.add(id);if(this.seen.size>5000)this.seen.delete(this.seen.values().next().value)
    this.protect(t)
    for(const o of ledger.open)if(o.live&&o.market===this.start){
     const level=b.books[o.side]
     sellPrint(ledger,o,v,t,(level.ask+level.bid)/2)
    }
   }
  }
 }
 run(t){
  if(this.closed||this.winner)return
  if(!this.m){if(t>=this.next&&!this.loading&&t<this.end)void this.lookup();return}
  if(t>=this.end&&!this.after){this.after=true;this.clear('expired',t)}
  if(t<this.end)void this.gate.poll(this.m,t)
  if(!this.sock){if(t>=this.next)this.begin(t);return}
  const b=this.book
  if(t<this.end&&(t-(b.last||this.opened)>12000||b.blocked&&t-b.blocked>1500))return this.disconnect('stale')
  if(this.sock.readyState===1&&t>=this.ping){this.sock.send('PING');this.ping=t+8500}
  if(t>=this.end||t<this.start*1000||this.start<config.start)return
  for(const o of ledger.open)if(o.market===this.start)expire(ledger,o,t-500)
  this.protect(t)
  if(!this.usable(t)){
   if(b.blocked||this.gate.blocked(t)||b.last&&t-b.last>1400)this.clear('quarantine',t)
   return
  }
  const sec=t/1000-this.start
  const f=this.frame(t)
  if(sec>=15&&sec<76)for(const a of makers){
   const prior=ledger.active(a.id,this.start)
   if(prior.some(o=>o.waiting||o.live||o.until)||prior.length&&sec-prior.at(-1).sec<2)continue
   const p=makerPlan(a,b.books,f,lastPrice(t))
   if(p)this.submit(a,p,sec,t)
  }
  if(!spot.live(t)||f.hold||t<(this.a1At||0))return
  this.a1At=t+195
  for(const a of fav){
   const list=ledger.active(a.id,this.start)
   const used={last:list.at(-1)?.at||0,spent:list.reduce((n,o)=>n+o.gross,0),count:list.filter(o=>o.qty>0).length,waiting:list.some(o=>o.waiting)}
   const z=decision(a.base,f,b.books,this.m,t,used,a.w)
   if(z.hold){hold(a,z.hold);continue}
   const levels=b.levels(z.side,t)
   if(!probe(levels,z.order,this.m.rate,this.m.min).fill){hold(a,'depth');continue}
   this.submit(a,{...z,leg:'fav'},sec,t)
  }
 }
}

function settle(t){
 for(const [k,c] of channels){
  if(c.closed||t<c.end)continue
  if(c.winner){
   const {ms,side}=c.winner
   const x=tape.reports.get(k*1000),y=tape.reports.get(c.end)
   const exact=x&&y&&x.at<=t&&y.at<=t
   if(exact&&(y.p>=x.p?0:1)!==side){
    if(!c.conflict){fault('conflict');c.conflict=true}
    continue
   }
   ledger.settle(c.m,side,ms,exact?'ws+twap':'ws')
   c.closed=true;c.disconnect('rotation');channels.delete(k);inc(counts,exact?'both':'ws')
  }else if(!ledger.open.some(o=>o.market===k&&o.qty>0)){
   c.clear('expired',t)
   // Persist a terminal no-trade state without fabricating a winner.
   ledger.empty(k);c.closed=true;c.disconnect('rotation');channels.delete(k)
  }else if(t>c.end+180000){
   c.closed=true;c.disconnect('rotation');channels.delete(k)
   fault('unconfirmed')
  }
 }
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
  accounts['ab|'+name(a)]={...ledger.state(a),group:a.group,label:a.label,delay:a.delay,age,ready,readyPercent,time:t,readySpan:samples.length,spotTime:a.fast?rx:tape.newest,blocked:holds[a.id]||{},recent:recent.length}
 }
 const stale=[...new Set(ledger.open.filter(x=>t>(x.market+360)*1000&&x.qty).map(x=>x.market))]
 const ages=[...lag].sort((a,b)=>a-b)
 const health={now:t,boot,start:config.start,paper:true,accounts,ready,age,connected:!!fast&&rx>t-10000&&spot.live(t)&&!stopped,
  oracle:tape.lastReport,spot:tape.newest,tick:rx,step:c?.m?.tickSize,gate:c?.gate.report(t),market:entered,
  exact:c?.frame(t)?.exact===true,regime,allow:reaction(regime,entered),counts,faults,stale,latency:net(),proofMedian:ages[Math.floor(ages.length/2)]??null,
  profile:all,polygon:config.polygon}
 output('status.json',health);output('quotes.json',quotes)
}
let nextReport=0,nextRead=0,nextTrim=0,nextSample=0,nextQuote=0
function run(){
 const t=Date.now(),start=startAt(t)
 if(entered!==start){
  entered=start
  regime=ledger.regime(start)
  if(!channels.has(start))channels.set(start,new Channel(start))
 }
 if(t>(start+275)*1000&&!channels.has(start+300))channels.set(start+300,new Channel(start+300))
 if(t>=nextRead){nextRead=t+120;try{oracle.poll(t)}catch{fault('twap')}}
 if(t>=nextTrim){nextTrim=t+30000;tape.trim(t)}
 spot.tick(t)
 if(!fast&&t>=next)connect()
 if(fast&&t-rx>12000)fast.onclose()
 for(const c of channels.values())c.run(t)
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
function close(){
 stopped=true;clearInterval(timer);spot.close();fast?.close()
 for(const c of channels.values())c.disconnect('rotation')
 report(Date.now());ledger.db.close();process.exit(0)
}
for(const o of ledger.open){
 if(o.market>=startAt(boot)||channels.has(o.market))continue
 const c=new Channel(o.market)
 c.m={condition:o.condition,start:c.start,end:c.start+300,slug:'btc-updown-5m-'+c.start,tokens:o.tokens}
 channels.set(o.market,c)
}
const timer=setInterval(run,50)
process.on('SIGINT',close);process.on('SIGTERM',close)
run()

