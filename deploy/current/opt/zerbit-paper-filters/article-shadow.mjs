import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {bankroll,reader,paperPolicy,chooseIntent,makerIntent,sweep} from './strategy.mjs';
import {filteredPolicies,makerFilter,takerFilter,impulseBps,addLatency,latencySummary} from './paper-filters.mjs';

const argv=process.argv.slice(2);
const arg=(name,fallback)=>argv.includes(name)?argv[argv.indexOf(name)+1]:fallback;
const dir=path.resolve(arg('--state-dir',process.env.STATE_DIRECTORY??'paper-state'));
const duration=Number(arg('--seconds',14*24*3600));
assert(Number.isSafeInteger(duration)&&duration>=20&&duration<=31*86400);
const leg=arg('--policy','hybrid');
assert(['hybrid','maker','taker'].includes(leg));
const filtered=filteredPolicies[leg]??null;
const starts=Number(arg('--starts-at-ms',Date.now()));
assert(Number.isSafeInteger(starts)&&starts>0);
fs.mkdirSync(dir,{recursive:true});
const mode='paper_only';
const version='maker46-imbalance-rtt-v1';
assert(leg==='maker');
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
  if(['started','book_ready','settled','fill','completed','feed_error','virtual_limit_post'].includes(type))console.log(JSON.stringify(row));
}
const wallet=fs.existsSync(ledgerPath)?JSON.parse(fs.readFileSync(ledgerPath,'utf8')):{mode,version,startCash:micro(bankroll),cash:micro(bankroll),
  realized:0,peak:micro(bankroll),drawdown:0,fees:0,spend:0,fillCount:0,marketsSettled:0,wins:0,attempts:0,kindFills:{},positions:{},
  startedAt:starts,endsAt:starts+duration*1000,lastMarket:null,serial:0,phase:'collecting'};
assert(wallet.mode===mode&&wallet.version===version&&wallet.startCash===micro(bankroll),'Unexpected wallet schema');
// Resume the existing ledger in place. JSON serializes an unbounded end as null.
if(argv.includes('--continuous')){
  wallet.endsAt=Infinity;
  wallet.phase='collecting';
}
if(filtered)wallet.latency??={};
function reconcile(){
  const committed=Object.values(wallet.positions).reduce((s,p)=>s+p.cost,0);
  assert.equal(wallet.cash+committed,wallet.startCash+wallet.realized);
}
reconcile();persist(ledgerPath,wallet);

