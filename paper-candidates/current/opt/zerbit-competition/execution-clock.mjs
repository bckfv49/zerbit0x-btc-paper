// All timestamps are integral Unix milliseconds on the simulated order's path.
// The proving event can arrive later. Its own prices are not eligible.
import {isTick} from './tick-rules.mjs'
export function onGrid(price,step){
 return isTick(step)&&Number.isFinite(price)&&price>0&&price<1&&
   Math.abs(price/step-Math.round(price/step))<=1e-6
}
export function timeProof({placed,target,observed,bookTime,received,step,price,postSignal=false}){
 if(![placed,target,observed,bookTime,received].every(Number.isSafeInteger)||
    placed<0||bookTime<=0||target<placed||observed<target)return 'invalid_clock'
 if(bookTime>received)return 'future_book'
 if(received>target)return 'late_book'
 if(postSignal&&(bookTime<=placed||received<=placed))return 'pre_signal_book'
 if(price!=null&&!onGrid(price,step))return 'off_tick'
 return null
}
// Require a valid two-sided snapshot; do not validate the weighted average as a tick.
export function gridReason(limit,step,levels){
 if(!onGrid(limit,step))return 'off_tick'
 if(levels?.some(([p])=>!onGrid(p,step)))return 'off_tick_book'
 return null
}
// Same time/market checks for normal quotes and step-change refusals.
// The websocket path already checks the pair. Re-check the saved evidence
// so a partial record cannot turn into a proven miss on recovery.
export function checkedPair(o,v,m,x){
 return m.condition===o.condition&&v.at===o.release&&v.observedAt<m.end*1000&&v.observedAt-v.at<=5000&&
  typeof x.epoch==='string'&&x.epoch.length>0&&Number.isSafeInteger(x.seq)&&x.seq>=0&&
  // Books.synced(target) certifies freshness against the source limit at freeze.
  Array.isArray(x.pairTimes)&&x.pairTimes.length===2&&x.pairTimes.every(pair=>
   Array.isArray(pair)&&pair.length===2&&
   !timeProof({placed:o.at,target:v.at,observed:v.observedAt,bookTime:pair[0],received:pair[1]}))
}
// A rejection must describe both tokens and both sides of the PRE-update book.
// Quantities are not needed to check the price grid. Explicit indices also reject holes.
export function validPriceGrids(grids,step){
 return Array.isArray(grids)&&grids.length===2&&[0,1].every(i=>{
  const sides=grids[i]
  return Array.isArray(sides)&&sides.length===2&&[0,1].every(k=>{
   const prices=sides[k]
   if(!Array.isArray(prices)||!prices.length)return false
   for(const p of prices)if(!onGrid(p,step))return false
   return true
  })
 })
}
export function checkedTickRejection(o,v,m){
 const x=v.offTickProof,w=x?.watermark
 if(!x||!w||v.reason!=='off_tick'||v.levels!=null||v.fill||v.resting)return false
 if(!o.condition||x.market!==o.condition||x.placedAt!==o.at||x.target!==o.release||
    o.placedStep!==x.placedStep||x.limit!==o.order.maxPrice||!onGrid(x.limit,o.placedStep)||
    x.step!==v.step||!isTick(x.step)||onGrid(x.limit,x.step))return false
 // REST refinements have a local receive time but may have no exchange time.
 if(!Number.isSafeInteger(x.gridRx)||x.gridRx<o.at||x.gridRx>v.at)return false
 if(x.tickAt!=null&&(!Number.isSafeInteger(x.tickAt)||x.tickAt<0||x.tickAt>v.at))return false
 if(!checkedPair(o,v,m,x)||x.epoch!==o.placedEpoch||
    !Number.isSafeInteger(o.placedSeq)||o.placedSeq<0||x.seq<o.placedSeq)return false
 // Both services use Books(..., 500). Recheck the same bound on persisted evidence.
 if(![0,1].every(i=>x.pairTimes[i]&&v.at-x.pairTimes[i][0]<=500))return false
 return w.epoch===x.epoch&&Number.isSafeInteger(w.seq)&&w.seq===x.seq+1&&
  Number.isSafeInteger(w.at)&&w.at>v.at&&w.at<=v.observedAt&&validPriceGrids(x.grids,x.step)
}
