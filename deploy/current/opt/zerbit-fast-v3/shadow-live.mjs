import {failure} from './nex-book.mjs';
import {follow} from './public-feed.mjs';
import {TradeWindow} from './trade-window.mjs';
// Public data only. No signing, wallet access or order endpoints.
import fs from 'node:fs';
import {intent,probe,qualify,stats,maxAge,guarded,firstOnly,payout} from './paired-core.mjs';
import {Books,candle} from './paired-feed.mjs';
const dir=process.env.STATE_DIRECTORY;
if(!dir)throw Error('Missing state directory');
const now=Date.now,windowAt=t=>Math.floor(t/300000)*300;
function store(name,value){
  const file=dir+'/'+name+'.json';
  fs.writeFileSync(file+'.tmp',JSON.stringify(value)+'\n',{mode:0o600,flush:true});
  fs.renameSync(file+'.tmp',file);
}
import {DatabaseSync} from 'node:sqlite';
import {lags,legs,plan,select,summarize} from './shadow-rules.mjs';
const db=new DatabaseSync(dir+'/paper.sqlite');
db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS meta(id INTEGER PRIMARY KEY,data TEXT); CREATE TABLE IF NOT EXISTS samples(id TEXT PRIMARY KEY,data TEXT)');
const state=JSON.parse(db.prepare('SELECT data FROM meta WHERE id=1').get()?.data??'null')??
 {paper:true,version:3,started:now(),ends:now()+24*3600000,skips:{},faults:{}};
