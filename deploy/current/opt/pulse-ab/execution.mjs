import {take} from './base/replica-rules.mjs'
import {probe} from './base/paired-core.mjs'
import {remainder} from './base/nex-book.mjs'
import {profiles,cancelRisk} from './rules.mjs'
export function risk(ledger,o,now,price,frame){
 if(!profiles[o.model].safe||(!o.live&&!o.waiting)||o.cancelAt)return
 const why=cancelRisk(o,frame,price)
 if(!why)return
 // Decision is immediate. A cancel is not retroactive, fills may still win the race.
 o.cancelAt=now+50;o.cancelReason=why;o.requested=now
 ledger.put(o)
}
export function mature(ledger,o,v,m){
 if(!o.waiting)return
 o.waiting=false
 const stop=reason=>ledger.end(o,reason)
 o.observed=v.observedAt;o.seq=v.seq;o.epoch=v.epoch;o.age=v.age
 if(v.reason||!v.levels?.length)return stop(v.reason||'book')
 if(o.cancelAt&&o.cancelAt<=v.at)return stop(o.cancelReason)
 if(m.condition!==o.condition||v.at!==o.release||v.at>=m.end*1000)return stop('roll')
 const a=profiles[o.model],cap=o.order.maxPrice
 o.arrival=v.levels[0][0]
 if(o.post&&o.arrival<=cap+1e-8)return stop('post_only')
 if(!o.post){
  // One independent account cannot buy the same displayed asks twice.
  // Releases complete in order. Never project a second fill on a consumed
  // snapshot, even if a different leg or timer produced the request.
  if(v.seq!=null&&ledger.active(o.model,o.market).some(other=>
   other!==o&&other.side===o.side&&other.taken>0&&other.seq===v.seq&&
   (other.epoch==null||other.epoch===v.epoch)))return stop('depth_consumed')
  const z=o.partial?take(v.levels,m.rate):probe(v.levels,o.order,m.rate,m.min).fill
  if(z){ledger.hit(o,z);o.taken=z.qty}
  if(!o.partial||!remainder(o.qty,m.min))return stop(z?'taken':'miss')
 }
 o.live=true;o.ahead=v.ahead;o.initialAhead=v.ahead
 o.until=Math.min(v.at+(a.ttl||3000),m.end*1000)
 ledger.put(o)
}
export function expire(ledger,o,t){
 if(!o.live)return
 if(o.cancelAt&&t>=o.cancelAt)ledger.end(o,o.cancelReason)
 else if(t>=o.until)ledger.end(o,'ttl')
}
export function sellPrint(ledger,o,x,t,mid){
 if(!o.live||x.market!==o.condition||x.side!=='SELL'||o.tokens[o.side]!==x.asset_id)return
 const ms=+x.timestamp,size=+x.size,p=+x.price
 if(!Number.isSafeInteger(ms)||ms<=o.release||ms>t||t-ms>500||ms>=o.until||ms>=o.cancelAt||
    !(size>0&&Number.isFinite(size)&&p>0&&p<=o.order.maxPrice)||!Number.isFinite(mid))return
 const before=o.ahead
 // Existing depth has priority. Cancellations by others never earn a simulated fill.
 o.ahead=Math.max(0,before-size)
 const qty=Math.min(o.order.shares-o.qty,size-before)
 if(qty>0)ledger.maker(o,ms,qty,mid)
 else if(o.ahead!==before)ledger.put(o)
}

