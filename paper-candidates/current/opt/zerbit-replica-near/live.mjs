const fiveOnly=process.env.PULSE_KEEP_FIVE==='1'
import {counters} from '../pulse-book/engine.mjs'
import {MarketFeeds} from '../zerbit-competition/market-feeds.mjs'
import {BookRotation} from '../zerbit-competition/book-rotation.mjs'
import {deliver} from '../zerbit-competition/delivery.mjs'
import {execute as executeDepth} from '../zerbit-competition/depth.mjs'
import {RiskWindow,protectedFill,version} from '../zerbit-competition/entry-risk.mjs'
import {prepare} from '../zerbit-competition/single-release.mjs'
import {MarketGate} from '../zerbit-competition/market-gate.mjs'
const gate=new MarketGate()
import {atOpen,nearSignal} from './near.mjs'
import {transport,wireInfo} from '../zerbit-competition/wire.mjs'
// Public data only. No signing, wallet access or order endpoints.
import fs from 'node:fs';
import {cash,maxAge,payout} from '../zerbit-competition/paired-core.mjs';
import {candle} from '../zerbit-competition/replica-feed.mjs';
const dir=process.env.STATE_DIRECTORY;
if(!dir || !dir.endsWith('/zerbit-replica-near') || cash!==4114)throw Error('Invalid standalone paper ledger');
const now=Date.now,windowAt=t=>Math.floor(t/300000)*300;
function store(name,value){
  const file=dir+'/'+name+'.json';
  fs.writeFileSync(file+'.tmp',JSON.stringify(value)+'\n',{mode:0o600,flush:true});
  fs.renameSync(file+'.tmp',file);
}
import {DatabaseSync} from 'node:sqlite';
import {asSell,freshPrint} from '../zerbit-competition/prints.mjs'
import {signal,passive} from '../zerbit-competition/replica-rules.mjs';
import {Settled} from '../zerbit-competition/settled.mjs'
const labels=['big','small']
function groupTrade(row,add) {
  add('trade',row,row.trade)
  add(row.leg,row,row.trade)
}
function openAccount(id,name) {
  const db = new DatabaseSync(dir + '/' + id + '.sqlite');
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS meta(id INTEGER PRIMARY KEY,data TEXT); CREATE TABLE IF NOT EXISTS samples(id TEXT PRIMARY KEY,data TEXT)');
  const state = JSON.parse(db.prepare('SELECT data FROM meta WHERE id=1').get()?.data ?? 'null') ??
    {paper:true,version:1,model:id,started:Math.ceil((now()+61000)/300000)*300000,created:now(),skips:{}};
  if (!state.paper || state.model !== id || state.version !== 1) throw Error('wrong ledger');
  const put = db.prepare('INSERT OR REPLACE INTO samples(id,data) VALUES(?,?)');
  const metaPut = db.prepare('INSERT OR REPLACE INTO meta VALUES(1,?)');
  const write = row => put.run([row.start, row.sec, row.leg].join(':'), JSON.stringify(row));
  const save = () => metaPut.run(JSON.stringify(state));
  const closed=new Settled(groupTrade)
  const entryWindow=new RiskWindow()
  const rows=closed.load(db,r=>entryWindow.note(r,'trade'))
  state.entrySince??=now()
  for (const row of rows) {
    if (!row.trade || row.trade.resting) {
      row.trade ??= {reason:'restart'};
      row.trade.resting = false;
      row.trade.interrupted = true;
      write(row);
    }
  }
  save();
  return {id, name, db, state, closed, rows, entryWindow, write, save, resting:null, prints:new Set(), dirty:true};
}

const accounts = [openAccount('paper','Replica Near')]
const reference=[]
let anchor=accounts[0].state.anchor
const faults = {};
let spot,meta,loading=false,resolving=false,lookup=0,resolution=0,statusTime=0;
let binanceNext=0,spotRx=0,binanceOpened=0;
const opts={limit:maxAge,proofWait:5000,relay:null,transport:'rust',dual:true,third:true,guard:gate,printsOnly:true,
  fault,onPrint:print,pinned:book=>accounts.some(a=>a.bound===book),
  onClose:(reason,book)=>{for(const a of accounts)if(a.bound===book)closeRest(a,reason)}}
