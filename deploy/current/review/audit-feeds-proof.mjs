// The simulated venue deadline is fixed. Delivery time varies independently.
import assert from 'node:assert/strict'
import {Books} from '../opt/zerbit-competition/nex-book.mjs'
import {Releases} from '../opt/zerbit-competition/release.mjs'
import {Releases as AB} from '../opt/pulse-ab/base/release.mjs'
import {Releases as Five} from '../opt/pulse-five/base/release.mjs'
import {MarketFeeds} from '../opt/zerbit-competition/market-feeds.mjs'
import {deliver} from '../opt/zerbit-competition/delivery.mjs'
import {native,upgradeBooks} from '../opt/pulse-book/engine.mjs'
assert.equal(AB,Releases);assert.equal(Five,Releases)
const market='m',tokens=['up','down'],meta={tokens,condition:market}
const base=1797414900000,t=base+110000
const snap=(i,at,seq=42,epoch='e')=>({market,asset_id:tokens[i],epoch,seq,event_type:'book',timestamp:String(at),
 bids:[{price:i?.57:.42,size:60}],asks:[{price:i?.58:.43,size:60}]})
const update=(seq,time,size=25,epoch='e')=>({market,timestamp:String(time),event_type:'price_change',
 price_changes:tokens.map((asset_id,i)=>({asset_id,epoch,seq,price:i?.57:.43,side:i?'BUY':'SELL',size}))})
const late=[[update(43,t+70),t+1270],[update(44,t+245,99),t+1445]]
const stamp=(b,at=t-50)=>{for(const i of [0,1])b.read(snap(i,at),at+20)}
for(const C of [Books,...(native?[upgradeBooks(Books)]:[])]){
 function run(frames,{wait=5000,initial=t-50,signal=t,guard}={}){
  const b=new C(meta),rel=new Releases(guard,{wait})
  stamp(b,initial)
  let result,commits=0
  rel.add(b,0,signal,175,false,v=>{assert(!result);result=v},()=>commits++)
  try{
   for(const [x,rx] of frames){
    const raw=JSON.stringify(x)
    if(!rel.ingest(b,raw,rx))rel.read(b,x,rx)
   }
  }catch(e){if(!b.failed)throw e;rel.cancel(signal+100,e.message)}
  rel.cancel(signal+5200,'unproven')
  assert.equal(commits,1)
  assert.equal(rel.pending.size,0)
  return result
 }
 const proof=run(late)
 assert.equal(proof.at,t+175);assert.equal(proof.observedAt,t+1445)
 assert.equal(proof.age,105);assert.equal(proof.seq,43)
 assert.deepEqual(proof.levels,[[.43,25]])
 const prompt=run([[update(43,t+70),t+90],[update(44,t+245,99),t+250]])
 assert.deepEqual(prompt.levels,proof.levels)
 assert.equal(run(late,{wait:null}).reason,'watermark_late')
 const unchanged=[[update(43,t+201,10),t+245]]
 assert.equal(run(unchanged,{wait:null}).reason,'pre_signal_book')
 assert.deepEqual(run(unchanged).levels,[[.43,60]])
 // Waiting longer never widens the decision or venue-price freshness limit.
 assert.equal(run(unchanged,{initial:t-700}).reason,'unverified_book')
 assert.equal(run(unchanged,{initial:t-400}).reason,'unverified_book')
 assert.equal(run(late,{guard:{blocked:()=> 'not_accepting'}}).reason,'not_accepting')
 assert.equal(run([[update(43,t+175,11),t+210],[update(44,t+176,22),t+230]]).levels[0][1],11)
 assert.equal(run([[update(43,t+201),t+5175]]).seq,42)
 assert.equal(run([[update(43,t+201),t+5176]]).reason,'watermark_late')
 assert.equal(run([[{event_type:'last_trade_price',market,timestamp:t+176},t+210]]).reason,'unproven')
 assert.equal(run([[update(42,t+190),t+220]]).reason,'unproven')
 assert.equal(run([[update(44,t+190),t+220]]).reason,'nex_gap')
 assert.equal(run([[update(43,t+190,10,'z'),t+220]]).reason,'nex_epoch')
 assert.equal(run([[update(43,t+100),t+150],[update(44,t+98),t+200],[update(45,t+190),t+220]]).reason,'time_regression')
 assert.equal(run([[update(43,t+100),t+99],[update(44,t+190),t+220]]).reason,'future_book')
 for(const [seq,epoch,reason] of [[43,'z','epoch_reset'],[45,'e','snapshot_jump']]){
  const frames=[0,1].map(i=>[snap(i,t+60,seq,epoch),t+90])
  assert.equal(run([...frames,[update(seq+1,t+190,10,epoch),t+220]]).reason,reason)
 }
 const end=base+300000
 assert.equal(run([[update(43,end-100),end+5]],{signal:end-300,initial:end-310}).reason,'expired')
}

// A disconnected lane can never donate its old proof. The reconnected one
// must establish a new pair. A timely backup can rescue a primary timeout.
const clock=Date.now,WS=globalThis.WebSocket
let time=t
Date.now=()=>time
globalThis.WebSocket=class{
 readyState=1
 send(){}
 close(){this.readyState=3}
 emit(x){this.onmessage({data:JSON.stringify(x)})}
}
const failures=[]
const pool=new MarketFeeds({limit:500,proofWait:5000,dual:true,fault:x=>failures.push(x),onPrint(){},onClose(){}})
try{
 pool.tick(meta,time)
 const lane=pool.lanes[0],old=lane.socket
 old.emit([snap(0,time),snap(1,time)])
 let result
 lane.release.add(lane.book,0,time,175,false,v=>result=v)
 time+=220;old.emit(update(44,time))
 assert.equal(result.reason,'disconnect');assert.deepEqual(failures,['nex_gap'])
 assert(!pool.select(time))
 time=lane.next;pool.tick(meta,time)
 const spare=pool.lanes[1]
 old.emit([snap(0,time),snap(1,time)]);assert(!pool.select(time))
 for(const l of [lane,spare])l.socket.emit([snap(0,time),snap(1,time)])
 const decision=time
 result=null
 deliver(pool,lane.book,0,decision,175,false,(v,source)=>result={v,source})
 time+=1300;spare.socket.emit(update(43,decision+75,18))
 time+=200;spare.socket.emit(update(44,decision+230,200))
 assert(!result)
 time=decision+5176
 lane.release.finish([...lane.release.pending][0],time,null,'watermark_timeout')
 assert.equal(result.source,spare.book);assert(result.v.backup)
 assert.equal(result.v.at,decision+175);assert.equal(result.v.confirmedAt,decision+1500)
 assert.deepEqual(result.v.levels,[[.43,18]])
 assert.equal(spare.release.counts.lateProof,1)
 assert.equal(lane.release.counts.reasons.disconnect,1)
 assert.equal(lane.release.counts.reasons.watermark_timeout,1)
}finally{
 pool.close('shutdown');Date.now=clock;globalThis.WebSocket=WS
}
console.log('OK: delayed proof, stale and future books, gap, epoch, rollover, recovery and backup ('+(native?'JS + Rust':'JS')+')')
