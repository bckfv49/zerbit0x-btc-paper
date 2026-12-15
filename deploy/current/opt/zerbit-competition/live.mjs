import {feed} from './decision-feed.mjs'
import {signalId,isV3,Reserves} from './common.mjs'
import {lags} from './shadow-rules.mjs'
import {publish} from './public-feed.mjs';
const relay=process.env.RUNTIME_DIRECTORY==='/run/zerbit-competition'?publish():null;
// Public data only. No signing, wallet access or order endpoints.
import fs from 'node:fs';
import {probe,stats,maxAge,payout} from './paired-core.mjs';
import {Books,candle} from './replica-feed.mjs';
import {failure,Retry} from './nex-book.mjs';
import {Releases} from './release.mjs';
const releases=new Releases();
const retry=new Retry();
const dir=process.env.STATE_DIRECTORY;
if(!dir)throw Error('Missing state directory');
const now=Date.now,windowAt=t=>Math.floor(t/300000)*300;
function store(name,value){
  const file=dir+'/'+name+'.json';
  fs.writeFileSync(file+'.tmp',JSON.stringify(value)+'\n',{mode:0o600,flush:true});
  fs.renameSync(file+'.tmp',file);
}
import {DatabaseSync} from 'node:sqlite';
import {signal} from './replica-rules.mjs';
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
let revision=0
function write(r){
  if(r.commonId)r.rev=++revision
  put.run(signalId(r),JSON.stringify(r))
  reserves.update(r)
}
const save=()=>metaPut.run(JSON.stringify(state));
const rows=db.prepare('SELECT data FROM samples').all().map(r=>JSON.parse(r.data)).sort((a,b)=>a.at-b.at);
let spot,market,meta,book,loading=false,resolving=false,lookup=0,resolution=0,statusTime=0;
let pulse=0,binanceNext=0,marketNext=0,spotRx=0,marketRx=0,binanceOpened=0,marketOpened=0;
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
import {pick,lateFill} from './late-rules.mjs'
import {health,oracleDecision} from './gravia-gate.mjs'
let anchor=state.anchor,oracle={}
function lateLevels(side,at){
 return book?.levels(side,at,true)??null
}
import {cross,onPrint,scenarios} from './competition.mjs'
import {TradeWindow} from './trade-window.mjs'
import {plan,select} from './shadow-rules.mjs'
const keys=Object.keys(scenarios)
const delays=[...new Set(Object.values(scenarios).map(v=>v.delay))]

