import {follow} from './public-feed.mjs';
// Public data only. No signing, wallet access or order endpoints.
import fs from 'node:fs';
import {intent,probe,qualify,stats,maxAge,guarded,firstOnly,payout} from './paired-core.mjs';
import {Books,candle} from './replica-feed.mjs';
import {failure,Retry,remainder} from './nex-book.mjs';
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
import {signal,take,passive} from './replica-rules.mjs';
const db=new DatabaseSync(dir+'/paper.sqlite');
db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS meta(id INTEGER PRIMARY KEY,data TEXT); CREATE TABLE IF NOT EXISTS samples(id TEXT PRIMARY KEY,data TEXT)');
const state=JSON.parse(db.prepare('SELECT data FROM meta WHERE id=1').get()?.data??'null')??
 {paper:true,version:4,started:now(),ends:now()+48*3600000,skips:{},faults:{}};
if(!state.paper||state.version!==4)throw Error('wrong ledger');
const put=db.prepare('INSERT OR REPLACE INTO samples(id,data) VALUES(?,?)');
const metaPut=db.prepare('INSERT OR REPLACE INTO meta VALUES(1,?)');
const write=r=>put.run([r.start,r.sec,r.leg].join(':'),JSON.stringify(r));
const save=()=>metaPut.run(JSON.stringify(state));
const rows=db.prepare('SELECT data FROM samples').all().map(r=>JSON.parse(r.data)).sort((a,b)=>a.at-b.at);
for(const r of rows){
 if(r.leg==='late'){for(const v of Object.keys(r))if(r[v]?.pending){r[v]={reason:'restart'};write(r)}}
 if(!r.trade||r.trade.resting){
   r.trade??={reason:'restart'};r.trade.resting=false;r.trade.interrupted=true;write(r);
 }
}
save();
let resting=null,seen=new Set(),dirty=true,summary;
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
function closeRest(reason){
 if(!resting)return;
 resting.trade.resting=false;resting.trade.endReason=reason;
 write(resting);resting=null;seen.clear();
}
function print(x,at){
 if(!resting||!book.synced(at)||x.event_type!=='last_trade_price'||x.market!==resting.condition||+x.timestamp>at||at>resting.trade.until+1000)return;
 if(passive(resting.trade,x,meta.tokens[resting.side],seen)){
   write(resting);dirty=true;
   if(Math.round((50-resting.trade.fill.qty)*1e6)<10000)closeRest(resting.trade.fill.qty>=50?'full':'dust');
 }
}
import {pick,lateFill} from './late-rules.mjs'
import {health,oracleDecision} from './gravia-gate.mjs'
let anchor=state.anchor,oracle={}
function lateLevels(side,at){
 return book?.levels(side,at,true)??null
}
const variants=['base','plain5','plain6','gravia5','gravia6']
function ledger(v){
 return rows.filter(r=>r.leg!=='late'||r[v]).map(r=>r.leg==='late'?{...r,trade:r[v]}:r)
}
function funds(v){
 const a=ledger(v)
 return stats(a,'trade').available-rows.filter(r=>r[v]?.pending).length*6.61-a.reduce((s,r)=>s+(!r.trade?r.reserve:r.trade.resting?(50-(r.trade.fill?.qty??0))*.46:0),0)
}
function late(t,at){
 const start=windowAt(at),sec=t/1000-start
 if(meta?.start!==start||anchor?.start!==start)return
 const a=pick(sec,closes.at(-1)?.c,closes.at(-6)?.c,anchor.c)
 if(!a||rows.some(r=>r.start===start&&(r.leg==='late'||(r.sec===sec&&r.side===a.side))))return
 const {side}=a,{rate,min,condition}=meta,levels=lateLevels(side,at)
 if(!levels||!lateFill(levels,5,rate,min).fill)return
 const row={...a,start,sec,at,leg:'late',rate,condition,ask:levels[0][0],trade:{reason:'shadow'},spotLag:at-t}
 for(const d of [5,6]){
  const pre=lateFill(levels,d,rate,min)
  if(!pre.fill)continue
  let gate='unavailable'
  try{gate=oracleDecision(row,pre.fill)}catch{fault('twap')}
  row['gate'+d]=gate
  for(const v of ['plain'+d,'gravia'+d]){
   if(v.startsWith('gravia')&&gate!=='pass')continue
   if(funds(v)>=d*(1+rate)+.00001)row[v]={pending:true}
  }
 }
 row.pricing='nex-event-v1'
 rows.push(row);write(row)
 releases.add(book,side,at,175,true,({at:stamp,observedAt,levels:later,reason,age,seq})=>{
  for(const v of variants)if(row[v]?.pending)row[v]={at:stamp,ms:stamp-at,observedAt,age,seq,...(reason?{reason}:lateFill(later,+v.at(-1),rate,min))}
  write(row);dirty=true
 })
}
function decide({t},at){
 const start=windowAt(at),sec=t/1000-start;
 if(meta?.start!==start||windowAt(t)!==start)return;
 for(const leg of ['big','small']){
  const prior=rows.filter(r=>r.start===start&&r.leg===leg).map(r=>r.sec);
  const a=signal(leg,sec,closes,prior);
  if(!a)continue;
  const {side,move,cap}=a,{rate,min,condition}=meta;
  const levels=book?.levels(side,at);
  if(!levels){inc(state.skips,'book');continue}
  if(levels[0][0]>cap){inc(state.skips,'price');continue}
  const big=leg==='big',order=big?{shares:50,maxPrice:cap}:{dollars:5,maxPrice:cap};
  // const reserve=rows.reduce((v,r)=>v+(!r.trade?r.reserve:r.trade.resting?(50-(r.trade.fill?.qty??0))*.46:0),0);
  const row={start,sec,at,leg,side,condition,move,order,rate,spotLag:at-t,ask:levels[0][0],reserve:(big?23:5)*(1+rate)+.00001};
  if(variants.some(v=>funds(v)<row.reserve)){inc(state.skips,'cash');continue}
  row.pricing='nex-event-v1'
  rows.push(row);write(row);
  releases.add(book,side,at,175,false,({at:stamp,observedAt,levels:later,reason,age,seq})=>{
   const tr=row.trade={at:stamp,ms:stamp-at,observedAt,age,seq};
   if(reason)tr.reason=reason;
   else if(!big)Object.assign(tr,probe(later,order,rate,min));
   else{
     tr.fill=take(later,rate);tr.takerQty=tr.fill?.qty??0;
     if(remainder(tr.takerQty,min)){resting=row;tr.resting=true;tr.until=stamp+3000}
     else if(tr.takerQty<50)tr.endReason='below_minimum';
   }
   write(row);dirty=true;
  });
 }
}
function disconnectSpot(reason){
  const old=spot;spot=null;closes.length=0;binanceNext=now()+1800;old?.close();fault(reason);
}
function disconnectBook(reason){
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
    if(move){decide(move,at);late(end,at)}
    if(end&&end!==last)fs.appendFileSync(dir+'/timing.csv',[end,at,at-end,book?.age(at)??'',book?.ready(at)?1:0].join(',')+'\n');
  };
  s.onclose=s.onerror=()=>{if(s===spot)disconnectSpot('spot_disconnect')};
}
let nextResync = 0;
function connectMarket(){
  const s=market=follow(meta,'wss://ws-subscriptions-clob.polymarket.com/ws/market');
  book=new Books(meta,maxAge);marketOpened=now();marketRx=0;
  s.onopen=()=>{if(s===market)s.send(JSON.stringify({type:'market',assets_ids:meta.tokens,custom_feature_enabled:true}))};
  s.onmessage=e=>{
    if(s!==market||e.data==='PONG')return;
    const at=now();
    try{
      const data=JSON.parse(e.data);
      for(const x of Array.isArray(data)?data:[data]){releases.read(book,x,at);if(book.blocked)closeRest('quarantine');else print(x,at)}
      marketRx=book.last;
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
  const ids=[...new Set(rows.filter(r=>!r.payouts&&now()>(r.start+300)*1000).map(r=>r.condition))];
  if(!ids.length)return;
  resolving=true;
  try{
    for(let i=0;i<ids.length;i+=20){
      const batch=ids.slice(i,i+20);
      const request=ids=>json('https://data-api.polymarket.com/v2/resolutions?condition='+ids.join(','));
      let data=await request(batch);
      if(batch.length===1&&data.data.some(r=>r.status==='resolved'&&!payout(r,batch))){
        const row=rows.find(r=>r.condition===batch[0]);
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
        if(!batchRows.length)continue;
        db.exec('BEGIN IMMEDIATE');
        for(const row of batchRows){
          row.payouts=p;row.settledMs=settledAt;write(row);dirty=true;
        }
        db.exec('COMMIT');
        save();
      }
    }
  }catch(err){if(db.isTransaction){db.exec('ROLLBACK');throw err}fault('settlement')}finally{resolving=false}
}
function report(t){
  if(dirty){
    summary=Object.fromEntries(variants.map(v=>[v,stats(ledger(v),'trade')]));
    dirty=false;
  }
  try{oracle=health(t)}catch{oracle={readable:false}};store('status',{transport:market?.source,pricing:'nex-event-v1',releases:releases.counts,nex:book?.health()??null,oracle,anchor,lateCount:rows.filter(r=>r.leg==='late').length,paper:true,time:t,started:state.started,ends:null,market:meta?.start,
   rate:meta?.rate,ready:book?.ready(t)??false,age:book?.age(t),session,spotRx,
   spotLag:spotRx&&closes.length?spotRx-closes.at(-1).t:null,changes:book?.changes,
   blocked:book?.blocked??null,quarantines:book?.broken,recoveries:book?.recovered??0,
   rows:rows.length,skips:state.skips,faults:state.faults,summary});
  save();
}
function tick(){
  const t=now(),start=windowAt(t);
  if(resting&&t>resting.trade.until+1000)closeRest('timeout');
  if(t>resolution&&!resolving){resolution=t+20000;void settle()}
  {
    session.samples++;if(book?.ready(t))session.readySamples++;
    if(meta&&meta.start!==start){disconnectBook();meta=null}
    if(!meta&&!loading&&t>=lookup)void load(start);
    if(meta&&!market&&t>=marketNext)connectMarket();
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
  if(t>statusTime&&(!rows.length||t-rows.at(-1).at>850)){statusTime=t+5000;report(t)}
}
process.on('SIGTERM',()=>{releases.cancel(now(),'shutdown');closeRest('shutdown');save();report(now());process.exit(0)});
tick();setInterval(tick,250);
