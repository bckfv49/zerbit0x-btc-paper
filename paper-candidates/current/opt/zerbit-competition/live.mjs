import {trace,recordingEnabled,recordingStatus,closeRecorder} from './recorder.mjs'
const fiveOnly=process.env.PULSE_KEEP_FIVE==='1'
import {writer,telemetry} from './write-batch.mjs'
import {settleMarkets,fatalSettlement} from './settlement.mjs'
import {execute as executeDepth,DEPTH_SHARE} from './depth.mjs'
import {RiskWindow,protectedFill,version} from './entry-risk.mjs'
const entryWindow=new RiskWindow()
import {feed} from './decision-feed.mjs'
import {Settled,makeReplay} from './settled.mjs'
import {signalId,isV3,Reserves,walletTrade} from './common.mjs'
import {lags} from './shadow-rules.mjs'
import {publish} from './public-feed.mjs';
import {startLag} from './lag-catcher.mjs'
const relay=process.env.RUNTIME_DIRECTORY==='/run/zerbit-competition'?publish():null;
// Public data only. No signing, wallet access or order endpoints.
import fs from 'node:fs';
import {probe,stats,maxAge,payout} from './paired-core.mjs';
import {candle} from './replica-feed.mjs';
import {MarketFeeds} from './market-feeds.mjs';
import {transport,wireInfo} from './wire.mjs'
import {deliver} from './delivery.mjs'
// Only the shared VPS producer has a real relay. Keep unit tests and offline
// replays on the mockable reference client.
const mode=relay&&process.env.PULSE_WIRE!=='js'?'rust':'js'
const third=mode==='rust'&&process.env.PULSE_RESERVE!=='off'
const resilient=mode==='rust'&&process.env.PULSE_PROOF!=='off'
const binance=mode==='rust'&&process.env.PULSE_BINANCE!=='js'?'rust':'js'
import {newTradeReader,counters} from '../pulse-book/engine.mjs'
import {computeBatch} from '../pulse-book/batch.mjs'
import {MarketGate} from './market-gate.mjs'
const gate=new MarketGate()
import {BookRotation} from './book-rotation.mjs'
const pinned=b=>{for(const x of active.values())if(x.bound===b)return true;return false}
const standby=resilient&&third&&process.env.PULSE_STANDBY!=='off'
const feedOptions={transport:mode,third,pinned,standby,limit:maxAge,proofWait:5000,guard:gate,relay,fault,onPrint:print,onClose:closeRest,dual:!!relay,printsOnly:true}
let feeds=new MarketFeeds(feedOptions)
const rotation=new BookRotation(feedOptions,fetchMarket)
const dir=process.env.STATE_DIRECTORY;
if(!dir)throw Error('Missing state directory');
if(relay)relay.lagFrame=startLag(dir)
const now=Date.now,windowAt=t=>Math.floor(t/300000)*300;
function store(name,value){
  const file=dir+'/'+name+'.json';
  fs.writeFileSync(file+'.tmp',JSON.stringify(value)+'\n',{mode:0o600,flush:true});
  fs.renameSync(file+'.tmp',file);
}
import {DatabaseSync} from 'node:sqlite';
import {candidate,allowed} from './replica-rules.mjs';
const db=new DatabaseSync(dir+'/paper.sqlite');
db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS meta(id INTEGER PRIMARY KEY,data TEXT); CREATE TABLE IF NOT EXISTS samples(id TEXT PRIMARY KEY,data TEXT)');
const state=JSON.parse(db.prepare('SELECT data FROM meta WHERE id=1').get()?.data??'null')??
 {paper:true,version:4,started:now(),ends:now()+48*3600000,skips:{},faults:{}};
if(!state.paper||state.version!==4)throw Error('wrong ledger');
const put=db.prepare('INSERT OR REPLACE INTO samples(id,data) VALUES(?,?)');
const metaPut=db.prepare('INSERT OR REPLACE INTO meta VALUES(1,?)');
// The opening snapshot is created once at a clean market boundary.
if(!state.common){
  state.common=JSON.parse(fs.readFileSync(dir+'/common-opening.json','utf8'))
  if(!Number.isSafeInteger(state.common.start)||state.common.start%300)throw Error('invalid common start')
}
const opening=state.common
state.entrySince??=now()
// Local processing only, in microseconds. Excludes both network legs and the
// simulated venue delay. Recorded entries include synchronous ledger writes.
import {createHistogram} from 'node:perf_hooks'
const latency=Object.fromEntries(['fastTick','fastEntry','candleEntry','ledger'].map(k=>
 [k,createHistogram({highest:60_000_000,figures:2})]))
