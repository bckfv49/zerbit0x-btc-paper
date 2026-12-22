// Read-only parity monitor on the local public relay. Does not connect to any
// exchange, user socket, service control, wallet or ledger.
import net from 'node:net'
import {createInterface} from 'node:readline'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
import {Books} from '../opt/zerbit-competition/nex-book.mjs'
import {native,upgradeBooks,counters} from '../opt/pulse-book/engine.mjs'
assert(native)
const Rust=upgradeBooks(Books),start=Date.now(),end=start+Number(process.argv[2]||120)*1000
let sessions=0,frames=0,depths=0,ready=0,errors=0
// Count rejections per message, independently of the wall-clock readiness
// on the dashboard. Never round a future exchange timestamp into the past.
const rejected={blocked:0,future:0,cursor:0,age:0,asymmetry:0,empty:0}
const aheadMs=new Uint32Array(101)
function reject(book,t){
 const [u,d]=book.books,[x,y]=book.cursors
 if(!u||!d)return 'empty'
 if(book.blocked)return 'blocked'
 const lead=Math.max(u.t,d.t)-t
 if(lead>0){aheadMs[Math.min(lead,100)]++;return 'future'}
 if(x?.epoch!==y?.epoch||x?.seq!==y?.seq)return 'cursor'
 if(book.age(t)>book.limit)return 'age'
 if(Math.abs(u.ask+d.bid-1)>=1e-7||Math.abs(u.bid+d.ask-1)>=1e-7)return 'asymmetry'
 return 'empty'
}
while(Date.now()<end){
 const sock=net.createConnection('/run/zerbit-competition/public-feed.sock')
 const timeout=setTimeout(()=>sock.destroy(),Math.max(1,end-Date.now()))
 let a,b
 try{
  const lines=createInterface({input:sock,crlfDelay:Infinity})
  // A local relay reset or deadline may destroy the socket without EOF.
  sock.once('close',()=>lines.close())
  for await (const raw of lines){
   const t=Date.now(),parsed=JSON.parse(raw),values=Array.isArray(parsed)?parsed:[parsed]
   if(!a){
     assert.equal(values.length,2)
     const meta={condition:values[0].market,tokens:values.map(x=>x.asset_id)}
     a=new Books(meta);b=new Rust(meta);sessions++
   }
   let left,right
   try{for(const x of values)a.read(x,t)}catch(e){if(!a.failed)throw e;left=e.message}
   try{if(!b.ingest(Buffer.from(raw),t))for(const x of values)b.read(x,t)}catch(e){if(!b.failed)throw e;right=e.message}
   assert.equal(left,right)
   if(left){errors++;break}
   frames++
   assert.equal(a.ready(t),b.ready(t));assert.equal(a.age(t),b.age(t))
   if(b.ready(t))ready++
   else rejected[reject(a,t)]++
   for(const i of [0,1]){
    assert.equal(a.cursors[i]?.seq,b.cursors[i]?.seq)
    assert.equal(a.cursors[i]?.epoch,b.cursors[i]?.epoch)
    assert.equal(a.books[i]?.ask,b.books[i]?.ask)
    assert.equal(a.books[i]?.bid,b.books[i]?.bid)
    if(frames%223===0||values.length>1){
      depths++
      assert.deepEqual(a.levels(i,t,true),b.levels(i,t,true))
      assert.deepEqual(a.books[i]?.BUY,b.books[i]?.BUY)
      assert.deepEqual(a.books[i]?.SELL,b.books[i]?.SELL)
    }
   }
   if(Date.now()>=end)break
  }
 }catch(e){if(!['ECONNRESET','EPIPE','ENOENT','ECONNREFUSED'].includes(e.code))throw e}
 finally{clearTimeout(timeout);sock.destroy()}
 await delay(120)
}
assert(frames>100&&sessions>0&&depths>1&&counters.demotions===0&&counters.deltas>50)
assert.equal(ready+Object.values(rejected).reduce((a,b)=>a+b,0),frames)
const futureMs=Object.fromEntries(Array.from(aheadMs.entries()).filter(([,n])=>n))
console.log(JSON.stringify({start,end:Date.now(),sessions,frames,depths,ready,rejected,futureMs,errors,counters}))
