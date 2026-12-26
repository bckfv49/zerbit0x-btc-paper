// One volume budget per economic trade. Keep original events immutable so
// independent paper accounts may evaluate the same match.
const original=Symbol('original print'), streams=new WeakMap()
export function asSell(x,tokens,side){
  if(!x||!Array.isArray(tokens)||tokens.length!==2||tokens[0]===tokens[1]||(side!==0&&side!==1))return null
  const i=tokens.indexOf(x.asset_id),p=+x.price
  if(i<0||!(p>0&&p<1)||!['BUY','SELL'].includes(x.side))return null
  if((x.side==='BUY'?1-i:i)!==side)return null
  if(x.side==='SELL')return x
  return {...x,asset_id:tokens[side],side:'SELL',price:Math.round((1-p)*1e6)/1e6,[original]:x}
}
// Use a shared scope per market or resting order. Without a venue id a
// mirrored pair is indistinguishable from two opposite representations at
// identical time, size and price. Count the maximum multiplicity across
// representations and lanes, never their sum.
export function printId(scope,x,i,price,lane=0){
  const raw=x[original]??x, replay=raw.type==='trade'&&raw.event_type==null
  const key=[+(replay?raw.t:raw.timestamp),i,+price,+raw.size].join('/')
  const hash=replay?raw.id:raw.transaction_hash
  if(hash)return hash+'/'+key
  // Old replay rows lack both the wire event type and an arrival id.
  if(!replay&&raw.event_type==null&&raw.transaction_hash==null)return 'legacy/'+key
  let s=streams.get(scope)
  if(!s)streams.set(scope,s={objects:new WeakMap(),counts:new Map()})
  const cached=s.objects.get(raw)
  if(cached)return cached
  const k=[key,raw.side,lane].join('/')
  const n=(s.counts.get(k)??0)+1
  s.counts.set(k,n)
  if(s.counts.size>8192)s.counts.delete(s.counts.keys().next().value)
  const id='#'+key+'/'+n
  s.objects.set(raw,id)
  return id
}

export function validAhead(q){return Number.isFinite(q)&&q>=0}
export function queueAhead(book,side,price){
  const bids=book.books[side]?.BUY, asks=book.books[1-side]?.SELL
  if(!bids||!asks)return null
  const own=bids.get(price)??0, mirror=asks.get(Math.round((1-price)*1e6)/1e6)??0
  return validAhead(own)&&own===mirror?own:null
}

export function freshPrint(book,x,at,epoch){
  const t=+x.timestamp
  return x.event_type==='last_trade_price'&&x.market===book?.meta?.condition&&
    Number.isSafeInteger(t)&&t>0&&t<=at&&at-t<=500&&book.synced(at)&&
    !!epoch&&book.cursors.every(c=>c?.epoch===epoch)
}

// Queue movement requires a verified trade, never cancellations or a quote.
// Keep the id set private to this order. A stale print cannot benefit from
// priority acquired on a more recent trade.
const orders=new WeakMap()
export function consumePrint(order,x,token,limit,left,seen){
  const time=+x.timestamp,price=+x.price,size=+x.size
  if(x.side!=='SELL'||x.asset_id!==token||!(price>0&&price<=limit&&size>0&&size<1e10&&left>0)||
    !Number.isSafeInteger(time)||time<order.lastPrintMs||!validAhead(order.ahead))return null
  if(!seen){
    seen=orders.get(order)
    if(!seen)orders.set(order,seen=new Set())
  }
  const id=printId(order,x,token,price)
  if(seen.has(id))return null
  seen.add(id)
  order.lastPrintMs=time
  const before=order.ahead,prior=price<limit-1e-9?0:Math.min(size,before)
  order.ahead=price<limit-1e-9?0:before-prior
  return {time,price,size,before,n:Math.min(left,size-prior),id}
}

export function passive(trade,x,token,seen){
  if(!(+x.timestamp>trade.at&&+x.timestamp<trade.until))return false
  // A legacy replay without initial depth can only prove a trade-through.
  const legacy=trade.ahead==null&&!trade.resting&&x.event_type==null
  if(legacy&&x.asset_id===token&&x.side==='SELL'&&+x.price>0&&+x.price<.46&&+x.size>0&&+x.size<1e10)trade.ahead=0
  const result=consumePrint(trade,x,token,.46,50-(trade.fill?.qty??0),seen)
  if(!result)return false
  const {time:t,n}=result
  ;(trade.prints??=[]).push({...result,t})
  if(n>0){
    const f=trade.fill??={qty:0,gross:0,fee:0,cost:0}
    f.qty+=n;f.gross+=.46*n;f.cost=f.gross+f.fee;f.price=f.gross/f.qty
  }
  return true
}

// Pin the passive decision to the same pair through the placement delay.
export function queueOrigin(book){
  return {book,broken:book.broken,epoch:book.cursors[0]?.epoch}
}
export function postQueue(origin,book,order,t){
  if(!origin.epoch||origin.book!==book||book.broken!==origin.broken||
      book.cursors.some(c=>c?.epoch!==origin.epoch)||!book.ready(t))return null
  const ahead=queueAhead(book,order.side,order.price)
  if(ahead==null)return null
  return {ahead,initialAhead:ahead,epoch:origin.epoch,broken:origin.broken}
}
export function makerPrint(rest,book,x,at){
  if(!rest||!book||book.broken!==rest.broken||!freshPrint(book,x,at,rest.epoch))return null
  const t=+x.timestamp
  if(t<=rest.liveAt||t>=rest.until||t>=(rest.cancelAt??Infinity))return null
  const hit=asSell(x,book.meta.tokens,rest.side)
  if(!hit)return null
  return consumePrint(rest,hit,hit.asset_id,rest.price,rest.remaining,rest.trades)
}
