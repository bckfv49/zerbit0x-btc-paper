import assert from 'node:assert/strict'
import {MarketFeeds, selectBook} from '../opt/zerbit-competition/market-feeds.mjs'
let now=1797410000000
Date.now=()=>now
const sockets=[],errors=[],stopped=[],prints=[]
globalThis.WebSocket=class{
  constructor(){sockets.push(this);this.readyState=1}
  close(){this.readyState=3}
  send(){}
  emit(...x){this.onmessage({data:JSON.stringify(x)})}
}
const market='test',meta={condition:market,tokens:['u','d']}
const pool=new MarketFeeds({limit:500,relay:null,fault:s=>errors.push(s),onClose:(s,b)=>stopped.push([s,b.lane]),onPrint:(x,t,b)=>prints.push(b.lane)})
const snap=(s,seq,epoch='q',price=.4)=>s.emit(...meta.tokens.map((asset_id,i)=>({market,event_type:'book',asset_id,epoch,seq,timestamp:now,
 bids:[{price:i?.5:price,size:123}],asks:[{price:i?1-price:.5,size:123}]})))
const delta=(s,seq)=>s.emit({market,event_type:'price_change',timestamp:now,price_changes:meta.tokens.map((asset_id,i)=>({asset_id,epoch:'q',seq,price:i?.6:.4,side:i?'SELL':'BUY',size:11}))})
pool.tick(meta,now,false)
const [a]=sockets
snap(a,2);pool.tick(meta,now,false)
assert.equal(pool.select(now).lane,0)
now+=501;pool.tick(meta,now,false);assert.equal(pool.select(now),null)
now+=749;pool.tick(meta,now,false);assert.equal(sockets.length,2)
now+=1;pool.tick(meta,now,false)
const b=sockets[1]
snap(b,12)
const pinned=pool.select(now)
assert.equal(pinned.lane,1)
let result
pool.release(pinned).add(pinned,0,now,175,false,r=>result=r)
now+=25;snap(a,13);assert.equal(pool.select(now).lane,0)
now+=65;delta(b,13)
now+=90;delta(a,14);assert.equal(result,undefined)
delta(b,14)
assert.equal(result.seq,13)
assert.deepEqual(result.levels,[[.5,123]])
snap(b,14,'x');assert.equal(pool.select(now),null)
snap(b,14,'q',.39);assert.equal(pool.select(now),null)
snap(b,14);assert.equal(pool.select(now),null) // same sequence and prices, different sizes
snap(a,14);assert.equal(pool.select(now).lane,0)
let reason
pool.release(pinned).add(pinned,0,now,175,false,r=>reason=r.reason)
delta(b,17)
assert.equal(reason,'disconnect')
assert.deepEqual(errors,['backup_nex_gap'])
assert.equal(pool.select(now).lane,0)
assert.equal(pool.live(pinned),false)
assert.deepEqual(stopped,[['disconnect',1]])
assert.equal(selectBook(null,null,now),null)
pool.close()
assert.equal(pool.select(now),null)
assert.equal(pool.standbyAt,null)
assert.equal(pool.health.conflicts,0)
assert.deepEqual(pool.counts,{priced:1,skipped:1})
pool.tick({...meta},now,false)
assert.equal(sockets.length,3)
snap(a,30);assert.equal(pool.select(now),null)
pool.close('shutdown')
console.log('OK: isolated lanes, failover, pinning, gaps, epochs, timer cancellation and window rollover')