const spot={first:Math.floor(now()/1000)-900,x:new Float64Array(3600).fill(NaN),rx:new Float64Array(3600).fill(Infinity)};
const spotReader=reader(spot);
let lastSpot=0,spotSocket,spotOpening=false,lastSeedAttempt=0;
let current=null,bookSocket,shuttingDown=false,refreshing=false,resolving=false,lastResolve=0,nextLookup=0,lastStatus=0,lastHeartbeat=0;
let restData=null,lastRest=0,restLoading=false,lastBookFrame=0;
let observedFrames=0,observedBooks=0,seenMarkets=0;
let lastSampleAt=0,lastSyncAttempt=0;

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
function fill(m,side,kind,q,t,bookSource,timing){
  if(t<wallet.startedAt||t>=m.endMs||t>=wallet.endsAt||wallet.phase!=='collecting')return false;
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
  emit('fill',{seq:wallet.serial,market:m.slug,side:side===0?'Up':'Down',kind,price:q.price,shares:unmicro(qty),cost:unmicro(cost),fee:unmicro(fee),cash:unmicro(wallet.cash),book:bookSource,timing});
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

const emptyBook=()=>({bids:new Map(),asks:new Map(),event:0,recv:0,ready:false});
const entry=a=>[+a.price,+a.size];
const valid=([p,q])=>p>0&&p<1&&q>0&&Number.isFinite(q);
const minPrice=m=>{let b=Infinity;for(const p of m.keys())if(p<b)b=p;return b;};
const maxPrice=m=>{let b=0;for(const p of m.keys())if(p>b)b=p;return b;};
const view=s=>[s.recv,maxPrice(s.bids),s.bids.get(maxPrice(s.bids))??0,[...s.asks].sort((a,b)=>a[0]-b[0])];
function quote(m,allowRest=true){
  const at=now();
  if(bookSocket?.readyState===WebSocket.OPEN&&m.books.every(b=>b.ready&&at-b.recv<=3250&&at-b.event<=4500&&maxPrice(b.bids)<minPrice(b.asks)&&b.asks.size>0)) {
    return {book:m.books.map(view),source:'Polymarket CLOB market WebSocket',eventTimes:m.books.map(b=>b.event),receivedTimes:m.books.map(b=>b.recv)};
  }
  if(allowRest&&restData?.start===m.start&&at-restData.at<2500&&restData.book.every(b=>at-b[0]<=4500))return restData;
  return null;
}
let latestPing=null;
function imbalance(book){
  if(!book.ready||!book.bids.size||!book.asks.size||maxPrice(book.bids)>=minPrice(book.asks))return null;
  const sum=(levels,sign)=>[...levels].sort((a,b)=>sign*(a[0]-b[0])).slice(0,3).reduce((total,level)=>total+level[1],0);
  const bids=sum(book.bids,-1),asks=sum(book.asks,1);
  return (bids-asks)/(bids+asks);
}
function considerCancel(m,t){
  const r=m.rest;
  if(!r||r.cancelAt!=null||t>=r.until)return;
  const current=m.books.every(b=>b.ready&&t-b.event<=500)?imbalance(m.books[r.side]):null;
  if(current==null){r.previous=null;return;}
  if(r.previous!=null&&r.previous>=0&&current<0){
    const measured=latestPing&&t-latestPing.at<20000;
    const lag=measured?Math.ceil(latestPing.ms):400;
    r.cancelAt=t+lag;
    emit('virtual_cancel',{market:m.slug,remaining:r.remaining,imbalance:current,previous:r.previous,
      effectiveAt:utc(r.cancelAt),lagMs:lag,source:measured?'public_ws_rtt':'fallback'});
  }
  r.previous=current;
}
function onTrade(m,o,t){
  const rest=m.rest??m.recent;
  if(!rest||m.tokens[rest.side]!==o.asset_id||o.side!=='SELL'||+o.price>=rest.price||+o.price<=0)return;
  if(+o.timestamp>= (rest.cancelAt??Infinity))return;
  if(+o.timestamp<rest.liveAt||+o.timestamp>=rest.until||t-+o.timestamp>3500||+o.timestamp>t+100||now()>=wallet.endsAt||!quote(m,false))return;
  const k=`${o.transaction_hash}|${o.timestamp}|${o.asset_id}|${o.price}|${o.size}`;
  if(rest.trades.has(k))return;
  rest.trades.add(k);
  const qty=Math.min(rest.remaining,+o.size),cost=rest.price*qty;
  const timing=filtered?{exchangeEventAt:utc(+o.timestamp),receivedAt:utc(t),exchangeToVpsMs:t-+o.timestamp,
    postToPrintMs:t-rest.liveAt,decisionToFillMs:t-rest.decision}:undefined;
  if(timing&&qty>0){addLatency(wallet.latency,'makerPostToPrint',timing.postToPrintMs);addLatency(wallet.latency,'makerTradePrintToVps',timing.exchangeToVpsMs);}
  if(qty>0&&fill(m,rest.side,'maker',{qty,gross:cost,fee:0,cost,price:rest.price},t,'Polymarket CLOB market WebSocket trade print',timing)){
    rest.remaining-=qty;if(rest.remaining<=1e-8)m.rest=null;
  }
}
function onBookPayload(m,o){
  if(!o||o.market!==m.condition)return;
  const t=now(),event=Number(o.timestamp);
  if(!Number.isFinite(event)||event>t+2500||event<m.start*1000-300000)return;
  observedFrames++;
  if(o.event_type==='book'){
    const i=m.tokens.indexOf(o.asset_id);if(i<0||!Array.isArray(o.bids)||!Array.isArray(o.asks))return;
    const b=m.books[i];if(event<b.event)return;
    b.bids=new Map(o.bids.map(entry).filter(valid));b.asks=new Map(o.asks.map(entry).filter(valid));
    b.event=event;b.recv=t;b.ready=true;observedBooks++;
  }else if(o.event_type==='price_change'&&Array.isArray(o.price_changes)){
    const updates=new Map();
    for(const r of o.price_changes){
      const i=m.tokens.indexOf(r.asset_id);if(i<0)continue;
      const b=m.books[i],p=+r.price,q=+r.size;
      if(event<b.event||!b.ready||!(p>0&&p<1)||!(q>=0&&Number.isFinite(q)))continue;
      const levels=r.side==='BUY'?b.bids:r.side==='SELL'?b.asks:null;
      if(!levels)continue;
      if(q>0)levels.set(p,q);else levels.delete(p);
      updates.set(i,r);
      b.event=event;b.recv=t;
    }
    for(const [i,r] of updates){
      const b=m.books[i];
      if(r.best_ask!=null&&Math.abs((b.asks.size?minPrice(b.asks):1)-Number(r.best_ask))>.00001||
         r.best_bid!=null&&Math.abs(maxPrice(b.bids)-Number(r.best_bid))>.00001){b.ready=false;b.recv=0;}
    }
  }else if(o.event_type==='last_trade_price')onTrade(m,o,t);
  if(o.event_type==='book'||o.event_type==='price_change'){
    m.lastData=t;
    if(m.books.every(b=>b.ready)){
      if(m.invalidSince)m.recovered=(m.recovered??0)+1;
      m.invalidSince=0;
    }else m.invalidSince||=t;
    considerCancel(m,t);
  }
}
function startBook(m){
  if(shuttingDown||current!==m||bookSocket||m.endMs<=now())return;
  m.books=[emptyBook(),emptyBook()];
  const ws=new WebSocket(feeds.market);bookSocket=ws;
  lastBookFrame=now();m.bookStartedAt=m.lastData=lastBookFrame;m.invalidSince=0;latestPing=null;
  let pingAt=null;
  ws.onopen=()=>{ws.send(JSON.stringify({type:'market',assets_ids:m.tokens,custom_feature_enabled:true}));pingAt=performance.now();ws.send('PING')};
  ws.onmessage=e=>{
    if(current!==m||bookSocket!==ws)return;
    lastBookFrame=now();
    if(e.data==='PONG'){
      if(filtered&&pingAt!=null)addLatency(wallet.latency,'polymarketWebSocketPingRtt',performance.now()-pingAt);
      if(pingAt!=null)latestPing={at:now(),ms:performance.now()-pingAt};
      pingAt=null;return;
    }
    try {const data=JSON.parse(e.data);for(const row of Array.isArray(data)?data:[data])onBookPayload(m,row);}
    catch(error){emit('feed_error',{feed:'Polymarket WS',message:error.message});}
  };
  ws.onerror=()=>{};
  const heartbeat=setInterval(()=>{
    if(ws.readyState===WebSocket.OPEN){pingAt=performance.now();ws.send('PING');}
    if(now()-lastBookFrame>14000)ws.close();
  },8000);
  ws.onclose=()=>{
    clearInterval(heartbeat);
    if(bookSocket===ws){
      bookSocket=null;
      finishLimit(m,now());
      if(filtered&&m.rest)emit('virtual_limit_end',{market:m.slug,reason:'websocket_closed',remaining:m.rest.remaining});
      m.recent=null;
      m.rest=null;
    }
    if(!shuttingDown&&current===m)setTimeout(()=>startBook(m),900).unref();
  };
}

async function restBooks(m){
  if(restLoading||now()-lastRest<2200)return;
  restLoading=true;lastRest=now();
  try{
    const raw=await Promise.all(m.tokens.map(t=>json(`https://clob.polymarket.com/book?token_id=${t}`)));
    const t=now();
    if(current!==m)return;
    const b=raw.map((q,i)=>{
      if(q.market!==m.condition||q.asset_id!==m.tokens[i]||!Number.isFinite(+q.timestamp)||t-+q.timestamp>4500||+q.timestamp>t+2500)return null;
      const asks=q.asks.map(entry).filter(valid).sort((a,b)=>a[0]-b[0]);
      const bids=q.bids.map(entry).filter(valid).sort((a,b)=>b[0]-a[0]);
      if(!asks.length||(bids[0]?.[0]??0)>=asks[0][0])return null;
      return [+q.timestamp,bids[0]?.[0]??0,bids[0]?.[1]??0,asks];
    });
    if(b.every(Boolean))restData={start:m.start,at:t,book:b,source:'Polymarket CLOB Order Book REST',eventTimes:b.map(q=>q[0]),receivedTimes:b.map(()=>t)};
  }catch(e){if(now()-lastHeartbeat<1200)emit('feed_error',{feed:'Polymarket CLOB REST',message:e.message});}
  finally{restLoading=false;}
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
    if(!m||m.closed||!m.acceptingOrders||!m.feeSchedule||m.feeSchedule.exponent!==1)return;
    const tokens=m.positionIds??JSON.parse(m.clobTokenIds);
    const labels=JSON.parse(m.outcomes);
    if(tokens.length!==2||labels.join(',')!=='Up,Down'||!Number.isFinite(m.feeSchedule.rate)||typeof m.conditionId!=='string')return;
    const prior=bookSocket;bookSocket=null;if(prior)prior.close();
    current={start,slug,endMs:(start+300)*1000,condition:m.conditionId,tokens,rate:m.feeSchedule.rate,
      minimumMarketShares:Number(m.orderMinSize??5),feature:spotReader.window(start),books:[emptyBook(),emptyBook()],
      lastAttempt:-Infinity,working:false,rest:null,loggedReady:false,loggedSignal:false};
    restData=null;seenMarkets++;wallet.lastMarket=slug;
    persist(ledgerPath,wallet);
    emit('market',{market:slug,feeRate:current.rate,source:feeds.market});
    startBook(current);
  }catch(e){emit('feed_error',{feed:'Polymarket event',message:e.message});}
  finally{refreshing=false;}
}

