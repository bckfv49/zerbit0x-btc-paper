// Public metadata only. Compare against the actual condition, not the legacy
// 1000 bps fee flag. No trading API, order submission, or polling /tick-size.
import {trace,recordingEnabled} from '../zerbit-competition/recorder.mjs'
export function auditMarket(meta,v){
  if(!v||v.c!==meta.condition||!Array.isArray(v.t)||v.t.length!==2||
    !meta.tokens.every((id,i)=>v.t.some(x=>x.t===id&&x.o===(i?'Down':'Up')))||
    !Number.isFinite(v.mos)||v.mos<=0||![.1,.01,.001,.0001].includes(v.mts))throw Error('wrong_market')
  const rate=Object.hasOwn(v,'fd')?v.fd?.r:0
  if(!Number.isFinite(rate)||rate<0)throw Error('bad_schedule')
  const mismatch=rate!==meta.rate||v.mos!==meta.min||
    (rate>0&&(v.fd.e!==1||v.fd.to!==true))||v.mts>meta.tickSize
  return {rate,min:v.mos,tickSize:v.mts,takerDelay:v.itode===true,mismatch}
}
export class MarketGate {
  constructor(clock=Date.now,request=(...args)=>fetch(...args)){
    this.clock=clock;this.request=request;this.resume=0;this.next=0;this.checked=0
  }
  open(meta){
    if(meta===this.meta)return
    this.meta=meta;this.next=0
    this.audit=null;this.nextAudit=0
    this.acceptedStarted=0;this.acceptedAt=0;this.confirmed=false
    // Initial acceptance comes from the Gamma market lookup.
    this.checked=this.clock();this.reason=null
    this.log('open',meta,this.checked)
  }
  log(phase,meta,at,detail){
    if(recordingEnabled)trace('pulse-traders','gate',{phase,slug:meta?.slug,condition:meta?.condition,step:meta?.tickSize,
      current:meta===this.meta,...this.report(at),...detail},at)
  }
  blocked(t){
    if(!this.meta)return 'no_market'
    if(this.restart||t<this.resume)return 'restart_hold'
    if(this.reason)return this.reason
    if(this.audit?.mismatch)return 'market_rules_mismatch'
    return t-this.checked>30000?'status_stale':null
  }
  async verify(meta){
    const requestId=this.latestAudit=(this.latestAudit??0)+1
    const version=meta.tickVersion,started=this.clock()
    let refined=false,status,age,failed=false
    this.log('audit_request',meta,started,{requestId})
    try{
      const res=await this.request('https://clob.polymarket.com/clob-markets/'+meta.condition,
        {signal:AbortSignal.timeout(3500)})
      status=res.status
      if(meta!==this.meta)return
      if(res.status===425){this.restart=true;return}
      if(!res.ok)throw Error('http')
      const data=await res.json()
      if(meta!==this.meta)return
      if(this.latestAudit!==requestId)return
      const previous=this.audit
      const checked=auditMarket(meta,data)
      age=Number(res.headers?.get?.('age')??0)
      if(!Number.isFinite(age)||age<0||age>2)throw Error('stale_audit')
      if(meta.tickVersion!==version&&checked.tickSize!==meta.tickSize){
        // Recheck the grid. A conflicting fee or lot size must still block
        // new entries while the newer WebSocket grid is being confirmed.
        this.nextAudit=0
        if(!auditMarket({...meta,tickSize:checked.tickSize},data).mismatch)return
      }
      // Gamma can still advertise the coarser default at the first snapshot.
      // Never loosen the gate on fees, token identity, size or a coarser CLOB.
      if(!checked.mismatch&&checked.tickSize<meta.tickSize){
        meta.tickSize=checked.tickSize
        meta.tickVersion=(meta.tickVersion??0)+1
        meta.gridRx=this.clock()
        refined=true
      }
      this.audit={...checked,at:this.clock()}
      if(checked.mismatch&&!previous?.mismatch)this.discrepancies=(this.discrepancies??0)+1
    }catch{
      // Never replace a known fee with zero on an unavailable endpoint.
      // Preserve a mismatch until a verified matching response or rollover.
      failed=true
      if(meta===this.meta)this.auditErrors=(this.auditErrors??0)+1
    }finally{
      this.log('audit_response',meta,this.clock(),{requestId,started,status,age,failed,refined,superseded:this.latestAudit!==requestId})
    }
    if(refined)this.onRefine?.(this.clock())
  }
  async poll(meta,t){
    this.open(meta)
    if(meta&&t>=this.nextAudit&&Number.isFinite(meta.tickSize)&&meta.tickSize>0){
      this.nextAudit=t+(this.audit?.mismatch?10000:30000)
      void this.verify(meta)
    }
    if(!meta||this.busy||t<this.next)return
    this.next=t+10000
    this.busy=true
    const started=this.clock()
    let status,age,accepting,failed=false
    this.log('status_request',meta,started)
    try{
      const response=await this.request('https://clob.polymarket.com/markets/'+meta.condition,
        {signal:AbortSignal.timeout(3500)})
      status=response.status
      if(meta!==this.meta)return
      if(response.status===425){this.restart=true;this.acceptedStarted=this.acceptedAt=0;return}
      if(!response.ok)throw Error('http')
      const v=await response.json()
      if(meta!==this.meta)return
      if(v.condition_id!==meta.condition||typeof v.accepting_orders!=='boolean')throw Error('metadata')
      this.checked=this.clock();this.confirmed=true
      accepting=v.accepting_orders
      age=response.headers?.get?.('age')
      const post=meta.period===300&&this.checked>=meta.end*1000
      // Only a new request can witness the post-close window. An absent
      // cache age is not evidence that the origin was reached.
      const fresh=post?started>meta.end*1000&&started<=this.checked&&age==='0'&&
        v.market_slug===meta.slug&&v.active===true&&v.closed===false&&
        !v.post_only&&!v.postOnly&&!v.paused:Number(age??0)<=2
      this.acceptedAt=v.accepting_orders===true&&fresh?this.checked:0
      this.acceptedStarted=this.acceptedAt?started:0
      if(this.restart){this.restart=false;this.resume=this.checked+120000}
      this.reason=v.closed||!v.active||!v.accepting_orders||v.post_only||v.postOnly||v.paused?'not_accepting':null
    }catch{failed=true;if(meta!==this.meta)return;this.acceptedStarted=this.acceptedAt=0;this.errors=(this.errors??0)+1}
    finally{
      this.busy=false
      this.log('status_response',meta,this.clock(),{started,status,age,accepting,failed})
    }
  }
  report(t){return {checked:this.checked,acceptedStarted:this.acceptedStarted,acceptedAt:this.acceptedAt,reason:this.blocked(t),resume:this.resume,errors:this.errors??0,
    clob:this.audit??null,auditErrors:this.auditErrors??0,discrepancies:this.discrepancies??0}}
}
