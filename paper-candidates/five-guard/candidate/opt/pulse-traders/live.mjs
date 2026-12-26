const fiveOnly=process.env.PULSE_KEEP_FIVE==='1'
import {applyTick} from '../zerbit-competition/tick-rules.mjs'
import {trace,recordingStatus,closeRecorder} from '../zerbit-competition/recorder.mjs'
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
import {trade,printFill,tick,readBook,activate} from './engine.mjs'
import {guarded,TradeSpot,watchOrders} from './protection.mjs'
const dir=process.env.STATE_DIRECTORY
if(!dir||process.env.PAPER_ONLY!=='1')throw Error('paper simulation only')
const config=JSON.parse(fs.readFileSync('start.json'))
const file=dir+'/paper.sqlite'
if(!fs.existsSync(file)&&fs.existsSync(dir+'/status.json'))throw Error('missing ledger')
const store=new Store(file,config,Date.now())
const tape=new Tape(),oracle=new Oracle('twap60.jsonl',tape)
const faults={},fault=k=>{faults[k]=(faults[k]||0)+1;trace('pulse-traders','fault',{reason:k},Date.now())}
const spot=candles(tape,fault),channels=new Map(),resolutions=new Map()
const quality=new Quality(store,channels,Date.now())
const entries=fiveOnly?['shark']:ids
if(fiveOnly&&!ids.includes('shark'))throw Error('Sharky missing')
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
  this.req=req;this.models=entries.filter(id=>specs[id][1].includes(req.period))
  this.gate=new MarketGate();this.book=null;this.sock=null
  this.gate.onRefine=at=>{this.log('tick',at,{source:'audit'});this.clear('tick',at)}
  this.next=0;this.closed=false;this.seen=new Set();this.prints=0
 }
 log(kind,now,data){
  store.trace(kind,{slug:this.req.slug,start:this.req.start,condition:this.meta?.condition,step:this.meta?.tickSize,...data},now)
 }
 skip(reason,now,model){
  this.log('reject',now,{reason,model,models:model?undefined:this.models,channel:true})
 }
 makerGap(reason,now){
  // A missed print can change queue priority for any passive model.
  for(const id of this.models){
   const p=store.a[id].markets[this.req.slug]
   if(!p?.orders.some(o=>o.passive))continue
   this.log('gap',now,{reason,model:id})
   store.interrupt(id,p,reason,now,o=>o.passive)
  }
 }
 clear(reason,now){
  this.log('clear',now,{reason})
  if(!['tick','rotation','end'].includes(reason))this.log('gap',now,{reason})
  for(const id of this.models)
   store.interrupt(id,store.a[id].markets[this.req.slug],reason,now)
 }
 reset(why){
  const s=this.sock
  this.sock=null;this.book=null;this.next=Date.now()+1500
  if(s)try{s.close()}catch{}
  this.clear(why,Date.now());this.ready=false
  if(why!=='rotation')fault(why)
 }
 stop(why='rotation'){
  this.closed=true;this.reset(why)
  store.release(this.req.slug,why,Date.now())
 }
 async lookup(){
  this.loading=true
  const started=Date.now()
  try{
   const m=await fetchMarket(this.req)
   if(this.closed)return
   this.log('market',Date.now(),{started,market:m})
   if(!this.meta){this.meta=m;this.gate.open(m)}
   else if(m.condition!==this.meta.condition||m.rate!==this.meta.rate||m.tokens.join()!==this.meta.tokens.join()){
    this.reset('identity');this.invalid=true
   }else if(m.official)this.meta.official=m.official
  }catch(e){
   this.skip(e.message==='inactive'?'inactive':'lookup',Date.now())
   if(!this.meta)this.next=Date.now()+6000
   if(this.req.end*1000>Date.now())fault(e.message==='inactive'?'inactive':'lookup')
  }finally{this.loading=false;this.checkAnchor=Date.now()+20000}
 }
 blocked(now,proof=false){
  const m=this.meta
  if(this.closed||this.invalid||!m)return 'no_market'
  const gate=this.gate.blocked(now)
  if(gate)return gate
  if(!this.gate.audit||!this.gate.confirmed||now-this.gate.audit.at>70000)return 'unverified_gate'
  if(now<m.end*1000&&!spot.live(now))return 'spot_gap'
  if(!this.book?.cursors[0]||!this.book.cursors[1])return 'unsequenced_book'
  if(now>=m.end*1000){
   if(proof||m.period!==300||now>=(m.end+20)*1000)return 'end'
   if(!(this.gate.acceptedStarted>m.end*1000&&now-this.gate.checked<=2500))return 'close_acceptance'
   if(closingSide(tape,m,now)===null)return 'close_twap'
   return this.book.synced(now)?null:'unverified_book'
  }
  // The new event proves sequence continuity only. Do not select fills on
  // its post-target liquidity, spread or price.
  return proof||this.book.ready(now)?null:'unverified_book'
 }
 usable(now){return this.blocked(now)===null}
 release(now){
  const m=this.meta,reason=this.blocked(now,true)
  for(const id of this.models){
   const a=store.a[id],p=a.markets[m.slug]
   if(!p?.orders.some(o=>!o.live&&o.due<=now))continue
   const acceptance=id==='shark'&&m.period===300&&
     (!this.gate.acceptedAt||now-this.gate.acceptedAt>2500||this.gate.acceptedAt>now)
   if(reason||acceptance){
    store.interrupt(id,p,reason||'acceptance',now,o=>!o.live&&o.due<=now)
    continue
   }
   if(activate(a,id,p,m,this.book,now,store.rec(id)))store.dirty.add(id)
  }
 }
 connect(){
  const m=this.meta,book=this.book=new Books(m,m.period>900?2200:500)
  const s=this.sock=new WebSocket(url)
  this.opened=Date.now();this.ping=this.opened+8500
  this.log('connect',this.opened)
  s.onopen=()=>{if(s===this.sock)s.send(JSON.stringify({type:'market',initial_dump:true,custom_feature_enabled:true,assets_ids:m.tokens}))}
  s.onerror=s.onclose=()=>{if(this.sock===s)this.reset('socket')}
  s.onmessage=e=>{
   if(s!==this.sock||e.data==='PONG')return
   const now=Date.now()
   let items
   try{items=JSON.parse(e.data)}catch{return this.reset('parse')}
   for(const v of Array.isArray(items)?items:[items]){
    if(!v||typeof v!=='object')return this.reset('parse')
    if(v.market!==m.condition){this.skip('wrong_market',now);continue}
    if(['book','price_change','tick_size_change','last_trade_price','market_resolved'].includes(v.event_type))
     this.log(v.event_type,now,{message:v})
    if(v.event_type==='market_resolved'){
     const w=wsWinner(m,v,now)
     this.log('outcome',now,{source:'ws',winner:w})
     this.invalid=true;this.reset(w===null?'resolution_unverified':'rotation')
     if(w!==null){quality.confirm(m,w,'ws',now);quality.release(now);resolutions.delete(m.slug)}
     store.flush()
     return
    }
    if(v.event_type==='book'||v.event_type==='price_change'||v.event_type==='tick_size_change'){
     const before=book.snapshots
     let release=false
     if(v.event_type!=='tick_size_change'){
      if(m.period===86400&&book.age(now)>book.limit)this.makerGap('stale_queue',now)
      try{release=readBook(book,v,now)}catch(err){
       const reason=['snapshot_jump','snapshot_conflict','time_regression'].includes(err.message)?err.message:failure(err)
       return this.reset(reason)
      }
     }
     if(v.event_type==='tick_size_change'||book.snapshots>before){
      let changed
      try{changed=applyTick(m,v,now,this.gate)}catch{return this.reset('invalid_tick')}
      this.log('tick',now,{source:'ws',changed,version:m.tickVersion,at:m.tickAt})
      if(changed)this.clear('tick',now)
     }
     if(book.blocked)this.clear('blocked',now)
     else if(release)this.release(now)
     continue
    }
    if(v.event_type!=='last_trade_price')continue
    const event=trade(m,v,now)
    if(!event){this.skip('invalid_print',now);this.makerGap('invalid_print',now);continue}
    if(this.seen.has(event.uid)){this.skip('duplicate_print',now);continue}
    this.seen.add(event.uid)
    if(this.seen.size>6000)this.seen.delete(this.seen.values().next().value)
    this.prints++
    const reason=this.blocked(now)
    if(reason||now<config.start*1000){
     this.skip(reason||'not_started',now)
     this.makerGap('unverified_print',now)
     continue
    }
    for(const id of this.models){
     if(id!=='shark'&&now>=m.end*1000)continue
     const a=store.a[id]
     if(a.markets[m.slug]?.orders.length&&printFill(a,id,m,event,now,store.rec(id),book))store.dirty.add(id)
    }
   }
   if(store.dirty.size)store.flush()
  }
 }
 run(now){
  const m=this.meta
  if(this.invalid)return this.skip('invalid_market',now)
  if(!m){if(!this.loading&&now>=this.next)void this.lookup();return this.skip('lookup',now)}
  if(now<m.end*1000&&!m.official&&!this.loading&&now>m.start*1000+3000&&now>=this.checkAnchor)void this.lookup()
  if(now>=m.end*1000&&!this.after){this.after=true;this.gate.next=0;this.clear('end',now)}
  if(m.period===300&&now>=(m.end-17)*1000&&now<(m.end+20)*1000&&!this.gate.busy&&now-this.gate.checked>1200)
    this.gate.next=0
  void this.gate.poll(m,now)
  if(!this.sock){
   if(now>=this.next&&!this.closed)this.connect()
   return this.skip('connecting',now)
  }
  const b=this.book
  if(now<m.end*1000&&now-(b.last||this.opened)>15000||b.blocked&&now-b.blocked>1500)return this.reset('idle')
  if(this.sock.readyState===1&&now>=this.ping){this.sock.send('PING');this.ping=now+8500}
  const reason=this.blocked(now)
  this.ready=!reason
  for(const id of this.models){
   const a=store.a[id],p=a.markets[m.slug]
   if(p?.orders.length){
    store.interrupt(id,p,'watermark_timeout',now,o=>!o.live&&(o.deadline<=now||now>o.proofBy))
   }
  }
  if(!this.ready||now<config.start*1000){
   this.skip(reason||'not_started',now)
   if(m.period===86400&&(!b.cursors[0]||!b.cursors[1]||b.age(now)>b.limit))
    this.makerGap('stale_queue',now)
   if((now<m.end*1000&&!spot.live(now))||b.blocked||this.gate.blocked(now)||b.last&&now-b.last>b.limit+1250)
    this.clear('feed',now)
   return
  }
  const anchor=tape.reports.get(m.start*1000)
  const x=now>=m.end*1000?
   {sec:now/1000-m.start,up:null,K:anchor?.at<=now?anchor.p:null,final:closingSide(tape,m,now)}:frame(m,tape,now)
  if(!x){this.skip('spot',now);this.clear('spot',now);return}
  x.refSpot=riskSpot.price(now)
  if(m.period===300&&x.sec>=285){
   x.accepting=!!this.gate.acceptedAt&&this.gate.acceptedAt<=now&&now-this.gate.acceptedAt<=2500&&
    (x.sec<300||this.gate.acceptedStarted>m.end*1000)&&(!m.official||Math.abs(x.K-m.official)<=.01)
   if(x.sec>=300&&x.accepting)x.proof={started:this.gate.acceptedStarted,received:this.gate.acceptedAt}
  }
  this.lastFrame={at:now,up:x.up,anchor:Boolean(x.K),close:x.final}
  this.log('frame',now,{frame:x,version:tape.version,spotTime:tape.newest,oracleTime:tape.lastReport,gateChecked:this.gate.checked})
  for(const id of this.models){
   if(x.sec<0&& !['pre','bone','wex'].includes(id)){this.skip('pre_open',now,id);continue}
   if(x.sec>=m.end-m.start&&id!=='shark'){this.skip('end',now,id);continue}
   const stop=id==='shark'&&m.period===300&&!x.accepting?'acceptance':
    id==='pre'&&x.sec>=0?'open':id==='mo'&&x.up===null?'oracle':null
   if(stop){
    const a=store.a[id]
    this.skip(stop,now,id)
    store.interrupt(id,a.markets[m.slug],stop,now);continue
   }
   const signal=id==='wex'?frame(m,tape,now,true):x
   if(tick(store.a[id],id,m,signal,b,now,store.rec(id),tape.version))store.dirty.add(id)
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
 // Keep existing exposure until the verified outcome, including long markets.
 if(fiveOnly)for(const [slug,req] of next){
  if(!specs.shark[1].includes(req.period)&&!ids.some(id=>store.a[id].markets[slug]?.executions))next.delete(slug)
 }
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
 const started=Date.now()
 let w=null
 try{w=await recover(m)}catch{fault('payout')}
 if(stopped)return
 trace('pulse-traders','outcome',{slug:m.slug,condition:m.condition,source:'clob',winner:w,started},Date.now())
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
 const status={...config,entryIds:entries,accounts,now,stream,releases:quality.s.releases,spot:tape.newest,oracle:tape.lastReport,
  riskTick:riskSpot.last?.t??null,connected:spot.live(now)&&!stopped,faults,recording:recordingStatus()}
 fs.writeFileSync(dir+'/status.tmp',JSON.stringify(status)+'\n',{mode:0o600})
 fs.renameSync(dir+'/status.tmp',dir+'/status.json')
}
function loop(){
 let now=Date.now()
 spot.tick(now)
 if(!fiveOnly)riskSpot.tick(now)
 if(now>=pollAt){pollAt=now+250;try{oracle.poll(now)}catch{fault('oracle')}}
 // File I/O and prior channels may have consumed part of the window. Start
 // latency from the actual decision, after its inputs became visible.
 now=Date.now()
 if(now>=trimAt){trimAt=now+30000;tape.trim(now)}
 if(now>=rotateAt){rotateAt=now+900;rotate(now)}
 for(const c of channels.values())c.run(Date.now())
 now=Date.now()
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
async function shutdown(){
 if(stopped)return
 stopped=true;clearInterval(timer);spot.close();riskSpot.close()
 for(const c of channels.values())c.stop('shutdown')
 store.flush()
 await closeRecorder()
 snapshot(Date.now());store.db.close();process.exit(0)
}
console.info('paper revision 2026-12-21 TWAP, edge, maker protection, Sharky',Date.now())
process.on('SIGINT',shutdown);process.on('SIGTERM',shutdown)
loop();timer=setInterval(loop,70)
