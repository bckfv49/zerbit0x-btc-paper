import {scanPair} from './paired-frame.mjs'
import {trace} from './recorder.mjs'
// An optional, separate subscriber path for Five. The primary is the only
// publisher. Every active (non-parked) lane must prove the same version
// before it can reach Five, including the message proving a pending fill.
export class PairedRelay {
  constructor(feeds,compare){
    this.paths=new WeakMap()
    this.latest=[]
    this.feeds=feeds
    this.out=feeds.relay.paired
    this.compare=compare
  }
  reset(reason,conflict=false){
    const {health,lanes,meta}=this.feeds
    if(conflict){
      health.pairedConflicts=(health.pairedConflicts??0)+1
      this.feeds.fault('paired_conflict')
    }
    if(this.last||this.out.count()){
      health.pairedResets=(health.pairedResets??0)+1
      health.lastPairedReset={market:meta?.start,reason,at:Date.now(),last:this.last,
        lanes:lanes.map(l=>l.book?.cursors.map(c=>c&&[c.epoch,c.seq]))}
      trace('zerbit-competition','paired_reset',{...health.lastPairedReset,conflict},health.lastPairedReset.at)
      if(conflict)health.lastPairedConflict=health.lastPairedReset
      this.out.reset()
    }
    this.last=this.buffer=null
  }
  needsRefresh(book,at){
    const path=this.paths.get(book)
    if(!path)return false
    if(path.since!=null&&at-path.since>3000)return true
    // A replacement connection gets its own chance to supply a new base.
    return this.gridSince!=null&&path.first!=null&&at-Math.max(this.gridSince,path.first)>3000
  }
  pathFor(lane){
    const {meta}=this.feeds,book=lane.book
    let path=this.paths.get(book)
    if(!path){
      const old=this.latest[lane.id]
      const history=[new Map(),new Map()]
      if(old&&old.market===meta.condition&&old.start===meta.start){
        for(let i=0;i<2;i++){
          history[i]=old.history[i]
          const c=old.last[i]
          // A confirmed cursor may be repeated by a full snapshot on the
          // new socket. A missing or disputed one must be superseded.
          if(c)history[i].set(c.epoch,{epoch:c.epoch,seq:c.seq,t:c.t,
            snapshot:old.need?null:c.depth,recover:!!old.need||!c.depth})
        }
      }
      path={last:[],need:0,market:meta.condition,start:meta.start,history}
      this.latest[lane.id]=path
      this.paths.set(book,path)
    }
    return path
  }
  quarantine(lane,items,at){
    const path=this.pathFor(lane),{meta}=this.feeds
    // The reducer may have stopped before a later row in this frame.
    // Keep the highest observed number, including skipped deltas.
    for(const x of items){
      if(x?.market!==meta.condition)continue
      const rows=x.event_type==='book'?[x]:x.event_type==='price_change'&&Array.isArray(x.price_changes)?x.price_changes:[]
      for(const v of rows){
        const i=meta.tokens.indexOf(v?.asset_id),prev=path.last[i]
        if(i<0||!v.epoch||!Number.isSafeInteger(v.seq))continue
        const floor=path.history[i].get(v.epoch)
        const same=prev?.epoch===v.epoch?prev:null
        const seq=Math.max(floor?.seq??0,same?.seq??0,v.seq)
        const stamp=+x.timestamp
        const t=Math.max(floor?.t??0,same?.t??0,Number.isSafeInteger(stamp)&&stamp<=at+100?stamp:0)
        if(prev&&prev.epoch!==v.epoch){
          path.mixed=true
          path.history[i].set(v.epoch,{epoch:v.epoch,seq,t,recover:true})
        }else path.last[i]={epoch:v.epoch,seq,t}
      }
    }
    path.last=path.last.map(c=>c&&{epoch:c.epoch,seq:c.seq,t:c.t,recover:true})
    path.need=3
    path.since??=at
  }
  gridConflict(){
    const {meta,lanes,transition}=this.feeds
    let step,claims=0
    for(const {book,grid} of lanes){
      if(!grid||grid.market!==meta.condition||grid.epoch!==book?.cursors[0]?.epoch)continue
      // Only a newer explicit market-wide transition can supersede an
      // older snapshot without a fresh snapshot from that lane.
      if(transition?.market===grid.market&&grid.t<=transition.t)continue
      if(grid.conflict||step!=null&&grid.step!==step)return true
      step=grid.step
      claims++
    }
    // Two incompatible explicit changes at the same time require a
    // later transition or agreeing newer snapshots on all active lanes.
    return transition?.market===meta.condition&&transition.conflict&&claims!==lanes.length
  }
  accept(lane,raw,at,beforeTick){
    const data=JSON.parse(raw),items=Array.isArray(data)?data:[data]
    const {lanes,meta,limit}=this.feeds
    // Also inspect the first publication. A dirty upstream book must not
    // become a clean-looking initial snapshot on the next subscription.
    const book=lane.book
    if(!book)return
    const path=this.pathFor(lane)
    path.first??=at
    let repeats,old,advanced=false
    if(!scanPair(items,meta,path.last,()=>{advanced=true;return true},(i,same,x)=>{
      path.need&=~(1<<i)
      if(same)(repeats??=new Set()).add(x)
    },path.history,x=>(old??=new Set()).add(x))){
      this.out.dispute?.(meta,items,at)
      this.quarantine(lane,items,at)
      return this.reset('conflicting_delta',true)
    }
    if(old)this.out.dispute?.(meta,[...old],at)
    for(let i=0;i<2;i++){
      const c=path.last[i],actual=book.cursors[i]
      if(c&&(!c.depth||actual?.epoch!==c.epoch||actual.seq!==c.seq))path.need|=1<<i
    }
    if(path.mixed)path.need=3
    if(path.need)path.since??=at
    else path.since=null
    if(this.gridConflict()){
      if(this.gridSince==null){
        this.out.dispute?.(meta,items,at)
        this.reset('tick_conflict',true)
        this.gridSince=at
      }
      return
    }
    this.gridSince=null
    if(!this.out.count()){this.last=this.buffer=null;return}
    const books=lanes.map(x=>x.book)
    if(books.some(b=>this.paths.get(b)?.need))return
    const b=books[0]
    if(books.some(x=>x?.blocked||x?.failed))return this.reset('book')
    if(this.last){
      if(this.last.tick!==(meta.tickVersion??0)){
        // Metadata audits still see every accepted tick. Only identical
        // snapshots may account for the entire version change here.
        const copies=repeats&&[...repeats].filter(x=>+x.tick_size===this.lastStep).length
        if(!copies||beforeTick!==this.last.tick||this.lastStep!==meta.tickSize||
           meta.tickVersion-beforeTick!==copies)return this.reset('tick')
        this.last.tick=meta.tickVersion
      }
      // A fully checked duplicate is not a new watermark. Never forward
      // it to refresh the consumer or terminate an outstanding order.
      if(repeats?.size===items.length)return
      if(!advanced&&items.length&&items.every(x=>x?.market===meta.condition&&
         x.event_type==='price_change'&&x.price_changes.length))return
      if(!this.buffer)this.buffer={at,primary:[],bytes:0,paths:lanes.map(()=>[])}
      const z=this.buffer
      // Never replay a backlog or retain an unbounded queue on a slow lane.
      z.bytes+=Buffer.byteLength(raw)
      if(z.bytes>262144||at-z.at>limit)return this.reset('backlog')
      for(const x of items){
        if(x?.market!==meta.condition||repeats?.has(x))continue
        // A replacement snapshot requires a new baseline. It cannot prove
        // the delta path or release an order on the previous baseline.
        if(x.event_type==='book'){
          const current=lane.book
          const disagrees=current.cursors[0]&&current.synced(at)&&books.some(y=>y!==current&&
            y?.cursors[0]?.seq===current.cursors[0].seq&&y.synced(at)&&!this.compare(current,y,at))
          return this.reset(disagrees?'replacement_depth':'replacement',disagrees)
        }
        if(x.event_type!=='price_change')continue
        const rows=[]
        for(const v of x.price_changes){
          if(v.epoch!==this.last.epoch||v.seq<=this.last.seq)return this.reset('cursor',true)
          rows.push([v.asset_id,v.epoch,v.seq,v.side,+v.price,+v.size])
        }
        // Endpoint equality alone can miss a contradictory intermediate
        // delta followed by a matching update inside the same packet.
        z.paths[lane.id].push(JSON.stringify([+x.timestamp,rows]))
        if(lane.id===0)z.primary.push(x)
      }
    }
    if(books.some(x=>!x?.synced(at)||!x.cursors[0]||!x.cursors[1]))return
    const {epoch,seq}=b.cursors[0]
    if(books.some(x=>x.cursors[0].epoch!==epoch))return this.reset('epoch',true)
    if(books.some(x=>x.cursors[0].seq!==seq))return
    if(books.some(x=>x!==b&&!this.compare(b,x,at)))return this.reset('depth',true)
    if(this.last){
      const {primary,paths}=this.buffer
      if(paths.some(p=>p.length!==paths[0].length||p.some((s,i)=>s!==paths[0][i])))
        return this.reset('delta_path',true)
      if(seq===this.last.seq||!primary.length)return
      this.out.push(b,JSON.stringify(primary),at)
    }else{
      // First push only supplies a fresh snapshot through publishOne.
      this.out.push(b,'[]',at)
    }
    this.last={epoch,seq,tick:meta.tickVersion??0}
    this.lastStep=meta.tickSize
    this.buffer=null
  }
}