const reserves=new Reserves(opening,keys)
for(const r of rows){
  if(r.start>=opening.start&&r.commonId!==signalId(r))throw Error('inconsistent transition')
  if(r.commonId)revision=Math.max(revision,r.rev)
  reserves.update(r)
}
const channel=feed(rows,opening)
const clocks={candle:[],fast:[]}
let fastLag=null,lastSecond=-1,rxLag=null
const active=new Map()
const recent=new Map()
const models=['replica','replicaFast','replicaGravia','v3','v3Fast','v3Gravia','lateControl','late5','late6','lateGravia5','lateGravia6']
function includes(r,m){
 if(r.model==='replica'&&m.startsWith('late'))return true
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
   for(const ms of lags)if(ms!==175&&!r.probes[ms]){r.probes[ms]={reason:'restart'};changed=true}
 }
 if(changed)write(r)
}
save()
let dirty=true,summary,fast,fastRx=0,fastNext=0
function closeRest(reason){
 for(const [tr,{row}] of active){
  if(reason==='timeout'&&now()<=tr.until+1000)continue
  tr.resting=false
  tr.endReason=reason
  active.delete(tr)
  write(row)
 }
}
function print(x,at){
 if(!active.size)return
 if(!book.synced(at))return
 if(x.event_type!=='last_trade_price'||+x.timestamp>at)return
 for(const [tr,{row,key,seen}] of active){
  if(row.condition!==x.market||at>tr.until+1000)continue
  if(onPrint(key,tr,x,meta.tokens[row.side],seen)){
   if(Math.round((50-(tr.fill?.qty??0))*1e6)<10000){active.delete(tr);tr.resting=false;tr.endReason=tr.fill.qty>=50-1e-6?'full':'dust'}
   dirty=true
   write(row)
  }
 }
}
// Keep the secondary V3 lag studies. The traded 175 ms case is always
// the same event-time execution as control, including its non-fills.
function marks(row,tr){
 if(!tr?.fill)return
 for(const ms of [1000,5000])setTimeout(()=>{
   const t=now(),b=book?.books[row.side]
   const mid=meta?.condition===row.condition&&book?.ready(t)?(b.bid+b.ask)/2:null
   ;(tr.marks??={})[ms]={ms:t-tr.at,mid,delta:mid==null?null:mid-tr.fill.price}
   write(row)
 },Math.max(0,tr.at+ms-now()))
}
function diagnostics(row,instant){
 const initial=book,broken=initial.broken
 row.probes={0:{...instant,at:row.at,age:row.nex.age,ms:0}}
 marks(row,row.probes[0])
 for(const lag of lags){
   if(!lag||lag===175)continue
   function measure(){
     const at=now(),ms=at-row.at
     if(ms<lag)return setTimeout(measure,lag-ms)
     const levels=book===initial&&book.broken===broken&&windowAt(at)===row.start?book.levels(row.side,at):null
     const execution=row.probes[lag]={at,ms,age:book?.age(at)??null,
       ...(ms>lag+25?{reason:'timer_late'}:probe(levels,row.order,row.rate,row.min))}
     if(lag===750)marks(row,execution)
     write(row)
   }
   setTimeout(measure,Math.max(0,row.at+lag-now()))
 }
}
function record(row,levels,instant){
 row.reserve=(row.order.dollars??23)*(1+row.rate)+.0001
 row.initial=levels.slice(0,20)
 row.nex={age:book.age(row.at),...book.cursors[row.side]}
 row.accounts=models.filter(m=>includes(row,m))
 if(!reserves.canPlace(row)){inc(state.skips,'cash');return}
 row.commonId=signalId(row)
 if(isV3(row.model)){
   row.bid=[...book.books[row.side].BUY].sort((a,b)=>b[0]-a[0]).slice(0,3)
   const top=a=>a.slice(0,3).reduce((sum,x)=>sum+x[1],0)
   const buys=top(row.bid),sells=top(row.initial)
   row.imbalance=(buys-sells)/(buys+sells)
   diagnostics(row,instant)
 }
 rows.push(row)
 remember(row)
 dirty=true
 row.pricing='nex-event-v1'
 for(const delay of delays){
  releases.add(book,row.side,row.at,delay,row.model==='extra',result=>{
   const {at,observedAt,reason,levels:offers,ahead,age,seq}=result
   row.depth??={}
   row.depth[delay]={at,observedAt,valid:!reason,reason,seq,ahead,age,offers:offers?.slice(0,20)}
   for(const key of keys){
    if(scenarios[key].delay!==delay)continue
    const tr=row[key]=reason?{reason,at}:cross(row,key,offers,ahead,at)
    if(key==='control'){
      Object.assign(tr,{ms:at-row.at,observedAt,age,seq})
      if(isV3(row.model))marks(row,tr)
    }
    if(tr.resting)active.set(tr,{row,key,seen:new Set()})
   }
   write(row)
   dirty=true
  })
 }
 write(row)
}
function decide(t,at,prices,isFast,v3Only=false){
 const start=windowAt(at),sec=t/1000-start
 if(start<opening.start||meta?.start!==start||!book||windowAt(t)!==start)return
 const {condition,rate,min}=meta
 const info={start,sec,at,condition,rate,min,spotLag:at-t}
 if(isFast)Object.assign(info,{tradeId:prices[6].id,tradeTime:t})
 const change=1e4*(prices[6].c/prices[3].c-1)
 const leg=select(sec,change)
 if(leg){
  const side=change>0?0:1
  const levels=book.levels(side,at)
  for(const model of isFast?['v3Fast']:['v3','v3Gravia']){
   const {instant,order}=plan(leg,sec,history(start,model,leg),levels,rate,min)
   if(!order)continue
   const r={...info,model,leg,side,order,move:change}
   if(model==='v3Gravia'&&oracleDecision(r,instant.fill)!=='pass')continue
   record(r,levels,instant)
  }
 }
 if(v3Only)return
 for(const model of isFast?['replicaFast']:['replica','replicaGravia']){
  for(const leg of ['big','small']){
   const a=signal(leg,sec,prices,history(start,model,leg))
   if(!a)continue
   const levels=book.levels(a.side,at)
   if(!levels||levels[0][0]>a.cap)continue
   const order=leg==='big'?{shares:50,maxPrice:.46}:{dollars:5,maxPrice:a.cap}
   const r={...info,model,leg,order,side:a.side,move:a.move}
   if(model==='replicaGravia'){
    const estimate=leg==='big'?{qty:50,cost:23+50*rate*.46*.54}:probe(levels,order,rate,min).fill
    if(!estimate||oracleDecision(r,estimate)!=='pass')continue
   }
   record(r,levels)
  }
 }
 if(isFast||anchor?.start!==start||history(start,'extra','late').length)return
 const a=pick(sec,prices[6].c,prices[1].c,anchor.c)
 if(!a||rows.some(r=>r.start===start&&r.model==='replica'&&r.sec===sec&&r.side===a.side))return
 const levels=lateLevels(a.side,at)
 if(!lateFill(levels,5,rate,min).fill)return
 for(const dollars of [5,6]){
  const estimate=lateFill(levels,dollars,rate,min).fill
  if(!estimate)continue
  const r={...info,...a,model:'extra',leg:'late',order:{dollars,maxPrice:.05}}
  r.gate=oracleDecision(r,estimate)
  record(r,levels)
 }
}
function connectFast(){
 const socket=fast=new WebSocket('wss://stream.binance.com:443/ws/btcusdt@trade')
 const rolling=new TradeWindow()
 fastRx=now()
 socket.onmessage=e=>{
  if(socket!==fast)return
  const at=now()
  let msg
  try{msg=JSON.parse(e.data)}catch{return socket.close()}
  const x=rolling.push(msg,at)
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
  if(x.closes[0])decide(x.t,at,x.closes,true)
 }
 socket.onclose=socket.onerror=()=>{
  if(fast===socket){fast=null;fastNext=now()+1800;fault('fast_disconnect')}
 }
}
function summarize(){
 const result={}
 for(const m of models){
  const list=rows.filter(r=>includes(r,m))
  result[m]={}
  for(const key of keys){
   const partial=list.filter(r=>{
    const f=r[key]?.fill
    return f&&(r.order.shares?f.qty<r.order.shares-1e-5:f.gross<r.order.dollars-1e-5)
   }).length
   result[m][key]={...stats(list,key),attempts:list.length,partial}
  }
 }
 return result
}

