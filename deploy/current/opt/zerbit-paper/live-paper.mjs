import {upgradeBooks,counters} from '../pulse-book/engine.mjs'
const ActiveBooks=upgradeBooks(Books)
import {follow} from './public-feed.mjs';
import {Books,Retry,failure} from './nex-book.mjs';
const retry=new Retry();
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {bankroll,reader,paperPolicy,chooseIntent,makerIntent,sweep} from './strategy.mjs';

const argv=process.argv.slice(2);
const arg=(name,fallback)=>argv.includes(name)?argv[argv.indexOf(name)+1]:fallback;
const dir=path.resolve(arg('--state-dir',process.env.STATE_DIRECTORY??'paper-state'));
const duration=Number(arg('--seconds',14*24*3600));
assert(Number.isSafeInteger(duration)&&duration>=20&&duration<=31*86400);
fs.mkdirSync(dir,{recursive:true});
const mode='paper_only';
const version='cheap-bounce-15-v1+maker';
const ledgerPath=path.join(dir,'wallet.json');
const statusPath=path.join(dir,'status.json');
const journalPath=path.join(dir,'journal.jsonl');
const policy={...paperPolicy};
const feeds={
  market:'wss://ws-subscriptions-clob.polymarket.com/ws/market',
  spot:'wss://stream.binance.com:443/ws/btcusdt@kline_1s',
};
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const utc=ms=>new Date(ms).toISOString();
const micro=x=>Math.round(x*1e6);
const unmicro=x=>x/1e6;
const now=Date.now;
const persist=(file,value)=>{const tmp=file+'.next';fs.writeFileSync(tmp,JSON.stringify(value,null,2)+'\n',{mode:0o600});fs.renameSync(tmp,file);};
function emit(type,data={}){
  const row={time:utc(now()),type,...data};
  fs.appendFileSync(journalPath,JSON.stringify(row)+'\n',{mode:0o600});
  if(['started','book_ready','settled','fill','completed','feed_error'].includes(type))console.log(JSON.stringify(row));
}
const wallet=fs.existsSync(ledgerPath)?JSON.parse(fs.readFileSync(ledgerPath,'utf8')):{mode,version,startCash:micro(bankroll),cash:micro(bankroll),
  realized:0,peak:micro(bankroll),drawdown:0,fees:0,spend:0,fillCount:0,marketsSettled:0,wins:0,attempts:0,kindFills:{},positions:{},
  startedAt:now(),endsAt:now()+duration*1000,lastMarket:null,serial:0,phase:'collecting'};
wallet.endsAt=Infinity;
wallet.phase='collecting';
assert(wallet.mode===mode&&wallet.version===version&&wallet.startCash===micro(bankroll),'Unexpected wallet schema');
function reconcile(){
  const committed=Object.values(wallet.positions).reduce((s,p)=>s+p.cost,0);
  assert.equal(wallet.cash+committed,wallet.startCash+wallet.realized);
}
reconcile();persist(ledgerPath,wallet);

const spot={first:Math.floor(now()/1000)-900,x:new Float64Array(3600).fill(NaN),rx:new Float64Array(3600).fill(Infinity)};
const spotReader=reader(spot);
let lastSpot=0,spotSocket,spotOpening=false,lastSeedAttempt=0;
let current=null,bookSocket,shuttingDown=false,refreshing=false,resolving=false,lastResolve=0,nextLookup=0,lastStatus=0,lastHeartbeat=0;
let lastBookFrame=0;
let observedFrames=0,observedBooks=0,seenMarkets=0;