import {startPair,invalidate,applyDepth,canQuote} from '../opt/zerbit-paper-filters/book-pair.mjs'
{
 const m={condition:market,tokens:meta.tokens}
 const snapshots=(seq,epoch='a')=>meta.tokens.forEach((asset_id,i)=>applyDepth(m,{
   market,asset_id,event_type:'book',timestamp:now,epoch,seq,
   bids:[{price:i?.55:.44,size:10}],asks:[{price:i?.56:.45,size:10}]},now))
 function change(seq,epoch='a',size=11,ids=meta.tokens){
  applyDepth(m,{market,event_type:'price_change',timestamp:now,price_changes:ids.map(asset_id=>({
   asset_id,side:asset_id==='u'?'SELL':'BUY',price:asset_id==='u'?.45:.55,size,epoch,seq}))},now)
 }
 startPair(m);snapshots(5)
 assert(canQuote(m,now))
 change(6,'a',20,['u']);assert(!canQuote(m,now))
 change(6,'a',20,['d']);assert(canQuote(m,now))
 change(6,'a',900);assert.equal(m.books[0].asks.get(.45),20)
 assert(!canQuote(m,now+3251))
 assert.throws(()=>change(9),/nex_gap/);assert(m.awaitPair);assert(!canQuote(m,now))
 startPair(m);assert(!canQuote(m,now));assert(m.awaitPair)
 snapshots(10);assert(canQuote(m,now))
 assert.throws(()=>change(11,'b'),/nex_epoch/);assert(!canQuote(m,now))
 startPair(m);snapshots(null,null);assert(!canQuote(m,now))
 change(380);assert(canQuote(m,now))
 invalidate(m);assert(!canQuote(m,now))
 console.log('Legacy NEX books: paired snapshots, sequence, duplicates, stale data and reconnect OK')
}
// Same-frame durability. Multiple accounts sharing one event must not
// collapse into one ledger entry. A timer has to commit without another tick.
import {Releases} from '../opt/zerbit-competition/release.mjs'
{
 const jobs=new Releases(),log=[]
 const b={meta:{condition:'x'},limit:500,broken:0,synced:()=>false,duplicates:0,sequenced:1,read(){this.sequenced++}}
 const apply=id=>result=>log.push([id,result.reason])
 const first=()=>log.push('saved first'),second=()=>log.push('saved second')
 const add=(id,fn)=>jobs.add(b,0,now,100,false,apply(id),fn)
 add(1,first);add(2,second);add(3,first)
 jobs.read(b,{market:'x',event_type:'price_change',timestamp:now+121},now+130)
 assert.deepEqual(log,[[1,'unverified_book'],[2,'unverified_book'],[3,'unverified_book'],'saved first','saved second'])
 log.length=0
 add(1,first);add(2,first);jobs.cancel(now)
 assert.deepEqual(log,[[1,'disconnect'],[2,'disconnect'],'saved first'])
 log.length=0;add(1,first)
 const job=[...jobs.pending][0]
 jobs.finish(job,now+601,null,'watermark_timeout')
 jobs.finish(job,now+602,null,'watermark_timeout')
 assert.deepEqual(log,[[1,'watermark_timeout'],'saved first'])
 console.log('Same-event ledger writes, disconnects, idempotent timeouts OK')
}

