// Public wire format, recovery and redundancy. Offline and deterministic.
import assert from 'node:assert/strict'
import {Decoder} from '../opt/zerbit-competition/wire.mjs'
import {deliver} from '../opt/zerbit-competition/delivery.mjs'
import {MarketFeeds} from '../opt/zerbit-competition/market-feeds.mjs'
const noop=()=>{}, t=1797450030000
function frame(id,kind,msg){
 const b=Buffer.alloc(Buffer.byteLength(msg)+17)
 b.writeUInt32LE(b.length-17)
 b.writeUInt32LE(id,4)
 b.writeBigUInt64LE(BigInt(t),8)
 b[16]=kind
 b.write(msg,17)
 return b
}
const msg='hello🔥',stream=Buffer.concat([frame(41,1,''),frame(41,2,msg),frame(42,3,'done')])
for(let n=1;n<=stream.length;n++){
 const frames=[],d=new Decoder((...p)=>frames.push(p),()=>assert.fail('framing error'))
 for(let i=0;i<stream.length;i+=n)d.read(stream.subarray(i,i+n))
 assert.deepEqual(frames,[[41,1,'',t],[41,2,msg,t],[42,3,'done',t]])
}
for(const bad of [frame(2,0,''),frame(4,4,''),Buffer.alloc(17,255)]){
 let invalid=false
 new Decoder(()=>assert.fail(),()=>invalid=true).read(bad)
 assert.equal(invalid,true)
}
function attempt({cause='watermark_timeout',mutate=noop,broken=noop,alt={},other,paused=false}={}){
 const lanes=[0,1,2].map(lane=>{
  const book={lane,limit:500,meta:{condition:'c'},cursors:[0,1].map(()=>({epoch:'a',seq:7})),broken:0,synced:()=>true}
  const release={guard:{blocked:()=>paused},add(b,s,at,delay,oneSided,cb,commit){
    assert.equal(b,book);assert.equal(delay,175);assert.equal(at,t);assert.equal(s,1);assert.equal(oneSided,false)
    this.finish=x=>{cb(x);commit?.()}
  }}
  return {book,release}
 })
 const pool={health:{},lanes,live:b=>lanes[b.lane].book===b,release:b=>lanes[b.lane].release}
 const [p,a,z]=lanes
 let res,commits=0
 mutate(a.book,p.book)
 deliver(pool,p.book,1,t,175,false,(r,b)=>{assert(!res);res={r,b}},()=>commits++)
 const ok={at:t+175,observedAt:t+225,epoch:'a',seq:12,ahead:2,levels:[[.45,7]]}
 a.release.finish?.({...ok,...alt})
 if(other)z.release.finish({...ok,...other})
 assert.equal(res,undefined)
 broken(p.book,a.book)
 p.release.finish(cause?{reason:cause,at:t+175,observedAt:t+676}:{...ok,levels:[[.47,1]]})
 assert.equal(commits,1)
 return res
}
const good=attempt()
assert.equal(good.b.lane,1)
assert.equal(good.r.confirmedAt,t+225)
assert.equal(good.r.observedAt,t+676)
assert.equal(good.r.backup,true)
assert.equal(attempt({other:{}}).r.backup,true)
assert.deepEqual(attempt({cause:null}).r.levels,[[.47,1]])
for(const cause of ['no_book','unverified_book','expired','disconnect','market_paused','watermark_late','shutdown'])
 assert.equal(attempt({cause}).r.reason,cause)
for(const alt of [{seq:6},{epoch:'z'},{at:t+176},{observedAt:t+676},{observedAt:t+174},{levels:[]},{reason:'no_book'}])
 assert.equal(attempt({alt}).r.reason,'watermark_timeout')
for(const mutate of [b=>b.cursors[1].epoch='b',b=>b.meta.condition='b',b=>b.cursors[1].seq=8,b=>b.synced=()=>false])
 assert.equal(attempt({mutate}).r.reason,'watermark_timeout')
for(const broken of [b=>b.broken++,(p,b)=>b.broken++,p=>p.blocked=true,(p,b)=>b.failed=true,p=>p.cursors[1].seq=14])
 assert.equal(attempt({broken}).r.reason,'watermark_timeout')
for(const other of [{levels:[[.45,6]]},{levels:[[.46,7]]},{ahead:3},{seq:13}])
 assert.equal(attempt({other}).r.reason,'watermark_timeout')
assert.equal(attempt({paused:true}).r.reason,'watermark_timeout')
const sockets=[],meta={condition:'test',tokens:['u','d']}
let now=t
Date.now=()=>now
globalThis.WebSocket=class{
 constructor(){sockets.push(this);this.readyState=1}
 close(){this.readyState=3}
 send(){}
 snap(seq,p=.4){
  this.onmessage({data:JSON.stringify(meta.tokens.map((asset_id,i)=>({asset_id,market:'test',event_type:'book',epoch:'z',seq,timestamp:now,
   bids:[{price:i?.5:p,size:10}],asks:[{price:i?1-p:.5,size:10}]})))})
 }
}
const pool=new MarketFeeds({limit:500,dual:true,third:true,onClose:noop,onPrint:noop,fault:noop})
for(let i=0;i<3;i++){now=t+250*i;pool.tick(meta,now);assert.equal(sockets.length,i+1)}
sockets[2].snap(5);pool.tick(meta,now)
assert.equal(pool.select(now).lane,2)
assert.equal(pool.health.thirdOnly,1)
sockets[1].snap(5,.39)
assert.equal(pool.select(now),null)
sockets[1].snap(6);assert.equal(pool.select(now).lane,1)
sockets[0].snap(6,.39);assert.equal(pool.select(now),null)
pool.close('shutdown')
assert(sockets.every(s=>s.readyState===3))
console.log('OK: wire framing, proof deadlines, fail-closed recovery, lane isolation, no price selection')