const json=async url=>{
  const r=await fetch(url,{headers:{'user-agent':'Polymarket virtual BTC replay / public market data'},signal:AbortSignal.timeout(6000)});
  if(!r.ok)throw Error(`HTTP ${r.status} at ${new URL(url).hostname}`);
  return await r.json();
};
function setSpot(second,price,at){
  if(!Number.isInteger(second)||!Number.isFinite(price)||price<=0)return;
  let i=second-spot.first;
  if(i>=3000){
    const shift=i-900;
    spot.x.copyWithin(0,shift);spot.rx.copyWithin(0,shift);
    spot.x.fill(NaN,spot.x.length-shift);spot.rx.fill(Infinity,spot.rx.length-shift);
    spot.first+=shift;i-=shift;
  }
  if(i<0||i>=spot.x.length)return;
  if(at<spot.rx[i]){spot.x[i]=price;spot.rx[i]=at;}
  lastSpot=Math.max(lastSpot,(second+1)*1000);
}
async function seedSpot(){
  if(now()-lastSeedAttempt<12000)return;
  lastSeedAttempt=now();
  try{
    const rows=await json('https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=1s&limit=400');
    const received=now();
    for(const row of rows)if(+row[6]<received)setSpot(Math.floor(+row[0]/1000),+row[4],received);
  }catch(e){emit('feed_error',{feed:'Binance REST',message:e.message});}
}
function startSpot(){
  if(shuttingDown||spotOpening||spotSocket)return;
  const ws=new WebSocket(feeds.spot);spotSocket=ws;spotOpening=true;
  const ttl=setTimeout(()=>{if(ws.readyState!==WebSocket.OPEN)ws.close();},8000);
  ws.onopen=()=>{clearTimeout(ttl);spotOpening=false;};
  ws.onmessage=e=>{
    try {const z=JSON.parse(e.data);if(z.k?.x&&z.k.i==='1s')setSpot(Math.floor(+z.k.t/1000),+z.k.c,Math.max(now(),+z.E,+z.k.T+1));}
    catch(error){emit('feed_error',{feed:'Binance WS',message:error.message});}
  };
  ws.onerror=()=>{};
  ws.onclose=()=>{clearTimeout(ttl);if(spotSocket===ws){spotSocket=null;spotOpening=false;}if(!shuttingDown)setTimeout(startSpot,2200).unref();};
}

function position(m){return wallet.positions[m.condition];}
function getProgress(m){
  const p=position(m);
  return {opened:Boolean(p?.kind.opening||p?.kind.maker),adds:p?.kind.addition??0,lastAdd:p?.lastAdd??-Infinity,position:p?.shares.map(unmicro)??[0,0]};
}
function fill(m,side,kind,q,t,bookSource){
  if(t>=m.endMs||t>=wallet.endsAt||wallet.phase!=='collecting')return false;
  const cost=micro(q.cost),qty=micro(q.qty),fee=micro(q.fee);
  if(cost>wallet.cash||qty<=0)return false;
  const p=position(m)??{start:m.start,slug:m.slug,cost:0,shares:[0,0],kind:{},lastAdd:null};
  p.cost+=cost;p.shares[side]+=qty;p.kind[kind]=(p.kind[kind]??0)+1;
  if(kind==='addition')p.lastAdd=Math.floor((t-m.start*1000)/1000);
  wallet.positions[m.condition]=p;
  wallet.cash-=cost;wallet.fees+=fee;wallet.spend+=cost;wallet.fillCount++;
  wallet.kindFills[kind]=(wallet.kindFills[kind]??0)+1;
  wallet.serial++;
  reconcile();persist(ledgerPath,wallet);
  emit('fill',{seq:wallet.serial,market:m.slug,side:side===0?'Up':'Down',kind,price:q.price,shares:unmicro(qty),cost:unmicro(cost),fee:unmicro(fee),cash:unmicro(wallet.cash),book:bookSource});
  return true;
}
async function settle(){
  if(resolving||now()-lastResolve<12000)return;
  lastResolve=now();
  const ids=Object.keys(wallet.positions).filter(i=>now()>=wallet.positions[i].start*1000+300000);
  if(!ids.length)return;
  resolving=true;
  try{
    for(let i=0;i<ids.length;i+=20){
      const batch=ids.slice(i,i+20);
      const j=await json(`https://data-api.polymarket.com/v2/resolutions?condition=${batch.join(',')}`);
      for(const r of j.data??[]){
        const key=r.condition_id,p=wallet.positions[key];
        if(!p||r.status!=='resolved'||!r.payouts||r.payouts.length!==2||!r.payouts.every(x=>Number.isSafeInteger(x)&&x>=0&&x<=1000000)||r.payouts[0]+r.payouts[1]!==1000000)continue;
        const payout=Math.floor(p.shares[0]*r.payouts[0]/1000000)+Math.floor(p.shares[1]*r.payouts[1]/1000000);
        const pnl=payout-p.cost;
        wallet.cash+=payout;wallet.realized+=pnl;wallet.peak=Math.max(wallet.peak,wallet.startCash+wallet.realized);
        wallet.drawdown=Math.max(wallet.drawdown,wallet.peak-wallet.startCash-wallet.realized);
        wallet.marketsSettled++;wallet.wins+=Number(pnl>0);wallet.serial++;
        delete wallet.positions[key];
        reconcile();persist(ledgerPath,wallet);
        emit('settled',{seq:wallet.serial,market:p.slug,officialPayouts:r.payouts,pnl:unmicro(pnl),cash:unmicro(wallet.cash),realizedPnl:unmicro(wallet.realized)});
      }
    }
  }catch(e){emit('feed_error',{feed:'Polymarket resolutions',message:e.message});}
  finally{resolving=false;}
}