function quoteTiming(q,side,at){
  const event=q.eventTimes[side],recv=q.receivedTimes[side];
  return {exchangeToVpsMs:recv-event,bookAgeMs:at-event};
}

function finishLimit(m,t){
  const r=m.rest;
  if(!r||t<Math.min(r.cancelAt??Infinity,r.until))return;
  emit('virtual_limit_end',{market:m.slug,reason:r.cancelAt<=r.until?'cancelled':'expired',remaining:r.remaining});
  m.recent=r;m.rest=null;
}
function observeFilteredMarket(m,t){
  const ws=quote(m,false);
  if(!ws){
    void restBooks(m);
    if(bookSocket?.readyState===WebSocket.OPEN&&((m.invalidSince&&t-m.invalidSince>=3000)||t-m.lastData>12000)&&t-lastSyncAttempt>7000){
      lastSyncAttempt=t;
      emit('book_resync',{market:m.slug,reason:m.invalidSince?'persistent_gap':'no_data'});
      bookSocket.close();
    }
  }
  const live=ws??quote(m);
  if(live&&!m.loggedReady){
    m.loggedReady=true;
    emit('book_ready',{market:m.slug,source:live.source,up:live.book[0][3][0][0],down:live.book[1][3][0][0]});
  }
  if(live&&t-lastSampleAt>=1000){
    lastSampleAt=t;
    const key=ws?'bookWebSocketToVps':'bookRestToVps';
    for(let side=0;side<2;side++){
      const sample=quoteTiming(live,side,t);
      addLatency(wallet.latency,key,sample.exchangeToVpsMs);
      addLatency(wallet.latency,'bookAgeAtSample',sample.bookAgeMs);
    }
  }
  finishLimit(m,t);
  return leg==='maker'?ws:live;
}

