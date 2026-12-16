// Each websocket owns a separate snapshot, cursor pair, execution clock and prints.
// Only the decision may choose a lane. No fill can switch to a better price later.
import {Books as Reference,Retry,failure} from './nex-book.mjs'
import {upgradeBooks} from '../pulse-book/engine.mjs'
const Books=upgradeBooks(Reference)
import {Releases} from './release.mjs'
const URL='wss://ws-subscriptions-clob.polymarket.com/ws/market'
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
  constructor({limit,relay,fault,onPrint,onClose,dual=true,guard=null,printsOnly=false}){
    Object.assign(this,{limit,relay,fault,onPrint,onClose,dual,printsOnly})
    this.lanes=[0,1].map(id=>({id,release:new Releases(guard),retry:new Retry(),next:0,backlog:0,ping:0,opens:0}))
    this.health={checks:0,primaryReady:0,backupReady:0,backupOnly:0,selectedBackup:0,conflicts:0,bothConnected:0}
  }
  get primary(){return this.lanes[0].book}
  select(t){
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
  live(b){return b!=null&&this.lanes[b.lane]?.book===b}
  release(b){return this.lanes[b.lane].release}
  get counts(){
    const [a,b]=this.lanes.map(l=>l.release.counts)
    return {priced:a.priced+b.priced,skipped:a.skipped+b.skipped}
  }
  describe(t){
    return {...this.health,relayLane:this.relayBook?.lane??null,lanes:this.lanes.map(l=>({opens:l.opens,age:l.book?.age(t)??null,
      connected:l.socket?.readyState===1,releases:l.release.counts}))}
  }
  disconnect(l,reason){
    const old=l.socket,b=l.book
    if(!old)return
    if(this.relayBook===b){this.relay?.reset();this.relayBook=null}
    l.release.cancel(Date.now(),reason==='shutdown'?'shutdown':'disconnect')
    this.onClose(reason==='shutdown'?'shutdown':'disconnect',b)
    // A voluntary backlog reset already has an 8-10 s per-lane cooldown.
    // Once we saw sequenced data, do not add up to 8 s of connection
    // failure backoff to it. Keep exponential retries for actual errors.
    const healthy=b.sequenced>0&&(reason==='nex_backlog'||Date.now()-l.opened>15000)
    l.socket=null;l.book=null;l.next=reason?Date.now()+l.retry.delay(healthy):0
    old.close()
    if(reason&&reason!=='shutdown')this.fault((l.id?'backup_':'')+reason)
  }
  close(reason){
    for(const l of this.lanes){this.disconnect(l,reason);l.next=0;l.backlog=0;l.retry=new Retry()}
    this.comparison=null;this.meta=null;this.standbyAt=null;this.nextReset=0
  }
  connect(l,meta,t){
    const s=l.socket=new WebSocket(URL)
    const b=l.book=new Books(meta,this.limit)
    b.lane=l.id
    l.opened=t;l.opens++;l.ping=t
    s.onopen=()=>{if(s===l.socket)s.send(JSON.stringify({type:'market',assets_ids:meta.tokens,custom_feature_enabled:l.id===0}))}
    s.onmessage=e=>{
      if(s!==l.socket||e.data==='PONG')return
      const at=Date.now()
      // A pending order must freeze depth BEFORE the next exchange update.
      // Only a single matching non-trade event may bypass parsed callbacks.
      let handled
      try{
        handled=this.printsOnly&&l.release.ingest(b,e.data,at)
      }catch(err){
        if(!b.failed)throw err
        return this.disconnect(l,failure(err))
      }
      if(handled){
        if(b.blocked)this.onClose('quarantine',b)
      }else{
        let messages
        try{
          const data=JSON.parse(e.data)
          messages=Array.isArray(data)?data:[data]
        }catch{return this.disconnect(l,'bad_book')}
        for(const x of messages){
          try{l.release.read(b,x,at)}
          catch(err){
            // Do not turn storage failures into a silent reconnect.
            if(!b.failed)throw err
            return this.disconnect(l,failure(err))
          }
          if(b.blocked)this.onClose('quarantine',b)
          else this.onPrint(x,at,b)
        }
      }
      // Relay one contiguous stream. On a failover force a fresh snapshot,
      // never splice updates from both sockets into the same client book.
      if(this.relay){
        if(!this.relayBook&&usable(b,at))this.relayBook=this.select(at)
        if(this.relayBook===b)this.relay.push(b,e.data,at)
      }
    }
    s.onclose=s.onerror=()=>{if(s===l.socket)this.disconnect(l,'book_disconnect')}
  }
  tick(meta,t){
    if(!meta)return
    if(this.meta&&this.meta!==meta)this.close()
    this.meta=meta
    const [a,b]=this.lanes
    // Keep both streams open. Stagger the initial handshakes by one tick.
    this.standbyAt??=t+250
    for(const l of this.lanes){
      if(!l.socket&&t>=l.next&&(!l.id||(this.dual&&t>=this.standbyAt)))this.connect(l,meta,t)
      if(!l.socket)continue
      const w=l.book
      if(w.staleSince&&t-w.staleSince>1500&&t>=l.backlog&&w.age(t)>this.limit&&t>=(this.nextReset??0)){
        // Stagger voluntary backlog resets, never defer a sequence-gap reset.
        this.nextReset=t+750
        l.backlog=t+8000+Math.floor(Math.random()*2000)
        this.disconnect(l,'nex_backlog');continue
      }
      if(t-(w.last||l.opened)>12000){this.disconnect(l,'book_idle');continue}
      if(w.blocked&&t-w.blocked>3000){this.disconnect(l,'resync_timeout');continue}
      if(t-l.ping>=8000&&l.socket.readyState===1){l.ping=t;l.socket.send('PING')}
    }
    const selected=this.select(t),h=this.health
    const handoff=selected&&this.relayBook&&!usable(this.relayBook,t)
    const conflict=!selected&&usable(a.book,t)&&usable(b.book,t)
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
    if(selected?.lane===1)h.selectedBackup++
    if(!selected&&ok&&bk)h.conflicts++
  }
}