function disconnectSpot(reason){
  const old=spot;spot=null;closes.length=0;binanceNext=now()+1800;old?.close();fault(reason);
}
function disconnectBook(reason){
  relay?.reset();
  releases.cancel(now());
  closeRest('disconnect');
  const old=market,t=now(),healthy=book?.sequenced>0&&t-marketOpened>15000;
  market=null;book=null;marketNext=t+(reason?retry.delay(healthy):0);
  old?.close();if(reason)fault(reason);
}
function connectSpot(){
  const s=spot=new WebSocket('wss://stream.binance.com:443/ws/btcusdt@kline_1s');
  binanceOpened=now();spotRx=0;
  s.onmessage=e=>{
    if(s!==spot)return;
    const at=now();let z;
    try{z=JSON.parse(e.data)}catch{return disconnectSpot('spot_parse')}
    const last=closes.at(-1)?.t;
    const move=candle(closes,z.k,at);
    const end=closes.at(-1)?.t;
    if(end&&end!==last){
      spotRx=at;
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
    if(end&&end!==last)clocks.candle.push([end,at,at-end,book?.age(at)??'',book?.ready(at)?1:0])
    if(end&&end!==last)fs.appendFileSync(dir+'/timing.csv',[end,at,at-end,book?.age(at)??'',book?.ready(at)?1:0].join(',')+'\n');
  };
  s.onclose=s.onerror=()=>{if(s===spot)disconnectSpot('spot_disconnect')};
}
let nextResync = 0;
function connectMarket(){
  const s=market=new WebSocket('wss://ws-subscriptions-clob.polymarket.com/ws/market');
  book=new Books(meta,maxAge);marketOpened=now();marketRx=0;
  s.onopen=()=>{if(s===market)s.send(JSON.stringify({type:'market',assets_ids:meta.tokens,custom_feature_enabled:true}))};
  s.onmessage=e=>{
    if(s!==market||e.data==='PONG')return;
    const at=now();
    try{
      const data=JSON.parse(e.data);
      for(const x of Array.isArray(data)?data:[data]){releases.read(book,x,at);if(book.blocked)closeRest('quarantine');else print(x,at)}
      marketRx=book.last;rxLag=book.age(at);
      relay?.push(book,e.data,at);
    }catch(err){disconnectBook(failure(err))}
  };
  s.onclose=s.onerror=()=>{if(s===market)disconnectBook('book_disconnect')};
}
async function load(start){
  loading=true;lookup=now()+3500;
  try{
    const slug='btc-updown-5m-'+start;
    const e=await json('https://gamma-api.polymarket.com/events/slug/'+slug),m=e.markets.find(v=>v.slug===slug);
    const tokens=m.positionIds??JSON.parse(m.clobTokenIds),rate=m.feeSchedule.rate,min=Number(m.orderMinSize);
    if(m.closed||!m.acceptingOrders||JSON.parse(m.outcomes).join(',')!=='Up,Down'||tokens.length!==2||
       !tokens.every(t=>typeof t==='string'&&/^\d+$/.test(t))||tokens[0]===tokens[1]||!/^0x[0-9a-f]{64}$/i.test(m.conditionId)||
       m.feeSchedule.takerOnly===false||m.feeSchedule.exponent!==1||!Number.isFinite(rate)||rate<0||rate>.1||!Number.isFinite(min)||min<=0)throw Error('metadata');
    if(start===windowAt(now()))meta={start,condition:m.conditionId,tokens,rate,min};
  }catch{fault('metadata')}finally{loading=false}
}
async function settle(){
  const ids=[...new Set([...Object.keys(opening.pending),...rows.filter(r=>!r.payouts&&now()>(r.start+300)*1000).map(r=>r.condition)])];
  if(!ids.length)return;
  resolving=true;
  try{
    for(let i=0;i<ids.length;i+=20){
      const batch=ids.slice(i,i+20);
      const request=ids=>json('https://data-api.polymarket.com/v2/resolutions?condition='+ids.join(','));
      let data=await request(batch);
      if(batch.length===1&&data.data.some(r=>r.status==='resolved'&&!payout(r,batch))){
        const row=rows.find(r=>r.condition===batch[0])??opening.pending[batch[0]];
        if(now()>(row.start+360)*1000){
          const slug='btc-updown-5m-'+(row.start-300);
          const previous=await json('https://gamma-api.polymarket.com/events/slug/'+slug);
          const other=previous.markets.find(v=>v.slug===slug)?.conditionId;
          if(/^0x[0-9a-f]{64}$/i.test(other)&&other!==batch[0]){
            data=await request([batch[0],other]);
            state.groupChecks=(state.groupChecks??0)+1;
          }
        }
      }
      for(const r of data.data){
        const p=payout(r,batch);
        if(!p)continue;
        const settledAt=now();
        const batchRows=rows.filter(row=>!row.payouts&&row.condition===r.condition_id);
        if(!batchRows.length&&!opening.pending[r.condition_id])continue;
        db.exec('BEGIN IMMEDIATE');
        for(const row of batchRows){
          row.payouts=p;row.settledMs=settledAt;write(row);dirty=true;
        }
        reserves.resolve(r.condition_id,p,settledAt)
        save()
        db.exec('COMMIT');
      }
    }
  }catch(err){if(db.isTransaction){db.exec('ROLLBACK');throw err}fault('settlement')}finally{resolving=false}
}
function report(t){
  if(dirty){
    summary=summarize();
    dirty=false;
  }
  try{oracle=health(t)}catch{oracle={readable:false}}
  const status={common:{start:opening.start,after:revision},fastLag,rxAt:marketRx,rxLag,subscribers:relay?.count(),pricing:'nex-event-v1',releases:releases.counts,nex:book?.health()??null,fastRx,oracle,anchor,lateCount:rows.filter(r=>r.model==='extra').length,paper:true,time:t,started:state.started,ends:null,market:meta?.start,
   rate:meta?.rate,ready:book?.ready(t)??false,age:book?.age(t),session,spotRx,
   spotLag:spotRx&&closes.length?spotRx-closes.at(-1).t:null,changes:book?.changes,
   blocked:book?.blocked??null,quarantines:book?.broken,recoveries:book?.recovered??0,
   rows:rows.length,skips:state.skips,faults:state.faults,summary}
  store('status',status)
  const {summary:_,...heartbeat}=status
  channel.broadcast(heartbeat,revision,{fast:clocks.fast.splice(0),candle:clocks.candle.splice(0)})
  save();
}
function tick(){
  const t=now(),start=windowAt(t);
  if(active.size)closeRest('timeout');
  if(t>resolution&&!resolving){resolution=t+20000;void settle()}
  {
    session.samples++;if(book?.ready(t))session.readySamples++;
    if(meta&&meta.start!==start){disconnectBook();meta=null}
    if(!meta&&!loading&&t>=lookup)void load(start);
    if(meta&&!market&&t>=marketNext)connectMarket();
    if(!fast&&t>=fastNext)connectFast();
    if(fast&&t-fastRx>10000){const old=fast;fast=null;old.close();fault('fast_stale')}
    if(!spot&&t>=binanceNext)connectSpot();
    if(spot&&t-(spotRx||binanceOpened)>10000)disconnectSpot('spot_stale');
    // A connected socket can still deliver obsolete quotes for seconds.
    if (book?.staleSince && t - book.staleSince > 1500 && t >= nextResync && book.age(t) > maxAge) {
      nextResync = t + 8000 + Math.floor(Math.random()*2000);
      disconnectBook('nex_backlog');
    }
    if(market&&t-(marketRx||marketOpened)>12000)disconnectBook('book_idle');

    if(book?.blocked&&t-book.blocked>3000)disconnectBook('resync_timeout');
    if(t>pulse&&market?.readyState===1){pulse=t+8000;market.send('PING')}
  }
  if(t>statusTime&&(t>statusTime+2000||!rows.length||t-rows.at(-1).at>850)){statusTime=t+5000;report(t)}
}
process.on('SIGTERM',()=>{releases.cancel(now(),'shutdown');closeRest('shutdown');save();report(now());channel.close();process.exit(0)});
tick();setInterval(tick,250);