let feeds=new MarketFeeds(opts)
const rotation=new BookRotation(opts,fetchMarket)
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
  account.resting = null;account.bound=null;
  account.prints.clear();
}

function print(event, at,book) {
  if(gate.blocked(at))return;
  if (event.event_type !== 'last_trade_price' || !book?.synced(at) || +event.timestamp > at) return;
  for (const account of accounts) {
    const row = account.resting;
    if (!row || account.bound!==book || event.market !== row.condition || at > row.trade.until + 1000) continue;
    if (!freshPrint(book,event,at,row.trade.epoch)) continue;
    const hit=asSell(event,book.meta.tokens,row.side)
    if (hit && passive(row.trade, hit, hit.asset_id, account.prints)) {
      account.write(row);
      account.dirty = true;
      if (row.trade.fill?.qty >= 50) closeRest(account, 'full');
    }
  }
}

function decide({t},at) {
 if(fiveOnly)return
  if(gate.blocked(at))return;
  const book=feeds.select(at)
  if(!book?.cursors[0]){inc(session,'noFreshBook');return}
  const start = windowAt(at), sec = t / 1000 - start;
  if (meta?.start !== start || windowAt(t) !== start) return;
  const {rate, min, condition} = meta;
  if(start*1000<accounts[0].state.started)return
  if(anchor?.start!==start){inc(session,'noAnchor');return}
  for (const account of accounts) {
    const {rows, state} = account;
    account.closed.compact(rows)
    for (const leg of ['big', 'small']) {
      const prior = rows.filter(row => row.start === start && row.leg === leg).map(row => row.sec);
      const entry=nearSignal(signal,leg,sec,closes,prior,anchor)
      if(!entry && Math.abs(closes.at(-1).c-anchor.price)>25 && signal(leg,sec,closes,prior))
        inc(state.skips,'outside_'+leg)
      if (!entry) continue;
      const {side, move, cap} = entry;
      const levels = book?.levels(side, at);
      if (!levels) { inc(state.skips, 'book'); continue; }
      if (levels[0][0] > cap) { inc(state.skips, 'price'); continue; }
      const big = leg === 'big';
      const order = big ? {shares:50, maxPrice:cap} : {dollars:5, maxPrice:cap};
      const row = {start, sec, at, leg, side, condition, move, order, rate, spotLag:at-t, reference:anchor.price, refGap:closes.at(-1).c-anchor.price,
        ask:levels[0][0], reserve:(big ? 23 : 5) * (1 + rate) + .0001};
      const reserved = rows.reduce((total, previous) => total + (!previous.trade ? previous.reserve :
        previous.trade.resting ? (50 - (previous.trade.fill?.qty ?? 0)) * .46 : 0), 0);
      if (account.closed.snapshot(rows)('trade').available - reserved < row.reserve) { inc(state.skips, 'cash'); continue; }
      prepare(row,book,book,min)
      rows.push(row)
      account.dirty=true
      row.entryRisk=account.entryWindow.assess(row,levels,rows.slice(0,-1),'trade')
      if(row.entryRisk.reason){
        row.trade={reason:'entry_'+row.entryRisk.reason}
        inc(state.skips,row.trade.reason)
        account.write(row)
        continue
      }
      deliver(feeds,book,side,row.at,175,false,(result,source=book)=>{
        const {at:target,observedAt,reason,levels:offers,ahead,age,seq,epoch}=result
        row.depth={175:{at:target,observedAt,valid:!reason,reason,seq,epoch,ahead,age,offers:offers?.slice(0,20)}}
        const trade=row.trade=reason?{reason,at:target}:{...executeDepth(row,rows,offers,v=>protectedFill(row,v)),at:target}
        Object.assign(trade,{ms:target-row.at,observedAt,age,seq})
        if(result.backup)row.backup=source.lane
        if(trade.resting){trade.epoch=epoch;trade.ahead=trade.initialAhead=ahead;account.resting=row;account.bound=source}
        account.dirty=true
      },()=>account.write(row))
      account.write(row)
    }
  }
}
function disconnectSpot(reason){
  const old=spot;spot=null;closes.length=0;binanceNext=now()+1800;old?.close();fault(reason);
}
function connectSpot(){
  const s=spot=transport('wss://stream.binance.com:443/ws/btcusdt@kline_1s','candle','rust');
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
      if(reference.at(-1)?.t!==end-1000)reference.length=0
      reference.push(closes.at(-1))
      if(reference.length>60)reference.shift()
      if(end%300000===0){
        anchor=atOpen(end/1000,reference)
        accounts[0].state.anchor=anchor
        accounts[0].save()
      }
      if(last&&end-last!==1000)session.gaps++;
      if(at-end>maxAge)session.late++;

      else session.valid++;
    }
    if(move)decide(move,at);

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
          for(const row of batchRows)account.entryWindow.note(row,'trade')
          account.dirty = true;
        }
      }
    }
  } catch { fault('settlement'); } finally { resolving = false; }
}