function quote(m){
  if(bookSocket?.readyState!==WebSocket.OPEN||!m.feed?.ready(now()))return null;
  return {book:m.feed.books.map(b=>[b.rx,b.bid,b.BUY.get(b.bid)??0,[...b.SELL].sort((a,b)=>a[0]-b[0])]),
    source:'Polymarket CLOB market WebSocket'};
}
function onTrade(m,o,t){
  const rest=m.rest;
  if(!rest||m.tokens[rest.side]!==o.asset_id||o.side!=='SELL'||+o.price>=rest.price||+o.price<=0)return;
  if(!Number.isSafeInteger(+o.timestamp)||+o.timestamp>t||!(+o.price>0&&+o.price<rest.price&&Number.isFinite(+o.size)&&+o.size>0)||+o.timestamp<rest.liveAt||t>=rest.until||t-+o.timestamp>3500||now()>=wallet.endsAt||!quote(m))return;
  const k=`${o.transaction_hash}|${o.timestamp}|${o.asset_id}|${o.price}|${o.size}`;
  if(rest.trades.has(k))return;
  rest.trades.add(k);
  const qty=Math.min(rest.remaining,+o.size),cost=rest.price*qty;
  if(qty>0&&fill(m,rest.side,'maker',{qty,gross:cost,fee:0,cost,price:rest.price},t,'Polymarket CLOB market WebSocket trade print')){
    rest.remaining-=qty;if(Math.round(rest.remaining*1e6)<10000)m.rest=null;
  }
}
function startBook(m){
  if(shuttingDown||wallet.phase!=='collecting'||current!==m||bookSocket||m.endMs<=now())return;
  const feed=m.feed=new ActiveBooks(m);
  const ws=bookSocket=follow(m,feeds.market),opened=now();
  lastBookFrame=opened;
  const heartbeat=setInterval(()=>{
    if(current!==m||ws!==bookSocket)return clearInterval(heartbeat);
    if(ws.readyState===WebSocket.OPEN)ws.send('PING');
    if(now()-lastBookFrame>14000)reconnect('idle');
  },8000);
  function reconnect(reason){
    clearInterval(heartbeat);
    if(bookSocket!==ws)return;
    const healthy=feed.sequenced>0&&now()-opened>15000;
    bookSocket=null;m.rest=null;m.feed=null;
    ws.close();
    if(shuttingDown||current!==m||wallet.phase!=='collecting')return;
    if(reason)emit('feed_error',{feed:'Polymarket WS',message:reason});
    setTimeout(()=>startBook(m),retry.delay(healthy)).unref();
  }
  ws.onopen=()=>{if(ws===bookSocket)ws.send(JSON.stringify({type:'market',assets_ids:m.tokens,custom_feature_enabled:true}))};
  ws.onmessage=e=>{
    if(current!==m||bookSocket!==ws||e.data==='PONG')return;
    const t=now();
    try {
      const kind=feed.ingest?.(e.data,t);
      if(kind){
        observedFrames++;
        if(kind===2)observedBooks++;
        if(feed.blocked)m.rest=null;
      }else{
        const data=JSON.parse(e.data);
        for(const row of Array.isArray(data)?data:[data]){
          if(row.market!==m.condition)continue;
          observedFrames++;
          feed.read(row,t);
          if(row.event_type==='book')observedBooks++;
          if(feed.blocked)m.rest=null;
          if(row.event_type==='last_trade_price')onTrade(m,row,t);
        }
      }
      lastBookFrame=feed.last||opened;
      if(feed.staleSince&&t-feed.staleSince>1500)reconnect('nex_backlog');
      else if(feed.blocked&&t-feed.blocked>3000)reconnect('resync_timeout');
    }catch(error){reconnect(failure(error))}
  };
  ws.onerror=ws.onclose=()=>reconnect();
}
async function switchMarket(){
  const start=Math.floor(now()/300000)*300;
  if(wallet.phase!=='collecting'||now()>=wallet.endsAt||current?.start===start||refreshing||now()<nextLookup)return;
  refreshing=true;nextLookup=now()+1800;
  try {
    const slug=`btc-updown-5m-${start}`;
    const e=await json(`https://gamma-api.polymarket.com/events/slug/${slug}`);
    if(Math.floor(now()/300000)*300!==start)return;
    const m=e.markets?.find(x=>x.slug===slug);
    if(!m||m.closed||!m.acceptingOrders||!m.feeSchedule||m.feeSchedule.takerOnly===false||m.feeSchedule.exponent!==1)return;
    const tokens=m.positionIds??JSON.parse(m.clobTokenIds);
    const labels=JSON.parse(m.outcomes);
    if(tokens.length!==2||labels.join(',')!=='Up,Down'||!Number.isFinite(m.feeSchedule.rate)||typeof m.conditionId!=='string')return;
    const prior=bookSocket;bookSocket=null;if(prior)prior.close();
    current={start,slug,endMs:(start+300)*1000,condition:m.conditionId,tokens,rate:m.feeSchedule.rate,
      minimumMarketShares:Number(m.orderMinSize??5),feature:spotReader.window(start),feed:null,
      lastAttempt:-Infinity,working:false,rest:null,loggedReady:false,loggedSignal:false};
    seenMarkets++;wallet.lastMarket=slug;
    persist(ledgerPath,wallet);
    emit('market',{market:slug,feeRate:current.rate,source:feeds.market});
    startBook(current);
  }catch(e){emit('feed_error',{feed:'Polymarket event',message:e.message});}
  finally{refreshing=false;}
}

