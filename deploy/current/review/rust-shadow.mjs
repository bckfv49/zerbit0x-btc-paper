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
while(Date.now()<end){
 const sock=net.createConnection('/run/zerbit-competition/public-feed.sock')
 const timeout=setTimeout(()=>sock.destroy(),Math.max(1,end-Date.now()))
 let a,b
 try{
  for await (const raw of createInterface({input:sock,crlfDelay:Infinity})){
   const t=Date.now(),parsed=JSON.parse(raw),values=Array.isArray(parsed)?parsed:[parsed]
   if(!a){
     assert.equal(values.length,2)
     const meta={condition:values[0].market,tokens:values.map(x=>x.asset_id)}
     a=new Books(meta);b=new Rust(meta);sessions++
   }
   let left,right
   try{for(const x of values)a.read(x,t)}catch(e){if(!a.failed)throw e;left=e.message}
   try{if(!b.ingest(raw,t))for(const x of values)b.read(x,t)}catch(e){if(!b.failed)throw e;right=e.message}
   assert.equal(left,right)
   if(left){errors++;break}
   frames++
   assert.equal(a.ready(t),b.ready(t));assert.equal(a.age(t),b.age(t))
   if(b.ready(t))ready++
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
console.log(JSON.stringify({start,end:Date.now(),sessions,frames,depths,ready,errors,counters}))