function accountReport(account) {
  if (account.dirty) {
    const {rows} = account;
    account.closed.compact(rows)
    const snapshot=account.closed.snapshot(rows)
    account.summary=snapshot('trade')
    account.breakdown=Object.fromEntries(labels.map(k=>[k,snapshot(k)]))
    account.dirty = false;
  }
  account.save();
  return {entryPolicy:version,entrySince:account.state.entrySince,name:account.name, started:account.state.started, rows:account.closed.count+account.rows.length,residentRows:account.rows.length,
    skips:account.state.skips, summary:account.summary, breakdown:account.breakdown};
}

function report(t) {
  const selected=feeds.select(t),book=selected??feeds.primary
  store('status', {settleOnly:fiveOnly,native:{...counters},paper:true, time:t, ends:null, market:meta?.start, marketGate:gate.report(t),pricing:"nex-event-v2",channels:feeds.describe(t),prewarm:rotation.describe(t),releases:feeds.counts,transport:"direct",
    nex:book?.health() ?? null, ready:selected?.ready(t) ?? false, age:book?.age(t), session, faults,
    spotRx, spotLag:spotRx && closes.length ? spotRx - closes.at(-1).t : null, started:accounts[0].state.started,created:accounts[0].state.created,
    anchor:anchor?.start===windowAt(t)?anchor:null, wire:wireInfo(), cash, maxGap:25, delay:175,
    models:Object.fromEntries(accounts.map(account => [account.id, accountReport(account)]))});
}
function tick(){
  const t=now(),start=windowAt(t);
  for (const account of accounts) {
    if (account.resting && t > account.resting.trade.until + 1000) closeRest(account, 'timeout');
  }
  if(t>resolution&&!resolving){resolution=t+20000;void settle()}
  {
    if(meta&&meta.start!==start){feeds.close();meta=null;lookup=0}
    if(!meta&&!loading&&t>=lookup)void load(start)
    void gate.poll(meta,t)
    if(gate.blocked(t)){for(const a of accounts)closeRest(a,'market_paused')}
    feeds.tick(meta,t);rotation.tick(meta,t)
    session.samples++;if(feeds.select(t)?.ready(t))session.readySamples++
    if(!spot&&t>=binanceNext)connectSpot()
    if(spot&&t-(spotRx||binanceOpened)>10000)disconnectSpot('spot_stale')
  }
  if (t > statusTime) {statusTime = t + 5000; report(t)}
}
process.on('SIGTERM',()=>{rotation.discard();feeds.close('shutdown');
  for (const account of accounts) closeRest(account, 'shutdown');
  report(now());
  process.exit(0);
});
tick();setInterval(tick,250);