// The new market must never send a print or a relay event before activation.
import {BookRotation} from '../opt/zerbit-competition/book-rotation.mjs'
{
 const boundary=1797445200, base=boundary*1000
 const prev={start:boundary-300,condition:'previous',tokens:['x','y']}
 const next={start:boundary,condition:'next',tokens:['A','B'],min:5,rate:.05}
 const routed=[],callbacks=[]
 const opt={limit:500,dual:true,fault:x=>errors.push(x),
   onPrint:(x,t,b)=>callbacks.push(b.meta.condition),onClose:()=>{},
   relay:{push:b=>routed.push(b.meta.condition),reset:()=>{}}}
 const current=new MarketFeeds(opt)
 const rot=new BookRotation(opt,async()=>next)
 function fresh(l,m,seq){
   l.socket.emit(...m.tokens.map((asset_id,i)=>({event_type:'book',market:m.condition,asset_id,
    epoch:'epoch',seq,timestamp:now,bids:[{price:.45,size:10}],asks:[{price:.55,size:10}]})))
 }
 now=base-55000;current.tick(prev,now)
 assert(!current.lanes[1].socket)
 now+=250;current.tick(prev,now)
 const first=current.lanes[1].socket
 for(let i=1;i<=38;i++){
   now+=1000
   current.lanes.forEach(l=>fresh(l,prev,i));current.tick(prev,now)
   assert.equal(current.lanes[1].socket,first)
   rot.tick(prev,now)
 }
 assert.equal(rot.stage,undefined)
 now=base-15000;rot.tick(prev,now);await Promise.resolve()
 now+=250;rot.tick(prev,now)
 now+=250;rot.tick(prev,now)
 const candidate=rot.stage.feeds
 const warm=candidate.lanes.map(l=>l.socket)
 assert(warm.every(Boolean))
 now=base-30
 candidate.lanes.forEach(l=>fresh(l,next,8))
 assert(candidate.select(now).ready(now))
 assert(!routed.includes('next')&&!callbacks.includes('next'))
 const old=current.lanes[0].socket
 current.close()
 now=base+40;rot.tick(null,now)
 const live=rot.activate(current,{...next,tokens:[...next.tokens]},now)
 assert.equal(live,candidate)
 live.tick(live.meta,now)
 assert.deepEqual(live.lanes.map(l=>l.socket),warm)
 assert.equal(rot.stats.readyAtSwap,1)
 assert.equal(live.select(now).meta.condition,'next')
 fresh(live.lanes[0],next,9)
 assert.equal(routed.at(-1),'next');assert.equal(callbacks.at(-1),'next')
 const N=callbacks.length
 old.emit({event_type:'last_trade_price',market:'previous'})
 assert.equal(callbacks.length,N)
 now+=510
 assert.equal(live.select(now),null)
 live.close()
 // Any mismatch discards both sockets. A late HTTP callback cannot reopen them.
 now=base-11000;rot.tick(prev,now);await Promise.resolve()
 rot.tick(prev,now);const staged=rot.stage.feeds.lanes[0].socket
 now=base
 assert.equal(rot.activate(current,{...next,rate:.07},now),current)
 assert.equal(staged.readyState,3);assert.equal(rot.stats.mismatch,1)
 now=base-11000;rot.tick(prev,now);rot.discard();await Promise.resolve()
 assert.equal(rot.stage,null)
 now=base-9000;rot.tick(prev,now);now=base+10;await Promise.resolve()
 assert(!rot.stage.feeds);assert.equal(rot.activate(current,next,now),current)
 const bad=new BookRotation(opt,async()=>{throw Error('offline')})
 now=base-13000;bad.tick(prev,now);await Promise.resolve()
 assert.equal(bad.stats.failed,1)
 now=base;assert.equal(bad.activate(current,next,now),current)
 // While both streams lag, deliberate backlog resets must be staggered.
 now=base+100;current.tick(next,now)
 now+=250;current.tick(next,now)
 current.lanes.forEach(l=>{fresh(l,next,9);l.book.staleSince=now})
 now+=1600;current.tick(next,now)
 assert(!current.lanes[0].socket&&current.lanes[1].socket)
 assert.equal(current.select(now),null)
 now+=750;current.tick(next,now)
 assert(current.lanes[0].socket&&!current.lanes[1].socket)
 current.close('shutdown')
 console.log('Warm rollover, dual sockets, stale isolation, delayed metadata, fallback, staggered retries OK')
}

{
 const opt={limit:500,dual:false,relay:null,fault:()=>{},onPrint:()=>{},onClose:()=>{}}
 const retry=new MarketFeeds(opt)
 const lane=retry.lanes[0]
 for(let i=0;i<6;i++){
   retry.tick(meta,now)
   snap(lane.socket,10);delta(lane.socket,11)
   now+=2000
   retry.disconnect(lane,'nex_backlog')
   assert(lane.next-now>=400&&lane.next-now<550)
   now=lane.next
 }
 for(let i=0;i<6;i++){
   retry.tick(meta,now)
   retry.disconnect(lane,'book_disconnect')
   if(i===5)assert(lane.next-now>=8000&&lane.next-now<8150)
   now=lane.next
 }
 retry.close()
 console.log('Backlog retry bounded, network failure backoff preserved')
}
