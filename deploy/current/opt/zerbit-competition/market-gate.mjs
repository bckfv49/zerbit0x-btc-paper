// Public metadata only. There is no order submission or retry on this path.
export class MarketGate {
  constructor(clock=Date.now,request=(...args)=>fetch(...args)){
    this.clock=clock;this.request=request;this.resume=0;this.next=0;this.checked=0
  }
  open(meta){
    if(meta===this.meta)return
    this.meta=meta;this.next=0
    // Initial acceptance comes from the Gamma market lookup.
    this.checked=this.clock();this.reason=null
  }
  blocked(t){
    if(!this.meta)return 'no_market'
    if(this.restart||t<this.resume)return 'restart_hold'
    if(this.reason)return this.reason
    return t-this.checked>30000?'status_stale':null
  }
  async poll(meta,t){
    this.open(meta)
    if(!meta||this.busy||t<this.next)return
    this.next=t+10000
    this.busy=true
    try{
      const response=await this.request('https://clob.polymarket.com/markets/'+meta.condition,
        {signal:AbortSignal.timeout(3500)})
      if(meta!==this.meta)return
      if(response.status===425){this.restart=true;return}
      if(!response.ok)throw Error('http')
      const v=await response.json()
      if(meta!==this.meta)return
      if(v.condition_id!==meta.condition||typeof v.accepting_orders!=='boolean')throw Error('metadata')
      this.checked=this.clock()
      if(this.restart){this.restart=false;this.resume=this.checked+120000}
      this.reason=v.closed||!v.active||!v.accepting_orders||v.post_only||v.postOnly||v.paused?'not_accepting':null
    }catch{this.errors=(this.errors??0)+1}
    finally{this.busy=false}
  }
  report(t){return {checked:this.checked,reason:this.blocked(t),resume:this.resume,errors:this.errors??0}}
}
