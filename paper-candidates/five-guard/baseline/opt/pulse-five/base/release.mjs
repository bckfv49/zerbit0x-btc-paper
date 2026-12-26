import {DEPTH_SHARE} from '../../zerbit-competition/depth.mjs'
import {Releases as Common} from '../../zerbit-competition/release.mjs'
import {scanPair} from '../../zerbit-competition/paired-frame.mjs'

// Five receives one complete, paired publication. Inspect all of it BEFORE
// the common per-message reader can commit a result on the first watermark.
export class Releases extends Common {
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
    if(job.book!==b||rx<=job.target||+x.timestamp>job.target)continue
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
  if(reason==='late_book'&&frozen?.lateBook)result.lateBook=frozen.lateBook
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
