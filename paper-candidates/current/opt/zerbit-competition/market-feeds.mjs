import {trace,recordingEnabled} from './recorder.mjs'
// Each websocket owns a separate snapshot, cursor pair, execution clock and prints.
// Only independent, sequenced books may participate. Never select by price.
import {transport as openWire,marketUrl as URL} from './wire.mjs'
import {Books as Reference,Retry,failure} from './nex-book.mjs'
import {upgradeBooks} from '../pulse-book/engine.mjs'
const Books=upgradeBooks(Reference)
import {Releases} from './release.mjs'
import {applyTick,isTick} from './tick-rules.mjs'
import {PairedRelay} from './paired-relay.mjs'
const usable=(b,t)=>b?.synced(t)&&!!b.cursors[0]&&!!b.cursors[1]
function equalLevels(a,b){
  if(a.size!==b.size)return false
  for(const [p,size] of a)if(b.get(p)!==size)return false
  return true
}
export function selectBook(a,b,t){
  if(!usable(a,t))return usable(b,t)?b:null
  if(!usable(b,t))return a
  return compareUsable(a,b,t)
}
function compareUsable(a,b,t){
  const x=a.cursors[0],y=b.cursors[0]
  if(x.epoch!==y.epoch)return null
  if(x.seq!==y.seq)return x.seq>y.seq?a:b
  if(a.core&&b.core){
    if(!a.core.sameDepth(b.core))return null
  }else if(a.books.some((v,i)=>v.bid!==b.books[i].bid||v.ask!==b.books[i].ask||
    !equalLevels(v.BUY,b.books[i].BUY)||!equalLevels(v.SELL,b.books[i].SELL)))return null
  return a.age(t)<=b.age(t)?a:b
}
export class MarketFeeds {
  constructor({limit,relay,fault,onPrint,onClose,dual=true,guard=null,printsOnly=false,transport='js',third=false,pinned=null,standby=false,proofWait=null}){
    Object.assign(this,{limit,relay,fault,onPrint,onClose,dual,guard,printsOnly,transport,third,pinned})
    this.lanes=(third&&dual?[0,1,2]:[0,1]).map(id=>({id,release:new Releases(guard,{wait:proofWait}),retry:new Retry(),next:0,backlog:0,ping:0,opens:0}))
    if(standby&&third&&dual)this.spare={id:3,release:new Releases(guard,{wait:proofWait}),retry:new Retry(),next:0,backlog:0,ping:0,opens:0}
    this.health={checks:0,primaryReady:0,backupReady:0,backupOnly:0,selectedBackup:0,conflicts:0,bothConnected:0,thirdOnly:0,noFreshPair:0,oneSided:0}
  }
  get primary(){return this.lanes[0].book}
  get tickSize(){return isTick(this.meta?.tickSize)?this.meta.tickSize:null}
  get tickAt(){return this.meta?.tickAt??0}
  readTick(l,x,at,onInvalid){
    const meta=l.book.meta
    // Even in a millisecond tie, metadata on the trailing token must
    // not replace an already observed later sequence from this lane.
    if(x.event_type==='book'&&l.grid?.market===x.market&&l.grid.epoch===x.epoch&&l.grid.seq>x.seq)return true
    const version=meta.tickVersion
    let changed
    try{
      changed=applyTick(meta,x,at,this.guard,{primary:l.id===0})
    }catch(err){
      if(err.message!=='tick')throw err
      onInvalid?.()
      this.disconnect(l,'tick')
      return false
    }
    // Keep claims before any relay strips stale metadata. A later arrival
    // can overwrite the shared grid, but cannot resolve a peer disagreement.
    if(l.id!==3&&this.dual&&x.market===meta.condition&&meta.tokens.includes(x.asset_id)){
      const t=+x.timestamp
      if(x.event_type==='book'&&x.epoch&&Number.isSafeInteger(x.seq)){
        const old=l.grid,step=+x.tick_size
        const comparable=old?.market===x.market&&old.epoch===x.epoch
        const same=comparable&&old.seq===x.seq
        l.grid={market:x.market,epoch:x.epoch,seq:x.seq,step,t,
          conflict:!isTick(step)||same&&(old.conflict||old.step!==step)}
      }else if(x.event_type==='tick_size_change'&&meta.tickVersion!==version){
        const old=this.transition,step=meta.tickSize
        this.transition={market:x.market,t,step,conflict:old?.market===x.market&&old.t===t&&
          (old.conflict||old.step!==step)}
      }
    }
    if(changed){
      trace('zerbit-competition','tick',{lane:l.id,start:meta.start,step:meta.tickSize,exchange:meta.tickAt},at)
      this.health.tickChanges=(this.health.tickChanges??0)+1
      // Tick metadata is market-wide. Never splice prices or cursors from
      // another lane into the contiguous feed a client already follows.
      if(this.relayBook&&this.relayBook!==l.book)this.relay?.tick?.(meta,x.asset_id)
    }
    return true
  }
  select(t){
    const first=this.pair(t)
    if(this.lanes.length<3)return first
    const c=this.lanes[2].book
    if(!usable(c,t))return first
    // Do not conceal a disagreement between the first two lanes.
    if(!first)return this.lanes.some(l=>l.id<2&&usable(l.book,t))?null:c
    return compareUsable(first,c,t)
  }
  pair(t){
    const a=this.primary,b=this.lanes[1].book
    if(!usable(a,t))return usable(b,t)?b:null
    if(!usable(b,t))return a
    if(a.cursors[0].seq!==b.cursors[0].seq)return compareUsable(a,b,t)
    const x=this.comparison
    if(x&&x.a===a&&x.b===b&&x.seq===a.cursors[0].seq&&x.snaps===a.snapshots+b.snapshots)return x.book
    const book=compareUsable(a,b,t)
    this.comparison={a,b,seq:a.cursors[0].seq,snaps:a.snapshots+b.snapshots,book}
    return book
  }
  lane(b){return b.lane===3?this.spare:this.lanes[b.lane]}
  live(b){return b!=null&&this.lane(b)?.book===b}
  release(b){return this.lane(b).release}
  // A parked connection has no prices. It cannot provide a trading signal.
  // Subscribe only after a Fast decision, and only for that instant.
  arm(t){
    const l=this.spare
    if(!l||l.wakeAt!=null||l.socket?.readyState!==1||!l.socket.wake?.())return false
    l.wakeAt=t
    this.health.armed=(this.health.armed??0)+1
    return true
  }
  parked(meta,t){
    const l=this.spare
    if(!l||t<meta.start*1000)return
    if(l.socket){
      if(l.wakeAt==null)return
      if(t-l.wakeAt<=1200||l.release.pending.size||this.pinned?.(l.book)||t<(l.hold??0))return
      this.disconnect(l,null)
      l.next=t+500
    }
    if(t>=l.next&&t<(meta.start+300)*1000-1500)this.connect(l,meta,t)
  }
  get counts(){
    return this.lanes.reduce((v,l)=>({priced:v.priced+l.release.counts.priced,
      skipped:v.skipped+l.release.counts.skipped}),{priced:0,skipped:0})
  }
  describe(t){
    return {...this.health,pairedClients:this.relay?.paired?.count(),tickSize:this.tickSize??null,ended:!!this.ended,standby:this.spare?{connected:this.spare.socket?.readyState===1,
      opens:this.spare.opens,at:this.spare.wakeAt??null}:null,relayLane:this.relayBook?.lane??null,lanes:this.lanes.map(l=>({opens:l.opens,age:l.book?.age(t)??null,
      connected:l.socket?.readyState===1,releases:l.release.counts}))}
  }
  disconnect(l,reason){
    const old=l.socket,b=l.book
    if(!old)return
    trace('zerbit-competition','disconnect',{lane:l.id,connection:l.opened,start:b?.meta.start,reason:reason||'rotation'})
    if(l.id!==3)this.paired?.reset('disconnect')
    if(this.relayBook===b){this.relay?.reset();this.relayBook=null}
    l.release.cancel(Date.now(),reason==='shutdown'?'shutdown':'disconnect')
    this.onClose(reason==='shutdown'?'shutdown':'disconnect',b)
    // A voluntary backlog reset already has an 8-10 s per-lane cooldown.
    // Once we saw sequenced data, do not add up to 8 s of connection
    // failure backoff to it. Keep exponential retries for actual errors.
    const healthy=b.sequenced>0&&(reason==='nex_backlog'||Date.now()-l.opened>15000)
    l.socket=null;l.book=null;l.next=reason?Date.now()+l.retry.delay(healthy):0
    old.close()
    if(reason&&reason!=='shutdown')this.fault((l.id===3?'standby_':l.id===2?'reserve_':l.id?'backup_':'')+reason)
  }
  close(reason){
    for(const l of this.lanes){this.disconnect(l,reason);l.next=0;l.backlog=0;l.retry=new Retry()}
    if(this.spare){
      this.disconnect(this.spare,reason)
      this.spare.next=0;this.spare.retry=new Retry()
    }
    this.comparison=null;this.meta=null;this.standbyAt=null;this.nextReset=0
    this.ended=false
  }
  connect(l,meta,t){
    const idle=l.id===3
    if(idle){l.wakeAt=null;l.hold=0}
    const s=l.socket=openWire(URL,[idle?'park':'market',...meta.tokens,l.id===0?1:0].join(' '),this.transport)
    const b=l.book=new Books(meta,this.limit)
    b.lane=l.id
    l.opened=t;l.opens++;l.ping=t
    trace('zerbit-competition','connection',{lane:l.id,connection:t,start:meta.start,condition:meta.condition,tokens:meta.tokens,step:meta.tickSize},t)
    s.onopen=()=>{
      if(s!==l.socket)return
      if(idle){
        // The fallback client has no parked mode.
        if(!s.wake){this.disconnect(l,null);l.next=Date.now()+30000}
        return
      }
      s.send(JSON.stringify({type:'market',assets_ids:meta.tokens,initial_dump:true,custom_feature_enabled:l.id===0}))}
    s.onmessage=e=>{
      if(s!==l.socket||e.data==='PONG')return
      const at=Date.now()
      // Capture before the native fast path, parsing, filtering or relay rewriting.
      if(recordingEnabled)trace('zerbit-competition','book_frame',{lane:l.id,connection:l.opened,
        start:meta.start,wireRx:e.received,raw:String(e.data)},at)
      // A pending order must freeze depth BEFORE the next exchange update.
      // Only a single matching non-trade event may bypass parsed callbacks.
      const before=b.snapshots,beforeTick=b.meta.tickVersion??0
      // Only the active primary stream, never the warm or redundant copies.
      const monitor=l.id===0&&this.relay?.lagFrame
      const changes=b.changes,upVersion=monitor?b.books[0]?.version:undefined
      let exchange,newest
      let handled,relayData=e.data
      // An upstream sequence error can disconnect this socket before the
      // paired reader sees the failed frame. Preserve its sequence barrier.
      const failedFrame=()=>{
        if(!idle&&this.relay?.paired&&this.dual){
          this.paired??=new PairedRelay(this,compareUsable)
          let data
          try{data=JSON.parse(e.data)}catch{}
          const items=Array.isArray(data)?data:[data]
          this.paired.out.dispute?.(b.meta,items,at)
          this.paired.quarantine(l,items,at)
        }
      }
      const badBook=err=>{
        if(!b.failed)throw err
        failedFrame()
        return this.disconnect(l,failure(err))
      }
      try{
        handled=this.printsOnly&&l.release.ingest(b,e.data,at)
      }catch(err){
        return badBook(err)
      }
      if(handled){
        if(monitor&&(b.changes!==changes||b.snapshots!==before)){
          // Native ingest handles a single event. Reuse its decoded time,
          // including a Down-only update within the same receive millisecond.
          exchange=(b.books[0]?.version!==upVersion?b.books[0]:b.books[1])?.t
        }
        // Rust consumes single book frames directly. Read metadata only for
        // snapshots it accepted, never for a duplicate or an ordinary delta.
        if(b.snapshots>before&&e.data.includes('tick_size')){
          let x
          try{x=JSON.parse(e.data)}catch{return this.disconnect(l,'bad_book')}
          if(x.tick_size!=null&&!this.readTick(l,x,at,failedFrame))return
          if(x.tick_size!=null&&+x.tick_size!==b.meta.tickSize){
            delete x.tick_size
            relayData=JSON.stringify(x)
          }
        }
        if(b.blocked)this.onClose('quarantine',b)
      }else{
        let messages,rejected,edited
        try{
          const data=JSON.parse(e.data)
          messages=Array.isArray(data)?data:[data]
        }catch{return this.disconnect(l,'bad_book')}
        for(const x of messages){
          if(x?.event_type==='tick_size_change'){
            const version=b.meta.tickVersion
            if(!this.readTick(l,x,at,failedFrame))return
            if(b.meta.tickVersion===version){
              ;(rejected??=new Set()).add(x)
              continue
            }
          }
          const snapshots=b.snapshots,previous=b.changes
          try{l.release.read(b,x,at)}
          catch(err){
            // Do not turn storage failures into a silent reconnect.
            return badBook(err)
          }
          if(monitor&&(b.snapshots!==snapshots||b.changes!==previous)){
            // One observation per frame: oldest accepted update measures age,
            // newest detects any future exchange time in the same frame.
            const stamp=+x.timestamp
            exchange=exchange===undefined?stamp:Math.min(exchange,stamp)
            newest=newest===undefined?stamp:Math.max(newest,stamp)
          }
          if(b.snapshots>snapshots&&x.tick_size!=null&&!this.readTick(l,x,at,failedFrame))return
          if(x.event_type==='book'&&x.tick_size!=null&&+x.tick_size!==b.meta.tickSize){
            delete x.tick_size
            edited=true
          }
          if(b.blocked)this.onClose('quarantine',b)
          else this.onPrint(x,at,b)
        }
        // A new subscriber may only know the previous book's timestamp.
        // Do not forward a rejected tick alongside a valid print or update.
        if(rejected||edited){
          const kept=rejected?messages.filter(x=>!rejected.has(x)):messages
          if(!kept.length)return
          relayData=JSON.stringify(kept)
        }
      }
      if(monitor&&exchange!==undefined){
        try{monitor(e.received,at,exchange,newest??exchange)}catch{this.fault('lag_monitor')}
      }
      // Relay one contiguous stream. On a failover force a fresh snapshot,
      // never splice updates from both sockets into the same client book.
      if(!idle&&this.relay){
        if(this.relay.paired&&this.dual){
          this.paired??=new PairedRelay(this,compareUsable)
          this.paired.accept(l,relayData,at,beforeTick)
        }
        if(!this.relayBook&&usable(b,at))this.relayBook=this.select(at)
        if(this.relayBook===b)this.relay.push(b,relayData,at)
      }
    }
    s.onclose=e=>{
      if(s!==l.socket)return
      const resolved=e?.wireReason==='resolved'||(e?.code===1000&&
        String(e.reason).trim().toLowerCase()==='all subscribed assets resolved')
      if(resolved&&!idle){
        // Retire this subscription only. Payouts still require the resolution API.
        this.close()
        this.meta=b.meta;this.ended=true
        this.health.resolvedCloses=(this.health.resolvedCloses??0)+1
        return
      }
      this.disconnect(l,e?.wireReason==='retry_1013'||e?.code===1013?'book_retry_1013':'book_disconnect')
    }
    s.onerror=()=>{if(s===l.socket)this.disconnect(l,'book_disconnect')}
  }
  // Data may still flow continuously while all sockets drift behind venue time.
  // Refresh only an idle, non-selected connection. Never interrupt a resting
  // order, proof, relay, warm market or an unhealthy connection's backoff.
  refresh(meta,t,selected){
    if(!this.third||this.lanes.length!==3||!selected||!Number.isSafeInteger(meta.start)||t<(this.nextReset??0)||
      selected.age(t)<100||t<meta.start*1000||t>=(meta.start+300)*1000-15000)return
    let pick,age=120
    for(const l of this.lanes){
      const b=l.book
      if(!b||l.socket?.readyState!==1||!b.sequenced||b.blocked||b.failed)return
      if(t<l.backlog||b===selected||b===this.relayBook||l.release.pending.size||
        t-b.last>100||this.pinned?.(b))continue
      const lag=b.age(t)
      if(lag>age){pick=l;age=lag}
    }
    if(!pick)return
    this.nextReset=t+2000
    pick.backlog=t+8000+Math.floor(Math.random()*2000)
    this.disconnect(pick,null)
    this.connect(pick,meta,t)
    this.health.refreshed=(this.health.refreshed??0)+1
  }
  tick(meta,t){
    if(!meta)return
    if(this.meta&&this.meta!==meta)this.close()
    this.meta=meta
    if(this.ended)return
    const [a,b]=this.lanes
    // Keep both streams open. Stagger the initial handshakes by one tick.
    this.standbyAt??=t+250
    for(const l of this.lanes){
      if(!l.socket&&t>=l.next&&(!l.id||(this.dual&&t>=this.standbyAt+(l.id-1)*250)))this.connect(l,meta,t)
      if(!l.socket)continue
      const w=l.book
      // A quarantined paired stream may still have fresh upstream books.
      // Re-subscribe for a full baseline without interrupting pinned work.
      if(this.paired?.needsRefresh(w,t)&&!l.release.pending.size&&!this.pinned?.(w)){
        this.disconnect(l,'paired_resync')
        continue
      }
      if(w.staleSince&&t-w.staleSince>(this.third?850:1500)&&t>=l.backlog&&w.age(t)>this.limit&&t>=(this.nextReset??0)&&
        !l.release.pending.size&&!this.pinned?.(w)){
        // Stagger voluntary backlog resets, never defer a sequence-gap reset.
        this.nextReset=t+(this.third?1000:750)
        l.backlog=t+8000+Math.floor(Math.random()*2000)
        const quick=this.third&&w.sequenced>0
        this.disconnect(l,'nex_backlog')
        if(quick)this.connect(l,meta,t)
        continue
      }
      if(t-(w.last||l.opened)>12000){this.disconnect(l,'book_idle');continue}
      if(w.blocked&&t-w.blocked>3000){this.disconnect(l,'resync_timeout');continue}
      if(t-l.ping>=8000&&l.socket.readyState===1){l.ping=t;l.socket.send('PING')}
    }
    const selected=this.select(t),h=this.health
    const handoff=selected&&this.relayBook&&!usable(this.relayBook,t)
    const conflict=!selected&&this.lanes.some(l=>usable(l.book,t))
    if(this.relay&&this.relayBook&&(handoff||conflict)){
      this.relay.reset()
      this.relayBook=selected
    }
    const ok=usable(a.book,t)&&a.book.ready(t),bk=usable(b.book,t)&&b.book.ready(t)
    h.checks++
    if(a.socket?.readyState===1&&b.socket?.readyState===1)h.bothConnected++
    if(ok)h.primaryReady++
    if(bk)h.backupReady++
    if(bk&&!ok)h.backupOnly++
    if(!selected){
      h.noFreshPair++
      // Count once per tick across all lanes. Age alone never proves a
      // network fault. A quiet book can also exceed the freshness limit.
      const why=h.unavailable??={}
      const key=conflict?'conflict':
        this.lanes.some(l=>l.book?.cursors?.[1]&&l.book.age(t)<=this.limit)?'verification':
        this.lanes.some(l=>l.book?.cursors?.[1])?'age':'noSnapshot'
      why[key]=(why[key]??0)+1
    }else if(!selected.ready(t))h.oneSided++
    if(selected?.lane===2&&!ok&&!bk&&selected.ready(t))h.thirdOnly++
    if(selected?.lane>0)h.selectedBackup++
    if(this.third)this.refresh(meta,t,selected)
    this.parked(meta,t)
    if(conflict)h.conflicts++
  }
}
