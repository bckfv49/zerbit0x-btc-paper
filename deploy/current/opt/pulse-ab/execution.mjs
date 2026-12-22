import {asSell,consumePrint,validAhead} from '../zerbit-competition/prints.mjs'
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
export function mature(ledger,o,v,m,execute=null){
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
  // The original four-argument path is retained for historical replays.
  const match=levels=>o.partial?{fill:take(levels,m.rate)}:probe(levels,o.order,m.rate,m.min)
  const result=execute?execute(o,ledger.active(o.model,o.market),v.levels,match):match(v.levels)
  const z=result.fill
  if(result.reason==='depth_consumed'&&!o.partial)return stop(result.reason)
  if(z){ledger.hit(o,z);o.taken=z.qty}
  if(!o.partial||!remainder(o.qty,m.min))return stop(z?'taken':'miss')
 }
 if(!validAhead(v.ahead))return stop('unverified_queue')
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
 if(!o.live||x.market!==o.condition||!Number.isFinite(mid))return
 const ms=+x.timestamp,hit=asSell(x,o.tokens,o.side)
 if(!hit||ms<=o.release||ms>t||t-ms>500||ms>=o.until||ms>=(o.cancelAt??Infinity))return
 const v=consumePrint(o,hit,o.tokens[o.side],o.order.maxPrice,o.order.shares-o.qty)
 if(!v)return
 if(v.n>0)ledger.maker(o,ms,v.n,mid)
 else if(o.ahead!==v.before)ledger.put(o)
}