async function consider(m,t){
  const sec=Math.floor((t-m.start*1000)/1000);
  if(m.rest&&t>=m.rest.until)m.rest=null;
  if(sec<policy.first||sec>policy.last||m.working||sec-m.lastAttempt<2||t>=wallet.endsAt)return;
  const live=quote(m);
  if(!live)return;
  if(!m.loggedReady){m.loggedReady=true;emit('book_ready',{market:m.slug,source:live.source,up:live.book[0][3][0][0],down:live.book[1][3][0][0]});}
  if(t-lastSpot>3500){void seedSpot();return;}
  const features=m.feature(t);
  if(!features)return;
  if(!m.loggedSignal){m.loggedSignal=true;emit('signal_ready',{market:m.slug,spotReference:features.ref,moveBps:features.moveBps});}
  const progress=getProgress(m),state={book:live.book,features,sec,rates:m.rate,...progress};
  if(m.rest&&m.rest.remaining<50)return;
  const intent=chooseIntent(state,policy);
  const maker=!intent&&!m.rest&&quote(m)?makerIntent(state,policy):null;
  if(!intent&&!maker)return;
  m.working=true;m.lastAttempt=sec;wallet.attempts++;
  try{
    const decision=t,origin=m.feed,quarantines=origin.broken;
    await wait(policy.delayMs);
    const executedAt=now();
    if(m.feed!==origin||origin.broken!==quarantines||current!==m||executedAt>=m.endMs||executedAt>=wallet.endsAt||wallet.phase!=='collecting')return;
    const execution=quote(m);
    if(!execution)return;
    if(maker){
      if(getProgress(m).opened||execution.book[maker.side][3][0][0]<=maker.price||wallet.cash<micro(maker.remaining*maker.price))return;
      m.rest={...maker,liveAt:executedAt,until:Math.min(decision+policy.makerTtlMs,m.start*1000+policy.earlyEnd*1000),trades:new Set()};
      emit('virtual_limit_post',{market:m.slug,side:maker.side===0?'Up':'Down',price:maker.price,shares:maker.remaining,book:execution.source,expires:utc(m.rest.until)});
    }else{
      if(intent.kind==='opening'&&getProgress(m).opened)return;
      const q=sweep(execution.book[intent.side][3],intent,m.rate);
      if(q&&q.qty+1e-8>=m.minimumMarketShares&&fill(m,intent.side,intent.kind,q,executedAt,execution.source)){if(intent.kind==='opening')m.rest=null;}
      else emit('virtual_unfilled',{market:m.slug,kind:intent.kind,side:intent.side===0?'Up':'Down',limit:intent.maxPrice,book:execution.source});
    }
  }finally{m.working=false;}
}