function observe(hist,begin){
 hist.record(Math.max(1,Math.round((performance.now()-begin)*1000)))
}
function timings(){
 return Object.fromEntries(Object.entries(latency).map(([k,h])=>[k,h.count?
  {n:h.count,p50:h.percentile(50),p95:h.percentile(95),p99:h.percentile(99),max:h.max}:{n:0}]))
}
let revision=0
const journal=writer(db)
function write(r){
  journal.touch()
  const begin=performance.now()
  if(r.commonId)r.rev=++revision
  const id=signalId(r)
  put.run(id,JSON.stringify(r))
  replay.note(r,id)
  reserves.update(r)
  observe(latency.ledger,begin)
}
const save=()=>metaPut.run(JSON.stringify(state));
const replay=makeReplay(db)
let spot,meta,loading=false,resolving=false,lookup=0,resolution=0,statusTime=0;
let binanceNext=0,spotRx=0,binanceOpened=0;
const reference=[];
const session={started:now(),valid:0,late:0,gaps:0,readySamples:0,samples:0};
const closes=[];
const inc=(obj,k)=>obj[k]=(obj[k]??0)+1;
function fault(reason){
  const n=inc(state.faults,reason);
  if(n<=3||n%50===0)console.warn(new Date().toISOString(),reason,n);
}
async function json(url){
  const res=await fetch(url,{signal:AbortSignal.timeout(6000)});
  if(!res.ok)throw Error('HTTP '+res.status);
  return res.json();
}
// Historical Late fills are replayed from the original ledger.
import {pick,lateFill} from './late-rules.mjs'
import {health,oracleDecision,closeForGravia,warmGravia} from './gravia-gate.mjs'
let anchor=state.anchor,oracle={}
function lateLevels(side,at,book){
 return book?.levels(side,at,true)??null
}
import {asSell,freshPrint} from './prints.mjs'
import {cross,onPrint,scenarios} from './competition.mjs'
import {TradeWindow} from './trade-window.mjs'
import {plan,select,canPlan,possiblePrice} from './shadow-rules.mjs'
const keys=Object.keys(scenarios)
const batch=computeBatch(scenarios)
const delays=[...new Set(Object.values(scenarios).map(v=>v.delay))]

