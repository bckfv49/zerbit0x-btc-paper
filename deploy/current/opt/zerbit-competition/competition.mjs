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
   trade.resting=true
   trade.until=stamp+3000
   trade.ahead=trade.initialAhead=bidAhead
 }
 if(big&&!trade.resting&&trade.takerQty<50-1e-6)trade.endReason='below_minimum'
 if(!trade.fill&&!trade.resting)trade.reason='no_liquidity'
 return trade
}
export function onPrint(key,tr,x,token,seen){
 if(key==='control')return passive(tr,x,token,seen)
 const time=Number(x.timestamp),price=Number(x.price),size=Number(x.size)
 if(x.side!=='SELL'||x.asset_id!==token||!(time>tr.at&&time<tr.until&&price>0&&price<=.46&&size>0&&Number.isFinite(size)))return false
 const id=[x.transaction_hash,time,price,size].join(':')
 if(seen.has(id))return false
 seen.add(id)
 const before=tr.ahead
 // Cancellations earn no priority. Credit only observed sell volume.
 const used=Math.min(before,size)
 tr.ahead-=used
 const n=Math.min(50-(tr.fill?.qty??0),size-used)
 ;(tr.prints??=[]).push({time,price,size,before,n,id})
 if(n>0){
   const f=tr.fill??={qty:0,gross:0,cost:0,fee:0}
   f.qty+=n
   f.gross+=n*.46
   f.cost=f.gross+f.fee
   f.price=f.gross/f.qty
 }
 return true
}

