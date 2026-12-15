import {remainder} from './nex-book.mjs';
import {failure} from './nex-book.mjs';
import {follow} from './public-feed.mjs';
import {oracleDecision, health, largeEntryDecision, retryAfterSeconds} from './twap-gate.mjs';
// Public data only. No signing, wallet access or order endpoints.
import fs from 'node:fs';
import {probe,stats,maxAge,payout} from './paired-core.mjs';
import {Books,candle} from './replica-feed.mjs';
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
function openAccount(id, name, retryEnabled) {
  const db = new DatabaseSync(dir + '/' + id + '.sqlite');
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS meta(id INTEGER PRIMARY KEY,data TEXT); CREATE TABLE IF NOT EXISTS samples(id TEXT PRIMARY KEY,data TEXT)');
  const state = JSON.parse(db.prepare('SELECT data FROM meta WHERE id=1').get()?.data ?? 'null') ??
    {paper:true, version:1, model:id, started:now(), skips:{}, deferred:null};
  if (!state.paper || state.model !== id || state.version !== 1) throw Error('wrong ledger');
  const put = db.prepare('INSERT OR REPLACE INTO samples(id,data) VALUES(?,?)');
  const metaPut = db.prepare('INSERT OR REPLACE INTO meta VALUES(1,?)');
  const write = row => put.run([row.start, row.sec, row.leg].join(':'), JSON.stringify(row));
  const save = () => metaPut.run(JSON.stringify(state));
  const rows = db.prepare('SELECT data FROM samples').all().map(row => JSON.parse(row.data)).sort((a,b) => a.at-b.at);
  for (const row of rows) {
    if (!row.trade || row.trade.resting) {
      row.trade ??= {reason:'restart'};
      row.trade.resting = false;
      row.trade.interrupted = true;
      write(row);
    }
  }
  save();
  return {id, name, retryEnabled, db, state, rows, write, save, resting:null, prints:new Set(), dirty:true};
}

const accounts = [
  openAccount('confirmed', 'Replica TWAP Confirm', false),
  openAccount('retry', 'Replica TWAP Retry', true),
];
const faults = {};
let spot,market,meta,book,loading=false,resolving=false,lookup=0,resolution=0,statusTime=0;
let pulse=0,binanceNext=0,marketNext=0,spotRx=0,marketRx=0,binanceOpened=0,marketOpened=0;
const session={valid:0,late:0,gaps:0,readySamples:0,samples:0};
const closes=[];
const inc=(obj,k)=>obj[k]=(obj[k]??0)+1;
function fault(reason){
  const n=inc(faults,reason);
  if(n<=3||n%50===0)console.warn(new Date().toISOString(),reason,n);
}
async function json(url){
  const res=await fetch(url,{signal:AbortSignal.timeout(6000)});
  if(!res.ok)throw Error('HTTP '+res.status);
  return res.json();
}
function closeRest(account, reason) {
  const row = account.resting;
  if (!row) return;
  row.trade.resting = false;
  row.trade.endReason = reason;
  account.write(row);
  account.resting = null;
  account.prints.clear();
}

function print(event, at) {
  if (event.event_type !== 'last_trade_price' || !book?.synced(at) || +event.timestamp > at) return;
  for (const account of accounts) {
    const row = account.resting;
    if (!row || event.market !== row.condition || at > row.trade.until + 1000) continue;
    if (passive(row.trade, event, meta.tokens[row.side], account.prints)) {
      account.write(row);
      account.dirty = true;
      if (row.trade.fill.qty >= 50) closeRest(account, 'full');
    }
  }
}

