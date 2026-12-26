import {gridReason,timeProof,onGrid,checkedPair,checkedTickRejection} from '../zerbit-competition/execution-clock.mjs'
import {asSell,consumePrint,validAhead} from '../zerbit-competition/prints.mjs'
import {take} from './base/replica-rules.mjs'
import {probe} from './base/paired-core.mjs'
import {remainder} from './base/nex-book.mjs'
import {profiles,cancelRisk} from './rules.mjs'
import {execute as executeDepth} from '../zerbit-competition/depth.mjs'

// A persisted proof is applied with the original market parameters, never a later book.
export function applyFrozen(ledger,rows){
 const seen=new Set()
 for(const {id,proof,print} of rows){
  const o=ledger.open.find(x=>x.id===id)
  if(!o||seen.has(id))throw Error('invalid order in release')
  seen.add(id)
  if(print){
   if(!o.live||o.epoch!==print.epoch)throw Error('unmatched print')
   if(print.reset){ledger.end(o,'epoch_reset',{at:print.ms});continue}
   o.ahead=print.ahead;o.lastPrintMs=print.ms
   if(print.n>0)ledger.maker(o,print.ms,print.n,print.mid,true,print.received)
   else ledger.put(o)
   continue
  }
  if(!o.waiting||o.release!==proof.at||!(proof.observedAt>=proof.at))
   throw Error('unmatched release proof')
  const meta={condition:o.condition,end:o.market+300,min:o.min,rate:o.rate}
  mature(ledger,o,proof,meta,executeDepth)
 }
}
export function risk(ledger,o,now,price,frame){
 if(!profiles[o.model].safe||(!o.live&&!o.waiting)||o.cancelAt)return
 const why=cancelRisk(o,frame,price)
 if(!why)return
 // Decision is immediate. A cancel is not retroactive, fills may still win the race.
 o.cancelAt=now+50;o.cancelReason=why;o.requested=now
 ledger.put(o)
}
// This is an internal simulated cancel. A transport error named 'feed'
// or 'adverse' is not an acknowledgement of that cancel.
function riskCancel(o){
 return profiles[o.model]?.safe===true&&['feed','adverse','probability'].includes(o.cancelReason)&&
   Number.isSafeInteger(o.requested)&&o.requested>=o.at&&o.cancelAt===o.requested+50
}
export function mature(ledger,o,v,m,execute=null){
 if(!o.waiting)return
 o.waiting=false
 const modern=o.placedStep!=null
 // Only a positive outcome at a validated branch can release this order.
 // No rejection can be inferred from a new or unrecognised reason code.
 const stop=(reason,confirmed=false)=>ledger.end(o,reason,{confirmed,at:v.observedAt})
 o.observed=v.observedAt;o.seq=v.seq;o.epoch=v.epoch;o.age=v.age
 if(modern)Object.assign(o,{fillStep:v.step,bookTime:v.bookTime,received:v.received,confirmationLag:v.observedAt-v.at})
 if(v.reason||!v.levels?.length){
  if(modern&&v.levels==null&&v.reason==='off_tick'&&checkedTickRejection(o,v,m)){
   o.offTickProof=v.offTickProof
   return stop('off_tick',true)
  }
  return stop(v.reason||'book')
 }
 // Frozen rows predating placedStep retain the original replay contract.
 if(modern){
  if(!Array.isArray(v.levels)||v.levels.some((r,i)=>!Array.isArray(r)||r.length!==2||
   !Number.isFinite(r[1])||r[1]<=0||i>0&&v.levels[i-1][0]>=r[0]))return stop('unverified_book')
  const limit=o.order.maxPrice
  const reason=!onGrid(limit,o.placedStep)?'off_tick':gridReason(limit,v.step,v.levels)||
    timeProof({placed:o.at,target:v.at,observed:v.observedAt,received:v.received,bookTime:v.bookTime})
  if(reason)return stop(reason)
  if(m.condition!==o.condition||v.at!==o.release||v.at>=m.end*1000)return stop('roll')
  if(!checkedPair(o,v,m,v)||v.pairTimes[o.side]?.[0]!==v.bookTime||
     v.pairTimes[o.side]?.[1]!==v.received)return stop('unverified_book')
  if(o.cancelAt!=null&&(!riskCancel(o)||o.cancelAt===v.at))return stop('unverified_cancel')
 }
 if(o.cancelAt&&o.cancelAt<=v.at)return stop(o.cancelReason,riskCancel(o))
 if(m.condition!==o.condition||v.at!==o.release||v.at>=m.end*1000)return stop('roll')
 const a=profiles[o.model],cap=o.order.maxPrice
 o.arrival=v.levels[0][0]
 if(o.post&&o.arrival<=cap+1e-8)return stop('post_only',true)
 if(!o.post){
  // One independent account cannot buy the same displayed asks twice.
  // Releases complete in order. Never project a second fill on a consumed
  // snapshot, even if a different leg or timer produced the request.
  if(v.seq!=null&&ledger.active(o.model,o.market).some(other=>
   other!==o&&other.side===o.side&&other.taken>0&&other.seq===v.seq&&
   (other.epoch==null||other.epoch===v.epoch))){
    // Duplicate depth excludes another taker hit, not a remainder resting.
    if(modern&&o.partial)return stop('unverified_queue')
    return stop('depth_consumed',true)
  }
  // The original four-argument path is retained for historical replays.
  const match=levels=>o.partial?{fill:take(levels,m.rate)}:probe(levels,o.order,m.rate,m.min)
  const result=execute?execute(o,ledger.active(o.model,o.market),v.levels,match):match(v.levels)
  const z=result.fill
  if(modern&&result.reason&&!['cap_or_depth','depth_consumed'].includes(result.reason))return stop(result.reason)
  if(result.reason==='depth_consumed'&&!o.partial)return stop(result.reason,true)
  if(z){ledger.hit(o,z);o.taken=z.qty}
  if(!o.partial||!remainder(o.qty,m.min))return stop(z?'taken':'miss',!!z||result.reason==='cap_or_depth')
 }
 if((modern&&o.queueGap)||!validAhead(v.ahead))return stop('unverified_queue')
 o.live=true;o.ahead=v.ahead;o.initialAhead=v.ahead
 o.until=Math.min(v.at+(a.ttl||3000),m.end*1000)
 ledger.put(o)
}
export function expire(ledger,o,t){
 if(!o.live)return
 if(o.cancelAt&&t>=o.cancelAt)ledger.end(o,o.cancelReason,{confirmed:riskCancel(o)})
 else if(t>=o.until)ledger.end(o,'ttl',{confirmed:true})
}
// A possibly matching print lost before we knew our place in the queue
// prevents a later TTL from certifying no fill. Preserve proven taker fills.
export function queueGap(ledger,o,x,t,usable){
 if(o.placedStep==null||!(o.live||o.waiting&&(o.post||o.partial)))return
 const ms=+x.timestamp,hit=asSell(x,o.tokens,o.side)
 if(Number.isSafeInteger(ms)&&(ms<=o.release||ms>=(o.until??Infinity)||ms>=(o.cancelAt??Infinity)))return
 if(!hit&&o.tokens.includes(x.asset_id)&&['BUY','SELL'].includes(x.side)&&+x.price>0&&+x.price<1)return
 if(hit&&+hit.price>o.order.maxPrice&&+hit.price<1)return
 if(o.waiting){
  if(!o.queueGap){o.queueGap=true;ledger.put(o)}
 }else if(!usable||!hit||!(+hit.size>0&&+hit.size<1e10)||!Number.isSafeInteger(ms)||
    ms>t||t-ms>500||ms<o.lastPrintMs)ledger.end(o,'unverified_queue',{at:t})
}
export function sellPrint(ledger,o,x,t,mid,batch=null){
 if(!o.live||x.market!==o.condition||!Number.isFinite(mid))return
 const ms=+x.timestamp,hit=asSell(x,o.tokens,o.side)
 if(!hit||ms<=o.release||ms>t||t-ms>500||ms>=o.until||ms>=(o.cancelAt??Infinity))return
 const last=o.lastPrintMs
 const v=consumePrint(o,hit,o.tokens[o.side],o.order.maxPrice,o.order.shares-o.qty)
 if(!v)return
 if(batch){
  if(v.n>0||o.ahead!==v.before)batch.push({id:o.id,print:{epoch:o.epoch,ms,n:v.n,mid,ahead:o.ahead,received:t}})
  o.ahead=v.before
  if(last===undefined)delete o.lastPrintMs
  else o.lastPrintMs=last
  return
 }
 if(v.n>0)ledger.maker(o,ms,v.n,mid,false,t)
 else if(o.ahead!==v.before)ledger.put(o)
}
