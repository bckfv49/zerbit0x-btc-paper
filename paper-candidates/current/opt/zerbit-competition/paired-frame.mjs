import {isDeepStrictEqual} from 'node:util'

// The publisher sees the raw frame after Books has reduced rows to maps.
// Check repeated prices here, before exporting a synthetic snapshot.
function snapshotSide(rows){
 if(!Array.isArray(rows))return null
 const levels=new Map()
 for(const row of rows){
  const p=+row?.price,n=+row?.size
  if(!(p>0&&p<1&&row.size!=null&&row.size!==''&&Number.isFinite(n)&&n>=0)||
      levels.has(p)&&levels.get(p)!==n)return null
  levels.set(p,n)
 }
 return levels
}

// Per token a cursor advances once. Books ignores older rows, so check the
// raw path before treating a matching pair of final books as evidence.
// Keep only one cursor per token, including across buffered socket frames.
export function scanPair(items,meta,last,visit,onSnapshot,history=null,onOld){
 // On a fresh socket the old depth is never a starting book. Only its
 // per-epoch floor and a reference for verifying an equal snapshot survive.
 function previous(i,epoch){
  if(history&&!last[i]){
   const floor=history[i].get(epoch)
   if(floor)last[i]=floor
  }
  return last[i]
 }
 for(const x of items){
  if(x?.market!==meta.condition)continue
  if(x.event_type==='book'){
   const i=meta.tokens.indexOf(x.asset_id)
   if(i<0||typeof x.epoch!=='string'||!x.epoch||!Number.isSafeInteger(x.seq)||x.seq<0)return false
   const prev=previous(i,x.epoch)
   if(prev?.epoch===x.epoch&&(x.seq<prev.seq||prev.recover&&x.seq===prev.seq)){onOld?.(x);continue}
   const snapshot=[snapshotSide(x.bids),snapshotSide(x.asks)]
   if(!snapshot[0]||!snapshot[1])return false
   if(history&&prev&&prev.epoch!==x.epoch)return false
   if(history&&prev&&+x.timestamp<prev.t)return false
   const repeat=prev?.epoch===x.epoch&&x.seq===prev.seq&&!prev.recover
   if(repeat&&!isDeepStrictEqual(prev.depth??prev.snapshot,snapshot))return false
   // A previous connection provides a floor, never a live base.
   const same=repeat&&prev.t===+x.timestamp&&(!history||!!prev.depth)
   if(!same){
    last[i]={epoch:x.epoch,seq:x.seq,snapshot,t:+x.timestamp}
    if(history)last[i].depth=snapshot
   }
   onSnapshot?.(i,same,x)
   continue
  }
  if(x.event_type!=='price_change')continue
  const t=+x.timestamp
  if(!Number.isSafeInteger(t)||t<=0||!Array.isArray(x.price_changes))return false
  for(const v of x.price_changes){
   const i=meta.tokens.indexOf(v?.asset_id)
   if(i<0||!v.epoch||!Number.isSafeInteger(v.seq)||v.seq<1)return false
   const prev=previous(i,v.epoch),price=+v.price,size=+v.size
   if(!(price>0&&price<1&&v.size!=null&&v.size!==''&&Number.isFinite(size)&&size>=0)||
      (v.side!=='BUY'&&v.side!=='SELL'))return false
   if(history&&prev&&prev.epoch!==v.epoch)return false
   if(history&&!prev?.depth){
    if(prev&&v.seq<=prev.seq)onOld?.(x)
    // Books may have skipped this delta. An older snapshot is not a base.
    if(!prev||v.seq>=prev.seq)last[i]={epoch:v.epoch,seq:v.seq,recover:true,t:Math.max(t,prev?.t??0)}
    continue
   }
   if(prev&&prev.epoch===v.epoch&&v.seq<=prev.seq){
    if(v.seq!==prev.seq||prev.snapshot||prev.t!==t||prev.side!==v.side||
       prev.price!==price||prev.size!==size)return false
    continue
   }
   if(visit&&!visit(i,v,t))return false
   last[i]={epoch:v.epoch,seq:v.seq,t,side:v.side,price,size}
   if(history){
    // Publisher only. Preserve the pre-replacement depth even if Books
    // has already overwritten the old maps (including the native path).
    if(v.seq!==prev.seq+1)return false
    const depth=last[i].depth=prev.depth,side=depth[v.side==='BUY'?0:1]
    if(size===0)side.delete(price)
    else side.set(price,size)
   }
  }
 }
 return true
}
