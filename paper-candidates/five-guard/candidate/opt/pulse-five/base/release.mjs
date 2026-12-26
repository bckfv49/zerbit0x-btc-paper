import {createLateShadow} from '../late-shadow.mjs'
import {DEPTH_SHARE} from '../../zerbit-competition/depth.mjs'
import {Releases as Common} from '../../zerbit-competition/release.mjs'
import {scanPair} from '../../zerbit-competition/paired-frame.mjs'

// Five receives one complete, paired publication. Inspect all of it BEFORE
// the common per-message reader can commit a result on the first watermark.
export class Releases extends Common {
 // One observer per pending order. Only the small cursor witness can be
 // used by the later conflict handler. Shadow diagnostics never authorize it.
 watchers=new WeakMap()
 add(book,side,at,delay,oneSided,done,commit,orderId,limit,shadow){
  if(shadow){
   if(shadow.intent)shadow=createLateShadow(book,shadow.intent,shadow.model,shadow.history,at+delay)
   const initial=book.books.map(q=>q.BUY.size+q.SELL.size<=512?[q.t,[...q.BUY],[...q.SELL]]:null)
   this.watchers.set(done,{shadow,rows:[],initial})
  }
  super.add(book,side,at,delay,oneSided,done,commit,orderId,limit)
 }
 observe(job,b,x,rx){
  const watch=this.watchers.get(job.done)
  if(!watch)return
  try{watch.shadow?.observe(b,x,rx)}catch{watch.shadow=null}
  if(x.event_type!=='price_change')return
  for(const v of x.price_changes){
   const i=b.meta.tokens.indexOf(v.asset_id)
   if(i<0||v.epoch!==job.epoch||v.seq<=b.cursors[i]?.seq)continue
   watch.end=v.seq
   // Bound duplicate matching. Older disputed rows beyond this buffer
   // are never used as positive evidence.
   if(watch.rows.length<512)watch.rows.push([v.seq,i,+x.timestamp,v.side,+v.price,+v.size])
  }
 }
 prepareFrame(b,items,rx){
  this.frame=null
  if(!items.some(x=>x?.market===b.meta.condition&&x.event_type==='price_change'))
   return scanPair(items,b.meta,[])
  const cursors=b.cursors.map(c=>c&&{...c,snapshot:true})
  const times=b.books.map(q=>q?.t)
  const pairs=new Map()
  if(items.some(x=>x?.market===b.meta.condition&&x.event_type==='book'))return false
  if(!scanPair(items,b.meta,cursors,(i,v,t)=>{
   const prev=cursors[i]
   if(!prev||v.epoch!==prev.epoch||v.seq!==prev.seq+1||t<times[i]||t>rx)return false
   times[i]=t
   let pair=pairs.get(v.seq)
   if(!pair)pairs.set(v.seq,pair={epoch:v.epoch,seq:v.seq,times:[null,null]})
   if(pair.epoch!==v.epoch)return false
   pair.times[i]=t
   return true
  }))return false
  for(const pair of pairs.values()){
   const [u,d]=pair.times
   if(u==null||d==null)return false
   for(const job of this.pending){
    if(job.book===b&&(u>job.target)!==(d>job.target))job.reject??='ambiguous_boundary'
   }
  }
  this.frame={b,rx,pairs}
  return true
 }
 // Diagnostic only. Remember whether any applied late delta could change
 // a level, including changes that revert before the confirming event.
 read(b,x,rx){
  if(this.pending.size&&x.market===b.meta.condition){
   for(const job of this.pending){
    if(job.book!==b)continue
    this.observe(job,b,x,rx)
    if(rx<=job.target||+x.timestamp>job.target)continue
    if(x.event_type==='book'){
     job.lateSnapshot=true
     continue
    }
    if(x.event_type!=='price_change')continue
    for(const v of x.price_changes){
     const i=b.meta.tokens.indexOf(v.asset_id),c=b.cursors[i],side=b.books[i]?.[v.side]
     if(!c||!side||v.epoch!==c.epoch||v.seq<=c.seq)continue
     const changed=job.lateChanged??=[false,false]
     if((side.get(+v.price)??0)!==+v.size)changed[i]=true
    }
   }
  }
  return super.read(b,x,rx)
 }
 evidence(job,rx,frozen,reason){
  const result=super.evidence(job,rx,frozen,reason)
  const watch=this.watchers.get(job.done)
  if(watch&&Number.isSafeInteger(watch.end)&&(!reason||reason==='off_tick')){
   result.witness={version:1,end:watch.end,rows:watch.rows,initial:watch.initial}
  }
  if(reason==='late_book'&&frozen?.lateBook){
   result.lateBook=frozen.lateBook
   if(watch){
    try{result.lateBook.shadow=watch.shadow.report(job.book,rx)}
    catch{result.lateBook.shadow={version:1,shadowOnly:true,reason:'shadow_error',cases:[]}}
   }
  }
  return result
 }
 freeze(job,rx){
  const q=super.freeze(job,rx)
  if(q.reason==='late_book'){
   // Capture both sides BEFORE applying the watermark. These timestamps
   // cannot provide a fill, a depthProof or permission to free money.
   q.lateBook={pairTimes:job.book.books.map(s=>[s.t,s.rx]),
    cursors:job.book.cursors.map(c=>c&&[c.epoch,c.seq]),
    changed:job.lateSnapshot?null:job.lateChanged??null}
  }
  if(q.reason||!q.levels)return q
  const b=job.book,frame=this.frame
  const watermark=frame?.b===b&&frame.rx===rx&&frame.pairs.get(q.seq+1)
  if(!watermark)return q
  // The new delta is evidence of time only. Never include its prices.
  q.depthProof={market:job.market,side:job.side,placedAt:job.at,target:job.target,
   share:DEPTH_SHARE,limit:job.limit,placedStep:job.placedStep,step:q.step,min:b.meta.min,
   epoch:q.epoch,seq:q.seq,pairTimes:q.pairTimes.map(a=>[...a]),watermark,
   counts:b.books.map(s=>[s.BUY.size,s.SELL.size]),
   books:b.books.map(s=>[Array.from(s.BUY),Array.from(s.SELL)])}
  return q
 }
}
