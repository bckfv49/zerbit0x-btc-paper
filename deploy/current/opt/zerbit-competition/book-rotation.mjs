import {MarketFeeds} from './market-feeds.mjs'

const noop=()=>{}
function equal(a,b){
  return a.start===b.start&&a.condition===b.condition&&a.rate===b.rate&&a.min===b.min&&
    a.tokens[0]===b.tokens[0]&&a.tokens[1]===b.tokens[1]
}

// The future market only builds independent Books. Until the live Gamma lookup
// agrees it has no relay, release jobs, paper callbacks or decision subscribers.
export class BookRotation {
  constructor(options,fetchMarket,clock=Date.now){
    this.options=options
    this.fetchMarket=fetchMarket
    this.clock=clock
    this.stats={requested:0,loaded:0,failed:0,swaps:0,mismatch:0,readyAtSwap:0}
  }
  discard(){
    const stage=this.stage
    this.stage=null
    stage?.feeds?.close('shutdown')
  }
  async prepare(stage){
    stage.loading=true
    this.stats.requested++
    try{
      const meta=await this.fetchMarket(stage.start)
      if(this.stage!==stage||this.clock()>=stage.start*1000)return
      if(meta.start!==stage.start||meta.condition===stage.previous)throw Error('wrong_market')
      stage.meta=meta
      stage.feeds=new MarketFeeds({...this.options,guard:null,relay:null,onPrint:noop,onClose:noop,
        fault:reason=>this.options.fault('warm_'+reason)})
      this.stats.loaded++
    }catch{
      if(this.stage===stage)this.stats.failed++
    }finally{stage.loading=false}
  }
  tick(current,t){
    if(!this.options.dual)return
    const start=Math.floor(t/300000)*300
    if(this.stage&&(this.stage.start<start||this.stage.start>start+300||
      t>=this.stage.start*1000+12000))this.discard()
    if(current?.start===start&&t>=(start+300)*1000-15000){
      this.stage??={start:start+300,previous:current.condition,retry:0}
      const stage=this.stage
      if(!stage.meta&&!stage.loading&&t>=stage.retry&&t<stage.start*1000-750){
        stage.retry=t+3500
        void this.prepare(stage)
      }
    }
    const s=this.stage
    if(s?.feeds)s.feeds.tick(s.meta,t)
  }
  // Called after the old stream was retired and current metadata was checked again.
  activate(current,meta,t){
    const s=this.stage
    if(!s||s.start!==meta.start)return current
    if(!s.feeds||!equal(s.meta,meta)||Math.floor(t/300000)*300!==meta.start){
      if(s.feeds)this.stats.mismatch++
      this.discard()
      return current
    }
    const next=s.feeds
    this.stage=null
    // Keep confirmed WS metadata across the second Gamma lookup. A warm
    // socket must subsequently update the same object as the active gate.
    if(s.meta.tickVersion>0&&(s.meta.tickAt??0)>=(meta.tickAt??0)){
      const {tickSize,tickAt,tickVersion,tickExplicit}=s.meta
      Object.assign(meta,{tickSize,tickAt,tickVersion,tickExplicit})
    }
    next.meta=meta
    next.health=current.health
    next.guard=this.options.guard??null
    if(next.guard)next.guard.nextAudit=0
    for(const lane of [...next.lanes,next.spare]){
      if(!lane)continue
      if(lane.book)lane.book.meta=meta
      lane.release.guard=next.guard
    }
    for(const lane of next.lanes){
      const prev=current.lanes[lane.id]
      lane.opens+=prev.opens
      for(const k of ['priced','skipped'])lane.release.counts[k]+=prev.release.counts[k]
    }
    const {relay,fault,onPrint,onClose}=this.options
    Object.assign(next,{relay,fault,onPrint,onClose})
    const b=next.select(t)
    this.stats.swaps++
    if(b?.ready(t))this.stats.readyAtSwap++
    this.stats.last={market:meta.start,ms:t-meta.start*1000,age:b?.age(t)??null,
      ready:b?.ready(t)??false,connected:next.lanes.filter(l=>l.socket?.readyState===1).length}
    return next
  }
  describe(t){
    const s=this.stage
    return {...this.stats,next:s?.start??null,upcoming:s?.feeds?.describe(t).lanes??null}
  }
}