if(!state.paper||state.version!==3)throw Error('wrong ledger');
const put=db.prepare('INSERT OR REPLACE INTO samples(id,data) VALUES(?,?)');
const metaPut=db.prepare('INSERT OR REPLACE INTO meta VALUES(1,?)');
const write=r=>put.run(r.start+':'+r.sec,JSON.stringify(r));
const save=()=>metaPut.run(JSON.stringify(state));
const rows=db.prepare('SELECT data FROM samples').all().map(r=>JSON.parse(r.data)).sort((a,b)=>a.at-b.at);
const balances={early:{},late:{}},currentSignals=new Map();
function track(r){
  const id=r.start+':'+r.leg;
  if(!currentSignals.has(id))currentSignals.set(id,[]);
  currentSignals.get(id).push(r.sec);
}
for(const row of rows){
 let incomplete=false;
 for(const lag of lags)if(!row[lag]){row[lag]={reason:'restart'};incomplete=true}
 if(incomplete)write(row);
 track(row);
}
for(const leg of legs)for(const k of lags)balances[leg][k]=stats(rows.filter(r=>r.leg===leg),k).available;
const recordFill=(row,key)=>{if(row[key].fill)balances[row.leg][key]-=row[key].fill.cost};
save();
let dirty=true,summary;
let spot,market,meta,book,loading=false,resolving=false,lookup=0,resolution=0,statusTime=0;
let pulse=0,binanceNext=0,marketNext=0,spotRx=0,marketRx=0,binanceOpened=0,marketOpened=0;
const session={valid:0,late:0,gaps:0,readySamples:0,samples:0};
let closes=[];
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
function mark(row,key){
  if(!row[key]?.fill)return;
  for(const ms of [1000,5000])setTimeout(()=>{
    const t=now(),b=book?.books[row.side],valid=meta?.start===row.start&&book?.ready(t);
    const mid=valid?(b.bid+b.ask)/2:null;
    (row[key].marks??={})[ms]={ms:t-row[key].at,mid,delta:valid?mid-row[key].fill.price:null};
    write(row);
  },ms);
}
const recentReject=new Map();
function reject(reason,info){
  const key=info.leg+reason+info.side;
  if(info.at-(recentReject.get(key)??0)<1000)return;
  recentReject.set(key,info.at);
  inc(state.skips,reason);
  fs.appendFileSync(dir+'/skips.jsonl',JSON.stringify({...info,reason})+'\n',{mode:0o600});
}
function decide({t,move},at,started){
  const decisionBook=book, initialBreaks=book?.broken;
  const start=windowAt(at),sec=t/1000-start,side=move>0?0:1,leg=select(sec,move);
  if(!leg)return;
  const prior=currentSignals.get(start+':'+leg)??[];
  const info={start,sec,side,leg,at,move,tradeId:closes[6].id,tradeTime:t,spotLag:at-t,age:book?.age(at)??null};
  const levels=meta?.start===start?book?.levels(side,at):null;
  const {order,instant,reason}=plan(leg,sec,prior,levels,meta?.rate,meta?.min);
  if(reason)return reject(reason,{...info,ask:levels?.[0]?.[0]});
  const {rate,min,condition}=meta;
  const cashFloor=leg==='early'?50*.46*(1+rate*.54)+.00001:5*(1+rate)+.00001;
  if(stats(rows,175).available<cashFloor||lags.some(k=>balances[leg][k]<cashFloor))return reject('cash',info);
  const depth=map=>[...map.values()].reduce((s,q)=>s+q,0);
  const top=(map,sign)=>[...map].sort((a,b)=>sign*(a[0]-b[0])).slice(0,3);
  const b=book.books[side],bid=top(b.BUY,-1),ask=top(b.SELL,1);
  const buys=depth(new Map(bid)),sells=depth(new Map(ask));
  const row={...info,order,rate,condition,bid,ask,imbalance:(buys-sells)/(buys+sells),0:{...instant,at,age:info.age,ms:0}};
  rows.push(row);track(row);recordFill(row,0);dirty=true;
  function delayed(lag){
    const stamp=now(),ms=Math.floor(performance.now()-started);
    if(ms<lag)return setTimeout(delayed,lag-ms,lag);
    const later=book===decisionBook&&book?.broken===initialBreaks&&meta?.condition===condition&&windowAt(stamp)===start?book?.levels(side,stamp):null;
    row[lag]={at:stamp,ms,age:book?.age(stamp)??null,...(ms>lag+25?{reason:'timer_late'}:probe(later,order,rate,min))};
    recordFill(row,lag);write(row);dirty=true;
    if(lag===175||lag===750)mark(row,lag);
  }
  for(const lag of lags)if(lag)setTimeout(delayed,Math.max(0,at+lag-now()),lag);
  write(row);mark(row,0);
}
function disconnectSpot(reason){
  const old=spot;spot=null;closes.length=0;binanceNext=now()+1800;old?.close();fault(reason);
}
function disconnectBook(reason){
  const old=market;market=null;book=null;marketNext=now()+1300;old?.close();if(reason)fault(reason);
}
function connectSpot(){
  const s=spot=new WebSocket('wss://stream.binance.com:443/ws/btcusdt@trade');
  const rolling=new TradeWindow();
  binanceOpened=now();spotRx=0;
  let lastSecond=-1;
  s.onmessage=e=>{
    if(s!==spot)return;
    const started=performance.now(),at=now();
    let z;
    try{z=JSON.parse(e.data)}catch{return disconnectSpot('spot_parse')}
    const tick=rolling.push(z,at);
    if(!tick)return;
    const {t,c,id,gap}=tick;
    if(gap)session.gaps++;
    spotRx=at;
    closes=tick.closes;
    if(at<t||at-t>maxAge){session.late++;return}
    session.valid++;
    const sec=Math.floor(t/1000);
    if(sec!==lastSecond){
      lastSecond=sec;
      fs.appendFileSync(dir+'/timing.csv',[t,at,at-t,id].join(',')+'\n');
    }
    if(!closes[0]||windowAt(at)!==windowAt(t))return;
    decide({t,move:1e4*(c/closes[3].c-1)},at,started);
  };
  s.onclose=s.onerror=()=>{if(s===spot)disconnectSpot('spot_disconnect')};
}
let rxLag=null;
let nextResync = 0;
function connectMarket(){
  rxLag=null;
  const s=market=follow(meta,'wss://ws-subscriptions-clob.polymarket.com/ws/market');
  book=new Books(meta,maxAge);marketOpened=now();marketRx=0;
  s.onopen=()=>{if(s===market)s.send(JSON.stringify({type:'market',assets_ids:meta.tokens,custom_feature_enabled:true}))};
  s.onmessage=e=>{
    if(s!==market||e.data==='PONG')return;
    const at=now();
    try{
      const data=JSON.parse(e.data);
      for(const x of Array.isArray(data)?data:[data])book.read(x,at);
      marketRx=book.last;
      if(book.books.every(Boolean))rxLag=at-Math.min(...book.books.map(b=>b.t));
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
       m.feeSchedule.exponent!==1||!Number.isFinite(rate)||rate<0||rate>.1||!Number.isFinite(min)||min<=0)throw Error('metadata');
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
          for(const k of lags)if(row[k].fill)balances[row.leg][k]+=row[k].fill.qty*p[row.side]/1e6;
        }
        db.exec('COMMIT');
        save();
      }
    }
  }catch(err){if(db.isTransaction){db.exec('ROLLBACK');throw err}fault('settlement')}finally{resolving=false}
}
function report(t){
  if(dirty){
    summary=summarize(rows);summary.combined175=stats(rows,175);
    for(const leg of legs)for(const k of lags)if(Math.abs(summary[leg][k].available-balances[leg][k])>.00001)throw Error('ledger mismatch');
    dirty=false;
  }
  store('status',{transport:market?.source,rxLag,rxAt:marketRx,nex:book?.health()??null,source:'btcusdt@trade',paper:true,time:t,started:state.started,ends:null,market:meta?.start,
   rate:meta?.rate,ready:book?.ready(t)??false,age:book?.age(t),session,spotRx,
   spotLag:spotRx&&closes.length?spotRx-closes.at(-1).t:null,changes:book?.changes,
   blocked:book?.blocked??null,quarantines:book?.broken,recoveries:book?.recovered??0,
   rows:rows.length,skips:state.skips,faults:state.faults,summary});
  save();
}
function tick(){
  const t=now(),start=windowAt(t);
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
process.on('SIGTERM',()=>{save();report(now());process.exit(0)});
tick();setInterval(tick,250);