async function considerFiltered(m,t){
  const live=observeFilteredMarket(m,t);
  if(!live||t<wallet.startedAt||t>=wallet.endsAt)return;
  const sec=Math.floor((t-m.start*1000)/1000);
  const maker=leg==='maker';
  const move=maker?null:impulseBps(spot,t);
  if(!maker&&(t-lastSpot>3500||!Number.isFinite(move)))return;
  if(!m.loggedSignal){m.loggedSignal=true;emit('signal_ready',{market:m.slug,impulseBps:move});}
  if(m.working||sec-m.lastAttempt<2)return;
  const plan=maker?makerFilter(live.book,sec,wallet.lastVirtualMakerMarket===m.slug):
    takerFilter(live.book,sec,move,getProgress(m),m.minimumMarketShares,m.rate);
  if(!plan)return;
  m.working=true;m.lastAttempt=sec;wallet.attempts++;
  const started=performance.now(),decisionBook=quoteTiming(live,plan.side,t);
  emit('virtual_attempt',{market:m.slug,leg,decisionAt:utc(t),side:plan.side===0?'Up':'Down',
    priceLimit:plan.price??plan.maxPrice,impulseBps:move,book:live.source,...decisionBook});
  try{
    await wait(filtered.delayMs);
    const executedAt=now(),delay=performance.now()-started;
    addLatency(wallet.latency,'decisionToEvaluation',delay);
    if(current!==m||executedAt>=m.endMs||executedAt>=wallet.endsAt||wallet.phase!=='collecting')return;
    const execution=quote(m,!maker);
    if(!execution){emit('virtual_unfilled',{market:m.slug,leg,reason:'missing_fresh_book',decisionToEvaluationMs:delay});return;}
    const timing={decisionAt:utc(t),evaluatedAt:utc(executedAt),decisionToEvaluationMs:delay,
      decisionBookAgeMs:decisionBook.bookAgeMs,...quoteTiming(execution,plan.side,executedAt)};
    addLatency(wallet.latency,'bookAgeAtEvaluation',timing.bookAgeMs);
    if(maker){
      if(execution.book[plan.side][3][0][0]<=plan.price||wallet.cash<micro(plan.remaining*plan.price)){
        emit('virtual_unfilled',{market:m.slug,leg,reason:'post_only_or_funds',...timing});return;
      }
      wallet.lastVirtualMakerMarket=m.slug;
      persist(ledgerPath,wallet);
      m.rest={...plan,previous:imbalance(m.books[plan.side]),decision:t,liveAt:executedAt,until:Math.min(executedAt+filtered.ttlMs,m.start*1000+180000,wallet.endsAt),trades:new Set()};
      emit('virtual_limit_post',{market:m.slug,side:plan.side===0?'Up':'Down',price:plan.price,shares:plan.remaining,
        book:execution.source,expires:utc(m.rest.until),...timing});
    }else{
      const q=sweep(execution.book[plan.side][3],plan,m.rate);
      if(!(q&&q.qty+1e-8>=m.minimumMarketShares&&fill(m,plan.side,plan.kind,q,executedAt,execution.source,timing))){
        emit('virtual_unfilled',{market:m.slug,leg,reason:'depth_or_funds',...timing});
      }
    }
  }finally{m.working=false;}
}