const reserves=new Reserves(opening,keys)
const closed=new Settled((r,add)=>{
  for(const name of r.accounts)for(const key of keys){
    const wallet=name+'/'+key
    add(wallet,r,walletTrade(r,wallet,r[key]))
  }
})
const rows=closed.load(db,(r,id)=>{
  if(r.start>=opening.start&&r.commonId!==signalId(r))throw Error('inconsistent transition')
  if(r.commonId)revision=Math.max(revision,r.rev)
  replay.note(r,id)
  entryWindow.note(r)
  reserves.update(r)
})
const channel=feed(replay,opening)
import {timingLog} from './timing.mjs'
const timing=timingLog(dir+'/timing.csv',fault)
const clocks={candle:[],fast:[]}
let fastLag=null,lastSecond=-1
const active=new Map()
const recent=new Map()
const models=['replica','replicaFast','replicaGravia','v3','v3Fast','v3Gravia','lateControl','late5','late6','lateGravia5','lateGravia6']
function includes(r,m){
 if(r.model==='replica'&&m.startsWith('late'))return !r.solo
 if(r.model==='extra')return m.endsWith(String(r.order.dollars))&&(!m.includes('Gravia')||r.gate==='pass')
 return r.model===m
}
function remember(r){
 const id=r.start+':'+r.model+':'+r.leg
 if(!recent.has(id))recent.set(id,[])
 recent.get(id).push(r.sec)
}
function history(start,model,leg){return recent.get(start+':'+model+':'+leg)??[]}
for(const r of rows){
 remember(r)
 let changed=false
 for(const k of keys){
  if(!r[k]||r[k].resting)changed=true
  if(!r[k])r[k]={reason:'restart'}
  if(r[k].resting){r[k].resting=false;r[k].reason='restart'}
 }
 if(r.commonId&&isV3(r.model)){
   for(const ms of (r.pricing==='nex-event-v2'?[...lags,125,350]:lags))if(ms!==175&&!r.probes[ms]){r.probes[ms]={reason:'restart'};changed=true}
 }
 if(changed)write(r)
}
save()
let dirty=true,summary,fast,fastRx=0,fastNext=0
// Several simulated wallets can fill on the same print. Finish the whole
// event before persisting each changed row once, without deferring any I/O.
function closeRest(reason,source){
 let touched
 for(const [tr,{row,bound}] of active){
  if(source&&bound!==source)continue
  if(reason==='timeout'&&now()<=tr.until+1000)continue
  tr.resting=false
  tr.endReason=reason
  active.delete(tr)
  ;(touched??=new Set()).add(row)
 }
 if(touched)for(const row of touched)write(row)
}
function print(x,at,book){
 if(!active.size||x.event_type!=='last_trade_price'||+x.timestamp>at)return
 if(gate.blocked(at)||!book.synced(at))return
 let touched
 for(const [tr,{row,key,seen,bound}] of active){
  if(book!==bound)continue
  if(row.condition!==x.market||at>tr.until+1000)continue
  if(!freshPrint(book,x,at,tr.epoch))continue
  const hit=asSell(x,book.meta.tokens,row.side)
  if(hit&&onPrint(key,tr,hit,hit.asset_id,seen)){
   if(Math.round((50-(tr.fill?.qty??0))*1e6)<10000){active.delete(tr);tr.resting=false;tr.endReason=tr.fill.qty>=50-1e-6?'full':'dust'}
   dirty=true
   ;(touched??=new Set()).add(row)
  }
 }
 if(touched)for(const row of touched)write(row)
}
// Keep the secondary V3 lag studies. The traded 175 ms case is always
// the same event-time execution as control, including its non-fills.
function marks(row,tr,book){
 if(!tr?.fill)return
 for(const ms of [250,1000,5000,30000])setTimeout(()=>{
   const t=now(),b=book?.books[row.side]
   const mid=feeds.live(book)&&meta?.condition===row.condition&&book?.ready(t)?(b.bid+b.ask)/2:null
   ;(tr.marks??={})[ms]={ms:t-tr.at,mid,delta:mid==null?null:mid-tr.fill.price}
   telemetry(db,()=>write(row))
 },Math.max(0,tr.at+ms-now()))
}
function diagnostics(row,book,commit){
 // The decision book remains in row.initial. Only delayed executions are simulated.
 // 125 and 350 are new observations only, never funding or gating an account.
 for(const lag of new Set([...lags,125,350])){
   if(!lag||lag===175)continue
   feeds.release(book).add(book,row.side,row.at,lag,false,result=>{
     const {at,observedAt,reason,levels,age,seq,epoch}=result
     const execution=row.probes[lag]={at,observedAt,ms:lag,age,seq,epoch,
       ...(reason?{reason}:row.entryRisk?protectedFill(row,levels,DEPTH_SHARE):probe(levels,row.order,row.rate,row.min))}
     if(lag===750)marks(row,execution,book)
   },commit)
 }
}
function record(book,row,levels){
 const fastProof=standby&&(row.model==='replicaFast'||row.model==='v3Fast')
 if(fastProof)feeds.arm(row.at)
 row.reserve=(row.order.dollars??23)*(1+row.rate)+.0001
 row.initial=levels.slice(0,20)
 row.nex={lane:book.lane,times:book.books.map(b=>[b.t,b.rx]),age:book.age(row.at),...book.cursors[row.side]}
 // Late portfolios keep their pre-upgrade rows and receive final payouts only.
 if(row.start>=1797865200){
  if(row.model==='replica')row.solo=true
  row.entryRisk=entryWindow.assess(row,levels,rows)
 }
 row.accounts=models.filter(m=>includes(row,m))
 // Older readers treat a missing slot as pending. Do not book a trade or reserve cash.
 if(isV3(row.model))row.probes={0:{reason:'retired'}}
 if(!row.entryRisk?.reason)for(const wallet of reserves.authorize(row))inc(state.cashSkips??={},wallet)
 row.commonId=signalId(row)
 trace('zerbit-competition',row.entryRisk?.reason?'reject':'submit',{model:row.model,leg:row.leg,start:row.start,
   commonId:row.commonId,order:row.order,side:row.side,nex:row.nex,reason:row.entryRisk?.reason},row.at)
 const commit=()=>write(row)
 if(isV3(row.model)){
   row.bid=book.topBids?.(row.side,3)??[...book.books[row.side].BUY].sort((a,b)=>b[0]-a[0]).slice(0,3)
   const top=a=>a.slice(0,3).reduce((sum,x)=>sum+x[1],0)
   const buys=top(row.bid),sells=top(row.initial)
   row.imbalance=(buys-sells)/(buys+sells)
   if(!row.entryRisk?.reason)diagnostics(row,book,commit)
 }
 rows.push(row)
 remember(row)
 dirty=true
 row.pricing='nex-event-v2'
 if(row.entryRisk?.reason){
   // A sealed veto is not a waiting order or a cash rejection. Persist the
   // slot, including on restart, so a later tick cannot buy in its place.
   const reason='entry_'+row.entryRisk.reason
   inc(state.skips,row.model+'_'+reason)
   for(const k of keys)row[k]={reason}
   if(isV3(row.model))for(const ms of [...lags,125,350])if(ms>0&&ms!==175)row.probes[ms]={reason}
   commit();return
 }
 for(const delay of delays){
   const onProof=(result,source=book)=>{
    if(result.backup){
      row.delivery??={}
      row.delivery[delay]={source:source.lane,decision:book.lane,deadline:result.observedAt,
        confirmed:result.confirmedAt,reason:'watermark_timeout'}
    }
   const {at,observedAt,reason,levels:offers,ahead,age,seq,epoch}=result
   row.depth??={}
   row.depth[delay]={at,observedAt,valid:!reason,reason,seq,epoch,ahead,age,offers:offers?.slice(0,20)}
   // Native sweeps must see the actual execution ceiling too. A large
   // Replica order is FOK in this revision, never partial or resting.
   const limited=row.entryRisk?{...row,leg:row.leg==='big'?'early':row.leg,order:{...row.order,maxPrice:row.entryRisk.ceiling}}:row
   const fills=reason?null:batch(limited,offers,delay)
   for(const key of keys){
    if(scenarios[key].delay!==delay)continue
    // The account uses the shared depth model. Keep the explicit stress
    // scenarios and native sweeps separate from this volume budget.
    const tr=row[key]=reason?{reason,at}:key==='control'&&row.entryRisk?
      {at,...executeDepth(row,rows,offers,depth=>cross(limited,key,depth,ahead,at))}:
      cross(limited,key,offers,ahead,at,fills?.[key])
    if(key==='control'){
      Object.assign(tr,{ms:at-row.at,observedAt,age,seq})
      marks(row,tr,source)
    }
    if(tr.resting){tr.epoch=epoch;active.set(tr,{row,key,seen:new Set(),bound:source})}
   }
   dirty=true
   }
   if(resilient)deliver(feeds,book,row.side,row.at,delay,row.model==='extra',onProof,commit,fastProof)
   else feeds.release(book).add(book,row.side,row.at,delay,row.model==='extra',onProof,commit,fastProof)
 }
 commit()
}
// Paper-only selection. Nothing below changes the source order or its fill.
function strictFirst(r){
 if(r.leg!=='big')return 'small'
 if(!Number.isFinite(r.sec)||!(r.side===0||r.side===1))return 'missing'
 if(r.sec<=30)return 'early'
 const move3=r.move3
 if(!Number.isFinite(move3)||!Number.isFinite(r.refGap))return 'missing'
 if(Math.abs(r.refGap)>25+1e-8)return 'far'
 return move3*(1-2*r.side)>=10-1e-8?'pass':'weak'
}
function decide(t,at,prices,isFast,v3Only=false){
 // Continue Rust book distribution, lag monitoring and outstanding settlements.
 if(fiveOnly)return
 return journal.batch(()=>decideEvent(t,at,prices,isFast,v3Only))
}
function decideEvent(t,at,prices,isFast,v3Only){
 const start=windowAt(at),sec=t/1000-start
 const audit={start,t,at,isFast,v3Only}
 const reject=(reason,model,leg)=>trace('zerbit-competition','reject',{...audit,reason,model,leg},at)
 if(gate.blocked(at)||start<opening.start||meta?.start!==start||windowAt(t)!==start)return reject(gate.blocked(at)||'market')
 const change=1e4*(prices[6].c/prices[3].c-1)
 const leg=select(sec,change)
 // The warm-up path only supplies two candle prices and is V3-only.
 const big=v3Only?null:candidate('big',sec,prices)
 const small=v3Only?null:candidate('small',sec,prices)
 if((isFast||v3Only)&&!leg&&!big&&!small)return reject('no_signal')
 trace('zerbit-competition','signal',{...audit,change,leg,big,small,step:meta.tickSize},at)
 const book=feeds.select(at)
 if(!book){inc(state.skips,'no_fresh_book');return reject('no_fresh_book')}
 const {condition,rate,min}=meta
 const info={start,sec,at,condition,rate,min,spotLag:at-t}
 // Diagnostic only. Do not mix the USDT proxy with the settlement oracle.
 if(state.reference?.start===start)info.refGap=prices[6].c-state.reference.c
 if(isFast)Object.assign(info,{tradeId:prices[6].id,tradeTime:t})
 // Immutable by convention for this synchronous decision only. Never reuse
 // this depth for execution, which has its own venue-time snapshot.
 let up,down
 function offers(side){
  if(side===0)return up??=book.levels(0,at)
  return down??=book.levels(1,at)
 }
 const v3Side=change>0?0:1
 if(leg&&!possiblePrice(leg,book.books[v3Side].ask))reject('price_band','v3',leg)
 if(leg&&possiblePrice(leg,book.books[v3Side].ask)){
  const side=v3Side
  for(const model of isFast?['v3Fast']:['v3','v3Gravia']){
   const prior=history(start,model,leg)
   if(!canPlan(leg,sec,prior)){reject('cooldown_or_limit',model,leg);continue}
   const levels=offers(side)
   const {instant,order,reason}=plan(leg,sec,prior,levels,rate,min)
   if(!order){reject(reason||'no_order',model,leg);continue}
   const r={...info,model,leg,side,order,move:change}
   if(model==='v3Gravia'){
    const why=oracleDecision(r,instant.fill)
    if(why!=='pass'){reject(why,model,leg);continue}
   }
   record(book,r,levels)
  }
 }
 if(v3Only)return
 for(const model of isFast?['replicaFast']:['replica','replicaGravia']){
  for(const leg of ['big','small']){
   const a=leg==='big'?big:small
   if(!a)continue
   if(!allowed(leg,sec,history(start,model,leg))){reject('cooldown_or_limit',model,leg);continue}
   if(book.books[a.side].ask>a.cap){reject('price_cap_or_depth',model,leg);continue}
   const levels=offers(a.side)
   if(!levels||levels[0][0]>a.cap){reject('price_cap_or_depth',model,leg);continue}
   const order=leg==='big'?{shares:50,maxPrice:.46}:{dollars:5,maxPrice:a.cap}
   const r={...info,model,leg,order,side:a.side,move:a.move}
   if(model==='replica'&&!history(start,model,'big').length&&!history(start,model,'small').length){
    r.move3=prices[6].c-prices[3].c
    r.strictV1=strictFirst(r)
   }
   if(model==='replicaGravia'){
    const estimate=leg==='big'?{qty:50,cost:23+50*rate*.46*.54}:probe(levels,order,rate,min).fill
    const why=estimate?oracleDecision(r,estimate):'depth'
    if(why!=='pass'){reject(why,model,leg);continue}
   }
   record(book,r,levels)
  }
 }
 if(start>=1797865200)return
 if(isFast||anchor?.start!==start||history(start,'extra','late').length)return
 const a=pick(sec,prices[6].c,prices[1].c,anchor.c)
 if(!a||rows.some(r=>r.start===start&&r.model==='replica'&&r.sec===sec&&r.side===a.side))return
 const levels=lateLevels(a.side,at,book)
 if(!lateFill(levels,5,rate,min).fill)return
 for(const dollars of [5,6]){
  const estimate=lateFill(levels,dollars,rate,min).fill
  if(!estimate)continue
  const r={...info,...a,model:'extra',leg:'late',order:{dollars,maxPrice:.05}}
  r.gate=oracleDecision(r,estimate)
  record(book,r,levels)
 }
}
function connectFast(){
 const socket=fast=transport('wss://stream.binance.com:443/ws/btcusdt@trade','trade',binance)
 const readTrade=newTradeReader(TradeWindow,true)
 fastRx=now()
 socket.onmessage=e=>{
  if(socket!==fast)return
  const at=now(),begin=performance.now()
  if(recordingEnabled)trace('zerbit-competition','@trade',{wireRx:e.received,raw:String(e.data)},at)
  let x
  try{x=readTrade(e.data,at)}catch{socket.close();if(socket===fast)socket.onclose();return}
  if(!x)return
  fastRx=at
  if(x.gap)inc(session,'fastGaps')
  fastLag=at-x.t
  if(at<x.t||fastLag>maxAge)return
  const sec=Math.floor(x.t/1000)
  if(sec!==lastSecond){
    lastSecond=sec
    clocks.fast.push([x.t,at,fastLag,x.id])
  }
  if(x.closes[0]){
   const before=revision
   decide(x.t,at,x.closes,true)
   observe(before===revision?latency.fastTick:latency.fastEntry,begin)
  }
 }
 socket.onclose=socket.onerror=()=>{
  if(fast===socket){fast=null;fastNext=now()+1800;fault('fast_disconnect')}
 }
}
function summarize(){
 closed.compact(rows)
 const snapshot=closed.snapshot(rows)
 const result={}
 for(const m of models){
   result[m]={}
   for(const key of keys)result[m][key]=snapshot(m+'/'+key)
 }
 return result
}

