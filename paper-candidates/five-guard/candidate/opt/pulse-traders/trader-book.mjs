// Track only outstanding paper requests. Neither a socket nor an observed
// quote survives a restart. Store.interrupt keeps the reservation in that case.
import {timeProof,onGrid} from '../zerbit-competition/execution-clock.mjs'
import {queueAhead} from '../zerbit-competition/prints.mjs'
import {budget} from '../zerbit-competition/depth.mjs'
import {round} from './rules.mjs'
const pending=new WeakMap(),origin=new WeakMap()
export const proofWait=180
export const bookSide=o=>o.sell?1-o.side:o.side
export const bidPrice=o=>o.sell?round(1-o.px):o.px
export const levels=(b,sell)=>[...(sell?b.BUY:b.SELL)].sort((u,v)=>sell?v[0]-u[0]:u[0]-v[0])
export const depth=(p,o,raw)=>budget(raw,p.consumed?.[bookSide(o)],o.sell)
// Only touched prices can change the best available quote. Admission further
// checks the actual half-book with the very same matcher as execution.
export function quotes(p,books){
 if(!p.consumed)return books
 return books.map((b,side)=>{
  const BUY=new Map(depth(p,{side,sell:true},levels(b,true)).levels)
  const SELL=new Map(depth(p,{side},levels(b,false)).levels)
  return {...b,BUY,SELL,bid:BUY.keys().next().value??0,ask:SELL.keys().next().value??1}
 })
}
export function gridOK(books,step){
 return books.every(b=>(b.bid===0||onGrid(b.bid,step))&&(b.ask===1||onGrid(b.ask,step)))
}
export function decisionBook(book,now){
 if(!book?.ready(now)||!book.cursors[0]?.epoch||
   book.cursors.some(c=>c?.epoch!==book.cursors[0].epoch||!Number.isSafeInteger(c.seq)||c.seq!==book.cursors[0].seq))return 'unverified_book'
 if(book.meta.tickAt>now||book.meta.gridRx>now)return 'future_tick'
 for(const b of book.books){
  const why=timeProof({placed:now,target:now,observed:now,bookTime:b.t,received:b.rx})
  if(why)return why
 }
 return null
}
export function watch(book,o){
 let set=pending.get(book)
 if(!set)pending.set(book,set=new Set())
 set.add(o)
 origin.set(o,{book,broken:book.broken})
}
export function forget(o){
 pending.get(origin.get(o)?.book)?.delete(o)
 origin.delete(o)
}
export function continuity(o,book=origin.get(o)?.book){
 const entry=origin.get(o)
 return !!book&&entry?.book===book&&!book.failed&&!book.blocked&&book.broken===entry.broken&&
  book.cursors.every(c=>c?.epoch===o.epoch&&c.seq>=o.seq)
}
export function proof(o,book){
 const observed=origin.get(o)?.observed
 if(!continuity(o,book))return {reason:'queue_gap'}
 return observed
}
// Check both venue time and local reception. The exchange print stream is
// unsequenced and cannot prove that the book survived the placement delay.
function freeze(book,o,observed){
 const b=book.books[o.side],clock={placed:o.placed,target:o.due,bookTime:b.t,received:b.rx,
  seq:book.cursors[o.side].seq,epoch:o.epoch,step:book.meta.tickSize,pairTimes:book.books.map(q=>[q.t,q.rx])}
 if(!continuity(o,book)||!book.ready(o.due))return {...clock,reason:'unverified_book'}
 if(book.meta.tickAt>o.due||book.meta.gridRx>o.due)return {...clock,reason:'uncertain_tick'}
 if(!gridOK(book.books,clock.step)||o.step!==clock.step)return {...clock,reason:'off_tick'}
 for(const l of book.books){
  const reason=timeProof({...clock,observed,bookTime:l.t,received:l.rx,price:o.px,postSignal:!o.passive&&l===b})
  if(reason)return {...clock,reason}
 }
 if(o.passive){
  const ahead=queueAhead(book,bookSide(o),bidPrice(o))
  return {...clock,bid:b.bid,ask:b.ask,ahead,...(ahead==null?{reason:'unverified_queue'}:{})}
 }
 return {...clock,raw:levels(b,o.sell)}
}
function checkSequence(book,x,now){
 const t=Number(x.timestamp)
 if(!Number.isSafeInteger(now)||!Number.isSafeInteger(t)||t<=0||t>now)throw Error('bad_time')
 const snapshot=x.event_type==='book'
 if(snapshot&&(!x.epoch||!Number.isSafeInteger(x.seq)))throw Error('nex_unsequenced')
 for(const v of snapshot?[x]:x.price_changes){
  const i=book.meta.tokens.indexOf(v.asset_id),prev=book.cursors[i]
  if(!prev)continue
  if(v.epoch!==prev.epoch)throw Error('nex_epoch')
  if(v.seq<prev.seq||(!snapshot&&v.seq===prev.seq))continue
  if(t<book.books[i].t||now<book.books[i].rx)throw Error('time_regression')
  // An unsolicited replacement cannot prove the path across the gap, even
  // if its BBO happens to match the previous one.
  if(snapshot&&v.seq!==prev.seq)throw Error('snapshot_jump')
 }
 return t
}
const sameLevels=(before,after)=>before.size===after.size&&[...before].every(([p,n])=>after.get(p)===n)
export function readBook(book,x,now){
 if(x.market!==book.meta.condition||!['book','price_change'].includes(x.event_type))return false
 try{
  const time=checkSequence(book,x,now)
  const snapshot=x.event_type==='book',i=snapshot?book.meta.tokens.indexOf(x.asset_id):-1
  const previous=book.cursors[i]&&book.books[i],sequence=book.sequenced,snapshots=book.snapshots
  const set=pending.get(book)
  // Freeze before mutating the maps. A repeated snapshot may precede the
  // first qualifying delta, but cannot move the clocks of the frozen quote.
  if(set)for(const o of set)if(now>o.due)origin.get(o).frozen??=freeze(book,o,now)
  book.read(x,now)
  if(snapshot){
   if(previous&&book.snapshots!==snapshots&&(!sameLevels(previous.BUY,book.books[i].BUY)||
      !sameLevels(previous.SELL,book.books[i].SELL)))throw Error('snapshot_conflict')
   return false
  }
  if(!set?.size||book.sequenced===sequence)return false
  let released=false
  for(const o of set){
   if(now<=o.due)continue
   const entry=origin.get(o)
   const reason=!continuity(o,book)?'queue_gap':now>o.proofBy?'watermark_late':
     time<=o.due?'late_book':entry.frozen.reason
   entry.observed={...entry.frozen,observed:now,confirmationLag:now-o.due,proofTime:time,
    proofSeq:Math.max(...book.cursors.map(c=>c.seq)),reason}
   set.delete(o)
   released=true
  }
  return released
 }catch(err){
  if(!book.failed){book.broken++;book.failed=true;book.blocked=now}
  throw err
 }
}