async function consider(m,t){
  if(filtered)return considerFiltered(m,t);
  const sec=Math.floor((t-m.start*1000)/1000);
  if(m.rest&&t>=m.rest.until)m.rest=null;
  if(sec<policy.first||sec>policy.last||m.working||sec-m.lastAttempt<2||t>=wallet.endsAt)return;
  const live=quote(m);
  if(!live){void restBooks(m);return;}
  if(!m.loggedReady){m.loggedReady=true;emit('book_ready',{market:m.slug,source:live.source,up:live.book[0][3][0][0],down:live.book[1][3][0][0]});}
  if(t-lastSpot>3500){void seedSpot();return;}
  const features=m.feature(t);
  if(!features)return;
  if(!m.loggedSignal){m.loggedSignal=true;emit('signal_ready',{market:m.slug,spotReference:features.ref,moveBps:features.moveBps});}
  const progress=getProgress(m),state={book:live.book,features,sec,rates:m.rate,...progress};
  if(m.rest&&m.rest.remaining<50)return;
  const intent=chooseIntent(state,policy);
  const maker=!intent&&!m.rest&&quote(m,false)?makerIntent(state,policy):null;
  if(!intent&&!maker)return;
  m.working=true;m.lastAttempt=sec;wallet.attempts++;
  try{
    const decision=t;
    await wait(policy.delayMs);
    const executedAt=now();
    if(current!==m||executedAt>=m.endMs||executedAt>=wallet.endsAt||wallet.phase!=='collecting')return;
    const execution=quote(m,!maker);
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
  persist(statusPath,{mode,version,wsRevision:2,recovered:current?.recovered??0,phase:wallet.phase,startedAt:utc(wallet.startedAt),endsAt:Number.isFinite(wallet.endsAt)?utc(wallet.endsAt):null,lastUpdated:utc(t),
    virtualStartingCash:unmicro(wallet.startCash),virtualCash:unmicro(wallet.cash),realizedPnl:unmicro(wallet.realized),maxRealizedDrawdown:unmicro(wallet.drawdown),
    fees:unmicro(wallet.fees),filled:wallet.fillCount,settled:wallet.marketsSettled,wins:wallet.wins,kindFills:wallet.kindFills,
    marketsSeenThisProcess:seenMarkets,framesThisProcess:observedFrames,fullBookSnapshotsThisProcess:observedBooks,
    currentMarket:current?.slug??null,bookSource:q?.source??feeds.market,bookAvailable:Boolean(q),
    signalAvailable:leg==='maker'?Boolean(current&&quote(current,false)):Boolean(current?.loggedSignal&&t-lastSpot<=3500),
    upAsk:q?.book[0][3][0][0]??null,downAsk:q?.book[1][3][0][0]??null,
    spotFeed:leg==='maker'?null:'Binance BTCUSDT public 1s closes',spotAgeMs:lastSpot?Math.max(0,t-lastSpot):null,unsettled:Object.keys(wallet.positions).length,
    ...(filtered?{virtualBalanceAtCost:unmicro(wallet.startCash+wallet.realized),virtualReservedForLimit:current?.rest?current.rest.remaining*current.rest.price:0,
      entryWindowOpen:t>=wallet.startedAt&&t<wallet.endsAt,configuredEvaluationDelayMs:filtered.delayMs,attempts:wallet.attempts,
      latencyMs:latencySummary(wallet.latency)}:{})});
}
function stop(){
  shuttingDown=true;if(bookSocket)bookSocket.close();if(spotSocket)spotSocket.close();
  writeStatus(now());persist(ledgerPath,wallet);
}
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{stop();process.exit(0);});
emit('started',{mode,policy:version,startedAt:utc(wallet.startedAt),endsAt:Number.isFinite(wallet.endsAt)?utc(wallet.endsAt):null,initialCash:bankroll});
if(leg!=='maker'){startSpot();void seedSpot();}
while(!shuttingDown){
  const t=now();
  if(t>=wallet.endsAt&&wallet.phase==='collecting'){
    wallet.phase='settling'; if(current)current.rest=null;
    if(bookSocket)bookSocket.close();
    persist(ledgerPath,wallet);
  }
  if(wallet.phase==='collecting'){
    void switchMarket();
    if(leg!=='maker'&&t-lastSpot>3500)void seedSpot();
    if(current&&t<current.endMs)void consider(current,t).catch(e=>{emit('feed_error',{feed:'virtual fill',message:e.message});process.exitCode=1;stop();});
  }
  void settle();
  if(t-lastStatus>2500){lastStatus=t;writeStatus(t);}
  if(t-lastHeartbeat>60000){
    lastHeartbeat=t;
    if(filtered)persist(ledgerPath,wallet);
    emit('health',{phase:wallet.phase,market:current?.slug??null,cash:unmicro(wallet.cash),fills:wallet.fillCount,book:Boolean(current&&quote(current))});
  }
  if(wallet.phase!=='collecting'&&(Object.keys(wallet.positions).length===0||t>=wallet.endsAt+10800000)){
    wallet.phase=Object.keys(wallet.positions).length===0?'complete':'completed_with_unsettled';
    emit('completed',{phase:wallet.phase,realizedPnl:unmicro(wallet.realized),unsettled:Object.keys(wallet.positions).length});
    stop();break;
  }
  await wait(180);
}
