import {isTick} from './tick-rules.mjs'
import {timeProof,gridReason,validPriceGrids} from './execution-clock.mjs'
// Paper only. The decision uses the received book. For execution, freeze
// the last known state at the target venue time BEFORE applying the first
// newer event. The latter is a watermark, never a source of fill prices.
import {queueAhead} from './prints.mjs'
function snapshotAgrees(levels,rows){
 if(!Array.isArray(rows))return false
 const seen=new Set()
 for(const row of rows){
  const price=Number(row.price),size=Number(row.size)
  if(seen.has(price)||size!==levels.get(price))return false
  seen.add(price)
 }
 return seen.size===levels.size
}
export class Releases {
  // The proof may arrive late. The decision and the frozen venue quote
  // still have their original freshness limit. Default for old replays.
  constructor(guard=null,{wait=null,batch=null,clock=false}={}){
    if(wait!==null&&(!Number.isSafeInteger(wait)||wait<0||wait>5000))throw Error('proof_wait')
    this.guard=guard;this.wait=wait;this.batch=batch;this.clock=clock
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
  add(book,side,at,delay,oneSided,done,commit,orderId,limit){
    const job={book,side,at,target:at+delay,oneSided,done,commit,orderId,broken:book.broken}
    if(this.clock){
      job.limit=limit
      job.placedStep=book.meta.tickSize
      job.reject=gridReason(limit,book.meta.tickSize)
      if(!job.reject&&book.meta.tickAt>at)job.reject='future_tick'
    }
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
  finish(job,rx,frozen,reason,commits,recorded=false){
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
    job.done(this.evidence(job,rx,frozen,reason),recorded)
    if(job.commit){
      if(commits)commits.add(job.commit)
      else job.commit() // Individual timeout, not part of a book event.
    }
  }
  evidence(job,rx,frozen,reason){
    const timing=this.clock?{confirmationLag:rx-job.target,step:job.book.meta.tickSize}:{}
    // A bare cancellation/gate string must never certify a price rejection.
    const rejected=reason==='off_tick'&&frozen?.offTickProof?{offTickProof:frozen.offTickProof}:{}
    return {at:job.target,observedAt:rx,levels:null,ahead:0,...timing,...(reason?{reason,...rejected}:frozen)}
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
    const quote={levels,age,ahead:queueAhead(b,side,.46),...cursor}
    if(this.clock){
      // A late pre-target change makes the available depth ambiguous.
      for(const q of b.books){
        const reason=timeProof({placed:at,target,observed:rx,bookTime:q.t,received:q.rx})
        if(reason)return {reason}
      }
      const step=b.meta.tickSize
      if(b.meta.tickAt>target||b.meta.gridRx>target)return {reason:'uncertain_tick'}
      const reason=gridReason(job.limit,step,levels)
      if(this.wait!=null&&reason==='off_tick'&&isTick(step)&&levels.length){
        // Freeze prices now. The watermark may remove the conflicting level.
        const grids=b.books.map(q=>[Array.from(q.BUY.keys()),Array.from(q.SELL.keys())])
        if(validPriceGrids(grids,step)){
          return {reason,offTickProof:{limit:job.limit,market:job.market,step,epoch:cursor.epoch,seq:cursor.seq,
            placedAt:job.at,target,placedStep:job.placedStep,gridRx:b.meta.gridRx,tickAt:b.meta.tickAt??null,
            grids,pairTimes:b.books.map(q=>[q.t,q.rx])}}
        }
      }
      if(reason)return {reason}
      Object.assign(quote,{bookTime:b.books[side].t,received:b.books[side].rx,step,
        pairTimes:b.books.map(q=>[q.t,q.rx])})
    }
    return quote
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
      const strict=this.clock&&this.pending.size
      if(x.event_type==='book'){
        const i=b.meta.tokens.indexOf(x.asset_id),prev=b.cursors[i]
        if(prev&&prev.epoch!==x.epoch)reason='epoch_reset'
        else if(prev&&x.seq>prev.seq+(strict?0:1))reason='snapshot_jump'
        else if(strict&&prev&&x.seq===prev.seq&&(!snapshotAgrees(b.books[i].BUY,x.bids)||
          !snapshotAgrees(b.books[i].SELL,x.asks)))reason='snapshot_conflict'
        else if(prev&&x.seq>=prev.seq&&(t<b.books[i].t||strict&&rx<b.books[i].rx))reason='time_regression'
      }else if(x.price_changes?.some(r=>{
        const i=b.meta.tokens.indexOf(r.asset_id)
        return b.cursors[i]&&r.seq>b.cursors[i].seq&&(t<b.books[i].t||strict&&rx<b.books[i].rx)
      }))reason='time_regression'
      if(reason==='snapshot_jump'||reason==='snapshot_conflict'||reason==='epoch_reset'||reason==='time_regression'){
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
    const group=[]
    for(const [job,result] of due){
      let reason=result.reason
      if(b.blocked||b.broken!==job.broken)reason='unverified_book'
      if(result.offTickProof){
        if(x.event_type!=='price_change')continue
        const proof=result.offTickProof
        if(b.cursors.some(c=>c?.epoch!==proof.epoch))reason='epoch_reset'
        const next=x.price_changes.find(c=>b.meta.tokens.includes(c.asset_id)&&c.epoch===proof.epoch&&c.seq===proof.seq+1)
        if(next)proof.watermark={epoch:next.epoch,seq:next.seq,at:t}
        else reason='unverified_book'
      }
      if(!reason&&b.cursors.some(c=>c?.epoch!==result.epoch))reason='epoch_reset'
      if(!reason&&x.event_type==='book'&&x.seq!==result.seq)reason='snapshot_jump'
      // A repeated snapshot does not prove continuity beyond its timestamp.
      if(x.event_type==='book'&&!reason)continue
      if(this.batch)group.push({job,result,reason})
      else this.finish(job,rx,result,reason,commits)
    }
    if(group.length){
      // AB only. Never let a timer or disconnect convert a failed write to a miss.
      try{
        this.batch(group.map(({job,result,reason})=>({
          id:job.orderId,proof:this.evidence(job,rx,result,reason)
        })))
      }catch(err){
        for(const {job} of group){this.pending.delete(job);clearTimeout(job.timer)}
        throw err
      }
      for(const {job,result,reason} of group)this.finish(job,rx,result,reason,commits,true)
    }
    for(const commit of commits)commit()
  }
}