// Detect queued old messages even though a channel stays very active. A
// resting order, pending proof or relay subscription must never be replaced.
const staged=new MarketFeeds({limit:500,dual:true,third:true,onClose:noop,onPrint:noop,fault:noop})
const current={...meta,start:Math.floor(now/300000)*300}
for(let i=0;i<3;i++){now+=250;staged.tick(current,now)}
for(const [i,l] of staged.lanes.entries()){
 l.socket.snap(8-i)
 l.book.sequenced=4
}
now+=158
for(const l of staged.lanes)l.book.last=now
const chosen=staged.select(now),n=sockets.length
staged.relayBook=staged.lanes[1].book
staged.pinned=b=>b.lane===2
staged.tick(current,now)
assert.equal(sockets.length,n)
staged.pinned=null
const pending=staged.lanes[2].release.pending
pending.add({})
staged.tick(current,now)
assert.equal(sockets.length,n)
pending.clear()
staged.tick(current,now)
assert.equal(sockets.length,n+1)
assert.equal(staged.lanes[2].socket,sockets.at(-1))
assert.equal(staged.select(now),chosen)
assert.equal(staged.health.refreshed,1)
staged.close('shutdown')
console.log('OK: staggered idle-only refresh, primary and orders preserved')


// Warm transport: never feed it into a decision, validate independent seq,
// require both outcomes at the target, reject a late snapshot and a gap.
globalThis.WebSocket.prototype.wake=function(){return this.readyState===1}
function testPark(mode){
 const c=new MarketFeeds({limit:500,dual:true,third:true,standby:true,onClose:noop,onPrint:noop,fault:noop})
 const at=now=t+3000
 const meta={condition:'test',tokens:['u','d'],start:Math.floor(at/300000)*300}
 c.tick(meta,now)
 c.lanes[0].socket.snap(10)
 const primary=c.select(at),spare=c.spare,s=spare.socket
 assert.equal(spare.book.last,0)
 assert(c.arm(at))
 assert(!c.arm(at))
 let result
 deliver(c,primary,0,at,175,false,(r,b)=>result={r,b},undefined,true)
 let second
 if(mode==='ok'){
   now+=9
   assert.equal(c.arm(now),false)
   deliver(c,primary,0,at+9,175,false,(r,b)=>second={r,b},undefined,true)
   assert.equal(spare.release.pending.size,2)
   assert.equal(c.health.sharedStandby,1)
   // Non-Fast and unrelated later attempts cannot join the parked lane.
   deliver(c,primary,0,at+9,175,false,()=>{},undefined,false)
   deliver(c,primary,0,at+351,175,false,()=>{},undefined,true)
   assert.equal(spare.release.pending.size,2)
   now=at
 }
 function delta(seq){
  s.onmessage({data:JSON.stringify({market:'test',event_type:'price_change',timestamp:now,
    price_changes:meta.tokens.map((asset_id,i)=>({asset_id,epoch:'z',seq,price:i?.6:.4,side:i?'SELL':'BUY',size:11}))})})
 }
 now+=mode==='late'?178:46
 s.snap(11)
 assert.equal(c.select(now),primary)
 if(mode!=='late'){
   now+=28
   delta(mode==='gap'?15:12)
 }
 if(mode==='ok'){
   now=at+180;delta(13) // past the first target but BEFORE the second
   now=at+205;delta(14)
 }else if(mode==='late'){now=at+205;delta(12)}
 assert.equal(result,undefined)
 now=at+676
 const rel=c.release(primary),[job]=rel.pending
 rel.finish(job,now,null,'watermark_timeout')
 if(mode==='ok'){
   assert.equal(result.b.lane,3)
   assert.equal(result.r.seq,12)
   assert.equal(result.r.confirmedAt,at+180)
   assert.equal(result.r.observedAt,at+676)
   assert.equal(c.health.standbyRescued,1)
   now=at+685
   rel.finish([...rel.pending][0],now,null,'watermark_timeout')
   assert.equal(second.r.seq,13)
   assert.equal(second.r.at,at+184)
   assert.equal(second.r.confirmedAt,at+205)
   assert.equal(second.b.lane,3)
   assert.equal(c.health.standbyRescued,2)
   assert.deepEqual(result.r.levels,[[.5,10]])
   assert.equal(c.select(now),null)
 }else assert.equal(result.r.reason,'watermark_timeout')
 c.close('shutdown')
 assert.equal(s.readyState,3)
}
for(const mode of ['ok','late','gap','unconfirmed'])testPark(mode)
console.log('OK: warm parked socket never drives decisions, exact deadline and sequence required')
