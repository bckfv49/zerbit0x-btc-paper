// Legacy experiments still use their original quote shape and direct RTT.
// Share the validated NEX reader, not the trading state or the network socket.
import {Books} from '../zerbit-competition/nex-book.mjs'

import {upgradeBooks} from '../pulse-book/engine.mjs'
const ActiveBooks=upgradeBooks(Books)

export function startPair(m){
  m.depth=new ActiveBooks(m,4500,m.start*1000-300000)
  const d=m.depth
  m.books=[0,1].map(i=>({ready:false,
    get bids(){return d.books[i]?.BUY},
    get asks(){return d.books[i]?.SELL}
  }))
  // A known gap stays latched across retries until a coherent pair arrives.
}
export function invalidate(m){
  m.awaitPair=true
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
    out.event=current.t
    out.recv=current.rx
    out.bid=current.bid
    out.ask=current.ask
  }
  if(ok)m.awaitPair=false
  else if(d.blocked||d.failed)m.awaitPair=true
  return d.snapshots-prior
}
export function canQuote(m,at){
  return !m.awaitPair&&m.books.every(b=>b.ready&&at>=b.event&&at-b.recv<=3250&&at-b.event<=4500&&b.bid<b.ask&&b.asks.size>0)
}
