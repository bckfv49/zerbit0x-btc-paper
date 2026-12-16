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
now+=749;pool.tick(meta,now,false);assert.equal(sockets.length,1)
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
assert.equal(pool.staleAt,null)
assert.equal(pool.health.conflicts,0)
assert.deepEqual(pool.counts,{priced:1,skipped:1})
pool.tick({...meta},now,false)
assert.equal(sockets.length,3)
snap(a,30);assert.equal(pool.select(now),null)
pool.close('shutdown')
console.log('OK: isolated lanes, failover, pinning, gaps, epochs, timer cancellation and window rollover')