function decide({t}, at, started) {
  const decisionBook=book, initialBreaks=book?.broken;
  const start = windowAt(at), sec = t / 1000 - start;
  if (meta?.start !== start || windowAt(t) !== start) return;
  const {rate, min, condition} = meta;
  let commonEvidence;
  for (const account of accounts) {
    const {rows, state} = account;
    for (const leg of ['big', 'small']) {
      const prior = rows.filter(row => row.start === start && row.leg === leg).map(row => row.sec);
      const entry = signal(leg, sec, closes, prior);
      if (!entry) continue;
      const {side, move, cap} = entry;
      const levels = book?.levels(side, at);
      if (!levels) { inc(state.skips, 'book'); continue; }
      if (levels[0][0] > cap) { inc(state.skips, 'price'); continue; }
      const big = leg === 'big';
      const order = big ? {shares:50, maxPrice:cap} : {dollars:5, maxPrice:cap};
      const row = {start, sec, at, leg, side, condition, move, order, rate, spotLag:at-t,
        ask:levels[0][0], reserve:(big ? 23 : 5) * (1 + rate) + .00001};
      if (big) {
        if (!commonEvidence) {
          const reason = oracleDecision(row);
          commonEvidence = {reason, twap:row.twap};
        }
        const rule = largeEntryDecision(account.retryEnabled, state.deferred, row, commonEvidence.reason);
        if (rule.defer) {
          state.deferred = {start, at, side};
          inc(state.skips, 'early_deferred');
          account.save();
        }
        if (rule.reason) {
          inc(state.skips, rule.reason);
          fs.appendFileSync(dir + '/filtered.jsonl', JSON.stringify({
            model:account.id, start, condition, sec, at, side, move, ask:row.ask,
            reason:rule.reason, twap:commonEvidence.twap,
          }) + '\n');
          continue;
        }
        row.twap = commonEvidence.twap;
        if (rule.retry) row.retriedAfter = state.deferred;
      } else if (!probe(levels, order, rate, min).fill) {
        inc(state.skips, 'no_depth');
        continue;
      }
      const reserved = rows.reduce((total, previous) => total + (!previous.trade ? previous.reserve :
        previous.trade.resting ? (50 - (previous.trade.fill?.qty ?? 0)) * .46 : 0), 0);
      if (stats(rows, 'trade').available - reserved < row.reserve) { inc(state.skips, 'cash'); continue; }
      rows.push(row);
      account.write(row);
      account.dirty = true;
      setTimeout(function execute() {
        const stamp = now(), ms = Math.floor(performance.now() - started);
        if (ms < 175) return setTimeout(execute, 175 - ms);
        const later = book === decisionBook && book?.broken === initialBreaks && meta?.condition === condition ? book?.levels(side, stamp) : null;
        const trade = row.trade = {at:stamp, ms, age:book?.age(stamp)};
        if (windowAt(stamp) !== start || meta?.condition !== condition) trade.reason = 'expired';
        else if (ms > 200 || !later) trade.reason = ms > 200 ? 'timer_late' : 'no_book';
        else if (!big) Object.assign(trade, probe(later, order, rate, min));
        else {
          trade.fill = take(later, rate);
          trade.takerQty = trade.fill?.qty ?? 0;
          if (remainder(trade.takerQty,min)) {
            account.resting = row;
            trade.resting = true;
            trade.until = stamp + 3000;
          }
        }
        account.write(row);
        account.dirty = true;
      }, Math.max(0, at + 175 - now()));
    }
  }
}
function disconnectSpot(reason){
  const old=spot;spot=null;closes.length=0;binanceNext=now()+1800;old?.close();fault(reason);
}
function disconnectBook(reason){
  for (const account of accounts) closeRest(account, 'disconnect');
 const old=market;market=null;book=null;marketNext=now()+1300;old?.close();if(reason)fault(reason);
}
function connectSpot(){
  const s=spot=new WebSocket('wss://stream.binance.com:443/ws/btcusdt@kline_1s');
  binanceOpened=now();spotRx=0;
  s.onmessage=e=>{
    if(s!==spot)return;
    const started=performance.now(),at=now();let z;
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
    if(move)decide(move,at,started);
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
      for(const x of Array.isArray(data)?data:[data]){
        book.read(x,at);
        if(book.blocked){for (const account of accounts) closeRest(account,'quarantine')}
        else print(x,at);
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
  const rows = accounts.flatMap(account => account.rows);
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
            inc(faults, 'settlement_pair_lookup');
          }
        }
      }
      for(const r of data.data){
        const p=payout(r,batch);
        if(!p)continue;
        const settledAt=now();
        for (const account of accounts) {
          const batchRows = account.rows.filter(row => !row.payouts && row.condition === r.condition_id);
          if (!batchRows.length) continue;
          account.db.exec('BEGIN IMMEDIATE');
          try {
            for (const row of batchRows) account.write({...row, payouts:p, settledMs:settledAt});
            account.db.exec('COMMIT');
          } catch (error) {
            account.db.exec('ROLLBACK');
            throw error;
          }
          for (const row of batchRows) Object.assign(row, {payouts:p, settledMs:settledAt});
          account.dirty = true;
        }
      }
    }
  } catch { fault('settlement'); } finally { resolving = false; }
}

function accountReport(account) {
  if (account.dirty) {
    const {rows} = account;
    const large = rows.filter(row => row.leg === 'big');
    const groups = {
      large, small:rows.filter(row => row.leg === 'small'),
      retried:large.filter(row => row.retriedAfter),
    };
    for (const [side, label] of [[0, 'up'], [1, 'down']]) {
      groups[label + 'FirstMinute'] = large.filter(row => row.side === side && row.sec < retryAfterSeconds);
      groups[label + 'Later'] = large.filter(row => row.side === side && row.sec >= retryAfterSeconds);
    }
    account.summary = stats(rows, 'trade');
    account.breakdown = Object.fromEntries(Object.entries(groups).map(([name, subset]) => [name, stats(subset, 'trade')]));
    account.dirty = false;
  }
  account.save();
  return {name:account.name, started:account.state.started, rows:account.rows.length,
    skips:account.state.skips, summary:account.summary, breakdown:account.breakdown};
}

function report(t) {
  store('status', {paper:true, time:t, ends:null, market:meta?.start, transport:market?.source,
    nex:book?.health() ?? null, ready:book?.ready(t) ?? false, age:book?.age(t), session, faults,
    spotRx, spotLag:spotRx && closes.length ? spotRx - closes.at(-1).t : null, twap:health(t),
    models:Object.fromEntries(accounts.map(account => [account.id, accountReport(account)]))});
}
function tick(){
  const t=now(),start=windowAt(t);
  for (const account of accounts) {
    if (account.resting && t > account.resting.trade.until + 1000) closeRest(account, 'timeout');
  }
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
  if (t > statusTime) {statusTime = t + 5000; report(t)}
}
process.on('SIGTERM',()=>{
  for (const account of accounts) closeRest(account, 'shutdown');
  report(now());
  process.exit(0);
});
tick();setInterval(tick,250);