function disconnectSpot(reason){
  const old=spot;spot=null;closes.length=0;binanceNext=now()+1800;old?.close();fault(reason);
}
function connectSpot(){
  const s=spot=transport('wss://stream.binance.com:443/ws/btcusdt@kline_1s','candle',binance);
  binanceOpened=now();spotRx=0;
  s.onmessage=e=>{
    if(s!==spot)return;
    const at=now(),begin=performance.now(),before=revision;let z;
    if(recordingEnabled)trace('zerbit-competition','kline_frame',{wireRx:e.received,raw:String(e.data)},at)
    try{z=JSON.parse(e.data)}catch{return disconnectSpot('spot_parse')}
    const last=closes.at(-1)?.t;
    const move=candle(closes,z.k,at);
    const end=closes.at(-1)?.t;
    if(end&&end!==last){
      spotRx=at;closeForGravia(end,closes.at(-1).c,at)
      if(reference.at(-1)?.t!==end-1000)reference.length=0
      reference.push(closes.at(-1));if(reference.length>60)reference.shift()
      if(reference.length===60&&end%300000===0){
        state.reference={start:end/1000,c:reference.reduce((sum,z)=>sum+z.c,0)/60}
      }
      if(last&&end-last!==1000)session.gaps++;
      if(at-end>maxAge)session.late++;

      else session.valid++;
    }
    if(end&&end!==last&&end%300000===0)state.anchor=anchor={start:end/1000,c:closes.at(-1).c}
    if(move)decide(move.t,at,closes,false)
    // On warm-up V3 needs four closes, while Replica needs seven.
    else if(end&&end!==last&&at-end<=maxAge&&closes.length>=4){
      decide(end,at,{3:closes.at(-4),6:closes.at(-1)},false,true)
    }
    if(revision!==before)observe(latency.candleEntry,begin)
    const book=feeds.select(at)??feeds.primary
    if(end&&end!==last){
      const sample=[end,at,at-end,book?.age(at)??'',book?.ready(at)?1:0]
      clocks.candle.push(sample)
      timing.add(sample)
    }
  };
  s.onclose=s.onerror=()=>{if(s===spot)disconnectSpot('spot_disconnect')};
}
async function fetchMarket(start){
    const slug='btc-updown-5m-'+start;
    const e=await json('https://gamma-api.polymarket.com/events/slug/'+slug),m=e.markets.find(v=>v.slug===slug);
    const tokens=m.positionIds??JSON.parse(m.clobTokenIds),rate=m.feeSchedule.rate,min=Number(m.orderMinSize);
    if(m.closed||!m.acceptingOrders||JSON.parse(m.outcomes).join(',')!=='Up,Down'||tokens.length!==2||
       !tokens.every(t=>typeof t==='string'&&/^\d+$/.test(t))||tokens[0]===tokens[1]||!/^0x[0-9a-f]{64}$/i.test(m.conditionId)||
       m.feeSchedule.takerOnly===false||m.feeSchedule.exponent!==1||!Number.isFinite(rate)||rate<0||rate>.1||!Number.isFinite(min)||min<=0)throw Error('metadata');
    return {start,condition:m.conditionId,tokens,rate,min,tickSize:Number(m.orderPriceMinTickSize)}
}
async function load(start){
  loading=true;lookup=now()+3500
  try{
    const fresh=await fetchMarket(start)
    const t=now()
    if(start!==windowAt(t)){lookup=0;return}
    feeds=rotation.activate(feeds,fresh,t)
    meta=fresh
  }catch{fault('metadata')}finally{loading=false}
}
async function settle(){
  const ids=[...new Set([...Object.keys(opening.pending),...rows.filter(r=>!r.payouts&&now()>(r.start+300)*1000).map(r=>r.condition)])];
  if(!ids.length)return;
  resolving=true;
  try{
    await settleMarkets({
      ids,rows,json,now,payout,db,state,fault,save,
      pending:opening.pending,
      committed(batchRows){for(const row of batchRows)entryWindow.note(row)},
      apply(batchRows,id,p,settledAt){
        for(const row of batchRows){
          row.payouts=p;row.settledMs=settledAt;write(row);dirty=true;
        }
        reserves.resolve(id,p,settledAt)
      }
    })
  }finally{resolving=false}
}
function report(t){
  if(dirty){
    summary=summarize();
    dirty=false;
  }
  void warmGravia(t)
  try{oracle=health(t)}catch{oracle={readable:false}}
  const selected=feeds.select(t),book=selected??feeds.primary;
  const status={recording:recordingStatus(),relayOnly:fiveOnly,activeV3Delays:lags.filter(ms=>ms>0),entryPolicy:version,entrySince:state.entrySince,wire:{...wireInfo(),mode,third,resilient,binance,standby},native:{...counters},localMicros:timings(),marketGate:gate.report(t),channels:feeds.describe(t),prewarm:rotation.describe(t),common:{start:opening.start,after:revision},fastLag,rxAt:book?.last??0,rxLag:book?.age(t)??null,subscribers:relay?.count(),pricing:'nex-event-v2',releases:feeds.counts,nex:book?.health()??null,fastRx,oracle,anchor,lateCount:closed.extra+rows.filter(r=>r.model==='extra').length,paper:true,time:t,started:state.started,ends:null,market:meta?.start,
   rate:meta?.rate,ready:selected?.ready(t)??false,age:book?.age(t),session,spotRx,
   spotLag:spotRx&&closes.length?spotRx-closes.at(-1).t:null,changes:book?.changes,
   blocked:book?.blocked??null,quarantines:book?.broken,recoveries:book?.recovered??0,
   rows:closed.count+rows.length,residentRows:rows.length,cashSkips:state.cashSkips,skips:state.skips,faults:state.faults,summary}
  store('status',status)
  const {summary:_,...heartbeat}=status
  channel.broadcast(heartbeat,revision,{fast:clocks.fast.splice(0),candle:clocks.candle.splice(0)})
  save();
}
function tick(){
  const t=now(),start=windowAt(t);
  if(active.size)closeRest('timeout');
  if(t>resolution&&!resolving){resolution=t+20000;void settle().catch(fatalSettlement)}
  {
    if(meta&&meta.start!==start){
      feeds.close();meta=null;lookup=0
      // History for decision frequency is needed only within the current window.
      recent.clear()
    }
    if(!meta&&!loading&&t>=lookup)void load(start);
    void gate.poll(meta,t)
    if(active.size&&gate.blocked(t))closeRest('market_paused')
    feeds.tick(meta,t)
    rotation.tick(meta,t)
    session.samples++;if(feeds.select(t)?.ready(t))session.readySamples++;
    if(!fast&&t>=fastNext)connectFast();
    if(fast&&t-fastRx>10000){const old=fast;fast=null;old.close();fault('fast_stale')}
    if(!spot&&t>=binanceNext)connectSpot();
    if(spot&&t-(spotRx||binanceOpened)>10000)disconnectSpot('spot_stale');
  }
  if(t>statusTime&&(t>statusTime+2000||!rows.length||t-rows.at(-1).at>850)){statusTime=t+5000;report(t)}
}
process.once('SIGTERM',()=>{
  clearInterval(timer)
  spot=fast=null
  rotation.discard();feeds.close('shutdown');closeRest('shutdown');save();report(now());channel.close()
  setTimeout(()=>process.exit(0),2000).unref()
  void Promise.all([timing.flush(),closeRecorder()]).then(()=>process.exit(0))
})
tick()
const timer=setInterval(tick,250)