function writeStatus(t){
  const q=current&&quote(current);
  persist(statusPath,{native:{...counters},mode,version,phase:wallet.phase,startedAt:utc(wallet.startedAt),endsAt:null,lastUpdated:utc(t),
    virtualStartingCash:unmicro(wallet.startCash),virtualCash:unmicro(wallet.cash),realizedPnl:unmicro(wallet.realized),maxRealizedDrawdown:unmicro(wallet.drawdown),
    fees:unmicro(wallet.fees),filled:wallet.fillCount,settled:wallet.marketsSettled,wins:wallet.wins,kindFills:wallet.kindFills,
    marketsSeenThisProcess:seenMarkets,framesThisProcess:observedFrames,fullBookSnapshotsThisProcess:observedBooks,
    transport:bookSocket?.source,nex:current?.feed?.health()??null,currentMarket:current?.slug??null,bookSource:q?.source??feeds.market,bookAvailable:Boolean(q),signalAvailable:Boolean(current?.loggedSignal&&t-lastSpot<=3500),
    upAsk:q?.book[0][3][0][0]??null,downAsk:q?.book[1][3][0][0]??null,
    spotFeed:'Binance BTCUSDT public 1s closes',spotAgeMs:lastSpot?Math.max(0,t-lastSpot):null,unsettled:Object.keys(wallet.positions).length});
}
function stop(){
  shuttingDown=true;if(bookSocket)bookSocket.close();if(spotSocket)spotSocket.close();
  writeStatus(now());persist(ledgerPath,wallet);
}
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{stop();process.exit(0);});
emit('started',{mode,policy:version,startedAt:utc(wallet.startedAt),endsAt:null,initialCash:bankroll});
startSpot();void seedSpot();
while(!shuttingDown){
  const t=now();
  if(t>=wallet.endsAt&&wallet.phase==='collecting'){
    wallet.phase='settling'; if(current)current.rest=null;
    if(bookSocket)bookSocket.close();
    persist(ledgerPath,wallet);
  }
  if(wallet.phase==='collecting'){
    void switchMarket();
    if(t-lastSpot>3500)void seedSpot();
    if(current&&t<current.endMs)void consider(current,t).catch(e=>{emit('feed_error',{feed:'virtual fill',message:e.message});process.exitCode=1;stop();});
  }
  void settle();
  if(t-lastStatus>2500){lastStatus=t;writeStatus(t);}
  if(t-lastHeartbeat>60000){lastHeartbeat=t;emit('health',{phase:wallet.phase,market:current?.slug??null,cash:unmicro(wallet.cash),fills:wallet.fillCount,book:Boolean(current&&quote(current))});}
  if(wallet.phase!=='collecting'&&(Object.keys(wallet.positions).length===0||t>=wallet.endsAt+10800000)){
    wallet.phase=Object.keys(wallet.positions).length===0?'complete':'completed_with_unsettled';
    emit('completed',{phase:wallet.phase,realizedPnl:unmicro(wallet.realized),unsettled:Object.keys(wallet.positions).length});
    stop();break;
  }
  await wait(180);
}
