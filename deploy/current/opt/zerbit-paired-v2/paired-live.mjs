import {upgradeBooks,counters} from '../pulse-book/engine.mjs'
const ActiveBooks=upgradeBooks(Books)
import {follow} from './public-feed.mjs';
import {failure} from './nex-book.mjs';
// Public data only. No signing, wallet access or order endpoints.
import fs from 'node:fs';
import {intent,probe,qualify,stats,maxAge,guarded,firstOnly,payout} from './paired-core.mjs';
import {Books,candle} from './paired-feed.mjs';
const entryPolicy='one-entry-21.2';
const dir=process.env.STATE_DIRECTORY;
if(!dir)throw Error('Missing state directory');
const now=Date.now,windowAt=t=>Math.floor(t/300000)*300;
function store(name,value){
  const file=dir+'/'+name+'.json';
  fs.writeFileSync(file+'.tmp',JSON.stringify(value)+'\n',{mode:0o600,flush:true});
  fs.renameSync(file+'.tmp',file);
}
const file=dir+'/experiment.json';
const state=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):
  {paper:true,version:2,started:now(),ends:now()+48*3600000,rows:[],skips:{},faults:{}};
if(!state.paper||state.version!==2||!Array.isArray(state.rows))throw Error('state version');
if(process.argv.includes('--continuous'))state.ends=null;
const rows=state.rows,save=()=>store('experiment',state);
for(const row of rows)if(!row.lag750)row.lag750={reason:'restart'};
save();
let spot,market,meta,book,loading=false,resolving=false,lookup=0,resolution=0,statusTime=0;
let pulse=0,binanceNext=0,marketNext=0,spotRx=0,marketRx=0,binanceOpened=0,marketOpened=0;
const session={valid:0,late:0,gaps:0,readySamples:0,samples:0};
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
function mark(row,key){
  if(!row[key]?.fill)return;
  for(const ms of [1000,5000])setTimeout(()=>{
    const t=now(),b=book?.books[row.side],valid=meta?.start===row.start&&book?.ready(t);
    const mid=valid?(b.bid+b.ask)/2:null;
    (row[key].marks??={})[ms]={ms:t-row[key].at,mid,delta:valid?mid-row[key].fill.price:null};
    save();
  },ms);
}
function reject(reason,info){
  inc(state.skips,reason);
  fs.appendFileSync(dir+'/skips.jsonl',JSON.stringify({...info,reason})+'\n',{mode:0o600});
}
function decide({t,move},at){
  const start=windowAt(at),sec=t/1000-start,side=move>0?0:1;
  if((state.ends!=null&&at>=state.ends)||!qualify(sec,move,[]))return;
  // One decision per market. A missed 750 ms order consumes the slot.
  // Read the persisted row so the comparison survives a restart.
  const info={start,sec,side,at,move,spotLag:at-t,age:book?.age(at)??null};
  if(rows.some(r=>r.start===start))return reject('single_entry',info);
  const levels=meta?.start===start?book?.levels(side,at):null;
  if(!levels)return reject('no_fresh_book',info);
  const order=intent(levels);
  if(!order)return reject('price_band',{...info,ask:levels[0][0]});
  const {rate,min,condition}=meta;
  const sourceBook=book, initialBreaks=book.broken;
  // Keep the original depth gate. Only the delayed evaluation can book a fill.
  const quote=probe(levels,order,rate,min);
  if(!quote.fill)return reject('depth',{...info,ask:quote.ask});
  const k='lag750';
  if(Math.min(stats(rows,k).available,stats(guarded(rows,k),k).available,stats(firstOnly(rows,k),k).available)<5.5)return reject('cash',info);
  const row={...info,entryPolicy,order,rate,condition,decisionAsk:quote.ask};
  rows.push(row);
  function delayed(){
    const stamp=now(),ms=stamp-at;
    if(ms<750)return setTimeout(delayed,750-ms);
    const later=book===sourceBook&&book?.broken===initialBreaks&&windowAt(stamp)===start&&meta?.condition===condition?book?.levels(side,stamp):null;
    row.lag750={at:stamp,ms,age:book?.age(stamp)??null,...(ms>850?{reason:'timer_late'}:probe(later,order,rate,min))};
    save();mark(row,'lag750');
    console.log('paper pair',start,sec,quote.ask,row.lag750.fill?.price??row.lag750.reason);
  }
  setTimeout(delayed,Math.max(0,at+750-now()));save();
}
function disconnectSpot(reason){
  const old=spot;spot=null;closes.length=0;binanceNext=now()+1800;old?.close();fault(reason);
}
function disconnectBook(reason){
  const old=market;market=null;book=null;marketNext=now()+1300;old?.close();if(reason)fault(reason);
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
    if(move)decide(move,at);
  };
  s.onclose=s.onerror=()=>{if(s===spot)disconnectSpot('spot_disconnect')};
}
let nextResync=0;
function connectMarket(){
  const s=market=follow(meta,'wss://ws-subscriptions-clob.polymarket.com/ws/market');
  book=new ActiveBooks(meta,maxAge);marketOpened=now();marketRx=0;
  s.onopen=()=>{if(s===market)s.send(JSON.stringify({type:'market',assets_ids:meta.tokens,custom_feature_enabled:true}))};
  s.onmessage=e=>{
    if(s!==market||e.data==='PONG')return;
    const at=now();
    try{
      if(!book.ingest?.(e.data,at)){
        const data=JSON.parse(e.data);
        for(const x of Array.isArray(data)?data:[data])book.read(x,at);
      }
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
        for(const row of rows)if(!row.payouts&&row.condition===r.condition_id){row.payouts=p;row.settledMs=now()}
        save();
      }
    }
  }catch{fault('settlement')}finally{resolving=false}
}
function report(t){
  const p={entryPolicy,maxEntries:1,native:{...counters},paper:true,transport:market?.source,nex:book?.health()??null,time:t,ends:state.ends,market:meta?.start,rate:meta?.rate,age:book?.age(t),ready:book?.ready(t)??false,
    session,spotClose:closes.at(-1),spotRx,spotLag:spotRx&&closes.length?spotRx-closes.at(-1).t:null,changes:book?.changes,
    blocked:book?.blocked??null,quarantines:book?.broken,recoveries:book?.recovered??0,
    pairs:rows.length,activeDelays:[750],lag750:stats(rows,'lag750'),skips:state.skips,faults:state.faults,
    guarded750:stats(guarded(rows,'lag750'),'lag750'),
    first750:stats(firstOnly(rows,'lag750'),'lag750'),
    delayed:rows.reduce((a,r)=>{inc(a,r.lag750?.reason??(r.lag750?'fill':'pending'));return a},{}),maxAge};
  store('status',p);
}
function tick(){
  const t=now(),start=windowAt(t);
  if(t>resolution&&!resolving){resolution=t+20000;void settle()}
  if(state.ends!=null&&t>=state.ends+6500){
    if(spot){const s=spot;spot=null;s.close()}
    if(market)disconnectBook();
    if(rows.every(r=>r.payouts)){save();report(t);process.exit(0)}
  }else{
    session.samples++;if(book?.ready(t))session.readySamples++;
    if(meta&&meta.start!==start){disconnectBook();meta=null}
    if(!meta&&!loading&&t>=lookup)void load(start);
    if(meta&&!market&&t>=marketNext)connectMarket();
    if(!spot&&t>=binanceNext)connectSpot();
    if(spot&&t-(spotRx||binanceOpened)>10000)disconnectSpot('spot_stale');
    if(book?.staleSince&&t-book.staleSince>1500&&t>=nextResync&&book.age(t)>maxAge){
      nextResync=t+8000+Math.floor(Math.random()*2000);
      disconnectBook('nex_backlog');
    }
    if(market&&t-(marketRx||marketOpened)>12000)disconnectBook('book_idle');
    if(book?.blocked&&t-book.blocked>3000)disconnectBook('resync_timeout');
    if(t>pulse&&market?.readyState===1){pulse=t+8000;market.send('PING')}
  }
  if(t>statusTime){statusTime=t+5000;report(t)}
}
process.on('SIGTERM',()=>{save();report(now());process.exit(0)});
tick();setInterval(tick,250);
