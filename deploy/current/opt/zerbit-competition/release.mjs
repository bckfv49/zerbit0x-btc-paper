// Paper only. The decision uses the received book. For execution, freeze
// the last known state at the target venue time BEFORE applying the first
// newer event. The latter is a watermark, never a source of fill prices.
export class Releases {
  constructor(guard=null){this.guard=guard}
  pending=new Set()
  counts={priced:0,skipped:0}
  ingest(b,raw,rx){
    if(!this.pending.size)return b.ingest?.(raw,rx)
    if(!b.ingestThrough)return 0
    let through=Infinity
    for(const job of this.pending)through=Math.min(through,job.target)
    return b.ingestThrough(raw,rx,through)
  }
  add(book,side,at,delay,oneSided,done,commit){
    const job={book,side,at,target:at+delay,oneSided,done,commit,broken:book.broken}
    this.pending.add(job)
    job.timer=setTimeout(()=>this.finish(job,Date.now(),null,'watermark_timeout'),
      Math.max(0,job.target+book.limit+1-Date.now()))
  }
  finish(job,rx,frozen,reason,commits){
    if(!this.pending.delete(job))return
    clearTimeout(job.timer)
    if(reason)this.counts.skipped++;else this.counts.priced++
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
    if(rx<target||rx-target>b.limit)return {reason:'watermark_late'}
    if(Math.floor(target/300000)!==Math.floor(at/300000))return {reason:'expired'}
    if(b.broken!==job.broken||!b.synced(target))return {reason:'unverified_book'}
    const blocked=this.guard?.blocked(rx)
    if(blocked)return {reason:blocked}
    const cursor=b.cursors[side],age=b.age(target)
    if(!cursor||target-age<at)return {reason:'pre_signal_book'}
    const levels=b.levels(side,target,oneSided)
    if(!levels)return {reason:'no_book'}
    return {levels,age,ahead:b.core?.bidSize(side,.46)??b.books[side].BUY.get(.46)??0,...cursor}
  }
  read(b,x,rx){
    if(!this.pending.size||x.market!==b.meta.condition||
       !['price_change','book'].includes(x.event_type))return b.read(x,rx)
    // Prints have no sequence. Only a sequenced book event proves the boundary.
    const t=+x.timestamp
    if(!Number.isSafeInteger(t)||t>rx)return b.read(x,rx)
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
