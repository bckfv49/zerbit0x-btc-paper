// Paper only. The decision uses the received book. For execution, freeze
// the last known state at the target venue time BEFORE applying the first
// newer event. The latter is a watermark, never a source of fill prices.
import {queueAhead} from './prints.mjs'
export class Releases {
  // The proof may arrive late. The decision and the frozen venue quote
  // still have their original freshness limit. Default for old replays.
  constructor(guard=null,{wait=null}={}){
    if(wait!==null&&(!Number.isSafeInteger(wait)||wait<0||wait>5000))throw Error('proof_wait')
    this.guard=guard;this.wait=wait
  }
  pending=new Set()
  counts={priced:0,skipped:0}
  ingest(b,raw,rx){
    // Replacement snapshots also need continuity checks while an order
    // may already be resting. Keep the native fast path for ordinary deltas.
    if(this.wait!=null&&b.ingest&&raw.includes('"book"'))return 0
    if(!this.pending.size)return b.ingest?.(raw,rx)
    // During extended proof collection inspect every boundary, including
    // pre-target snapshot/epoch changes, using the same JS and Rust path.
    if(this.wait!=null||!b.ingestThrough)return 0
    let through=Infinity
    for(const job of this.pending)through=Math.min(through,job.target)
    return b.ingestThrough(raw,rx,through)
  }
  add(book,side,at,delay,oneSided,done,commit){
    const job={book,side,at,target:at+delay,oneSided,done,commit,broken:book.broken}
    if(this.wait!=null){
      job.epoch=book.cursors[side]?.epoch
      job.market=book.meta.condition
      // An armed spare starts without a book. Its stricter post-decision
      // snapshot check is in delivery.mjs.
      if(book.lane!==3&&(!job.epoch||!book.synced(at)||book.books.some(b=>b.rx>at)))job.reject='unverified_book'
    }
    this.pending.add(job)
    job.timer=setTimeout(()=>this.finish(job,Date.now(),null,job.reject??'watermark_timeout'),
      Math.max(0,job.target+(this.wait??book.limit)+1-Date.now()))
  }
  finish(job,rx,frozen,reason,commits){
    if(!this.pending.delete(job))return
    clearTimeout(job.timer)
    if(reason){
      this.counts.skipped++
      if(this.wait!=null){
        const byReason=this.counts.reasons??={}
        byReason[reason]=(byReason[reason]??0)+1
      }
    }else{
      this.counts.priced++
      if(rx-job.target>job.book.limit)this.counts.lateProof=(this.counts.lateProof??0)+1
    }
    job.done({at:job.target,observedAt:rx,levels:null,ahead:0,...(reason?{reason}:frozen)})
    if(job.commit){
      if(commits)commits.add(job.commit)
      else job.commit() // Individual timeout, not part of a book event.
    }
  }
  cancel(rx,reason='disconnect'){
    if(!this.pending.size)return
    const commits=new Set()
    for(const job of this.pending)this.finish(job,rx,null,reason,commits)
    for(const commit of commits)commit()
  }
  freeze(job,rx){
    const {book:b,at,target,side,oneSided}=job
    if(!Number.isSafeInteger(rx)||rx<target||rx-target>(this.wait??b.limit))return {reason:'watermark_late'}
    if(this.wait!=null){
      if(Math.floor(rx/300000)!==Math.floor(at/300000))return {reason:'expired'}
      if(b.meta.condition!==job.market)return {reason:'market_reset'}
      if(job.reject)return {reason:job.reject}
      if(job.epoch&&b.cursors.some(c=>c?.epoch!==job.epoch))return {reason:'epoch_reset'}
    }
    if(Math.floor(target/300000)!==Math.floor(at/300000))return {reason:'expired'}
    if(b.broken!==job.broken||!b.synced(target))return {reason:'unverified_book'}
    const blocked=this.guard?.blocked(rx)
    if(blocked)return {reason:blocked}
    const cursor=b.cursors[side],age=b.age(target)
    if(!cursor||this.wait==null&&target-age<at)return {reason:'pre_signal_book'}
    const levels=b.levels(side,target,oneSided)
    if(!levels)return {reason:'no_book'}
    return {levels,age,ahead:queueAhead(b,side,.46),...cursor}
  }
  read(b,x,rx){
    if((!this.pending.size&&this.wait==null)||x.market!==b.meta.condition||
       !['price_change','book'].includes(x.event_type))return b.read(x,rx)
    // Prints have no sequence. Only a sequenced book event proves the boundary.
    const t=+x.timestamp
    if(this.wait!=null){
      // A replacement snapshot can cross a gap without triggering the
      // delta reader's seq+1 check. Never transfer an order to that book.
      let reason
      if(t>rx)reason='future_book'
      if(x.event_type==='book'){
        const i=b.meta.tokens.indexOf(x.asset_id),prev=b.cursors[i]
        if(prev&&prev.epoch!==x.epoch)reason='epoch_reset'
        else if(prev&&x.seq>prev.seq+1)reason='snapshot_jump'
        else if(prev&&x.seq>=prev.seq&&t<b.books[i].t)reason='time_regression'
      }else if(x.price_changes?.some(r=>{
        const i=b.meta.tokens.indexOf(r.asset_id)
        return b.cursors[i]&&r.seq>b.cursors[i].seq&&t<b.books[i].t
      }))reason='time_regression'
      if(reason==='snapshot_jump'||reason==='epoch_reset'||reason==='time_regression'){
        // Force the caller to clear both pending orders and live queues.
        b.failed=true;b.broken++
        throw Error(reason)
      }
      if(reason)for(const job of this.pending)job.reject??=reason
    }
    if(!this.pending.size||!Number.isSafeInteger(t)||t>rx)return b.read(x,rx)
    let due
    for(const job of this.pending){
      if(t<=job.target)continue
      const result=b===job.book?this.freeze(job,rx):{reason:'disconnect'}
      ;(due??=[]).push([job,result])
    }
    // A gap here means the state immediately before the watermark is unknown.
    // The caller closes the connection and cancels outstanding jobs on throw.
    const duplicates=b.duplicates,sequence=b.sequenced
    b.read(x,rx)
    if(!due||b.duplicates!==duplicates)return
    if(x.event_type==='price_change'&&sequence===b.sequenced)return
    // One incoming update can release several lag probes on the same row.
    // Keep callbacks in order. Persist each distinct row synchronously before
    // accepting the next update, even if it is in the same WebSocket frame.
    const commits=new Set()
    for(const [job,result] of due){
      let reason=result.reason
      if(b.blocked||b.broken!==job.broken)reason='unverified_book'
      if(!reason&&b.cursors.some(c=>c?.epoch!==result.epoch))reason='epoch_reset'
      if(!reason&&x.event_type==='book'&&x.seq!==result.seq)reason='snapshot_jump'
      // A repeated snapshot does not prove continuity beyond its timestamp.
      if(x.event_type==='book'&&!reason)continue
      this.finish(job,rx,result,reason,commits)
    }
    for(const commit of commits)commit()
  }
}
