import {validAhead} from './prints.mjs'
import {lateFill} from './late-rules.mjs'
import {remainder} from './nex-book.mjs'
import {probe} from './paired-core.mjs'
import {take,passive} from './replica-rules.mjs'

export const scenarios = {
  control: {delay:175, share:1},
  queue: {delay:175, share:1},
  half: {delay:175, share:0.5},
  thin: {delay:175, share:0.1},
  slowHalf: {delay:350, share:0.5}
}
export function cross(row,key,levels,bidAhead,stamp,prepared){
 const {order,rate,min,leg}=row
 const trade={at:stamp,ms:stamp-row.at}
 if(!levels?.length)return {...trade,reason:'no_book'}
 const available=scenarios[key].share
 const depth=(prepared||available===1)?levels:levels.map(([p,q])=>[p,q*available])
 const big=leg==='big'
 // Only the book and passive priority vary. All taker legs retain the
 // same fill-or-kill, minimum size and price rules, even in a thin book.
 if(row.model==='extra')return {...trade,...lateFill(depth,order.dollars,rate,min)}
 if(!big){
   if(prepared)return {...trade,ask:levels[0][0],fill:prepared}
   return {...trade,...probe(depth,order,rate,min)}
 }
 trade.fill=prepared??take(depth,rate)
 trade.takerQty=trade.fill?.qty??0
 // A resting remainder is possible only if the visible asks through 46c were cleared.
 if(big&&remainder(trade.takerQty,min)){
   if(!validAhead(bidAhead))return {...trade,endReason:'unverified_queue'}
   trade.resting=true
   trade.until=stamp+3000
   trade.ahead=trade.initialAhead=bidAhead
 }
 if(big&&!trade.resting&&trade.takerQty<50-1e-6)trade.endReason='below_minimum'
 if(!trade.fill&&!trade.resting)trade.reason='no_liquidity'
 return trade
}
export function onPrint(key,tr,x,token,seen){
 // The depth scenarios affect takers. All resting bids respect FIFO.
 return passive(tr,x,token,seen)
}
