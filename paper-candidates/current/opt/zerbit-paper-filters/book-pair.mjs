// Legacy experiments still use their original quote shape and direct RTT.
// Share the validated NEX reader, not the trading state or the network socket.
import {Books} from '../zerbit-competition/nex-book.mjs'

import {upgradeBooks} from '../pulse-book/engine.mjs'
const ActiveBooks=upgradeBooks(Books)

export function startPair(m){
  m.depth=new ActiveBooks(m,500,m.start*1000-300000)
  m.rest=m.recent=null
  const d=m.depth
  m.books=[0,1].map(i=>({ready:false,
    get bids(){return d.books[i]?.BUY},
    get asks(){return d.books[i]?.SELL}
  }))
  // A known gap stays latched across retries until a coherent pair arrives.
}
export function invalidate(m){
  m.awaitPair=true
  m.rest=m.recent=null
  for(const b of m.books)b.ready=false
}
export function applyDepth(m,o,t){
  const d=m.depth
  const prior=d.snapshots
  try{d.read(o,t)}catch(error){
    invalidate(m)
    throw error
  }
  return sync(m,d,t,prior)
}
// Only used for a single matching book/delta. Other frame shapes and events
// still go through the original handler, including its timestamp guard.
export function rawDepth(m,raw,t){
  const d=m.depth,prior=d.snapshots
  try{
    if(!d.ingest?.(raw,t))return null
  }catch(error){invalidate(m);throw error}
  return sync(m,d,t,prior)
}
function sync(m,d,t,prior){
  const ok=!!d.cursors[0]&&!!d.cursors[1]&&d.synced(t)
  for(let i=0;i<2;i++){
    const current=d.books[i],out=m.books[i]
    out.ready=ok
    if(!current)continue
    const cursor=d.cursors[i]
    // Snapshot replacement can otherwise reset an epoch or hide a gap
    // without going through the sequential delta checks.
    const fault=current.t>t||current.t<out.event||current.rx<out.recv?'bad_time':
      out.epoch&&out.epoch!==cursor?.epoch?'nex_epoch':
      out.epoch&&cursor.seq>out.seq+1&&d.snapshots>prior?'nex_gap':null
    if(fault){
      d.failed=true;d.broken++;invalidate(m)
      throw Error(fault)
    }
    out.epoch=cursor?.epoch
    out.seq=cursor?.seq
    out.event=current.t
    out.recv=current.rx
    out.bid=current.bid
    out.ask=current.ask
  }
  if(ok)m.awaitPair=false
  else if(d.blocked||d.failed)invalidate(m)
  return d.snapshots-prior
}
export function canQuote(m,at){
  return !m.awaitPair&&!!m.depth?.ready(at)&&m.books.every(b=>b.ready&&
    at>=b.event&&at>=b.recv&&at-b.recv<=500&&at-b.event<=500&&b.bid<b.ask&&b.asks.size>0)
}
