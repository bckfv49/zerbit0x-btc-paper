// Separate from the 1s candles used by the signal engine.
export const guarded=new Set(['grid','mo','tms'])
export const cancelLatency=50
export function watchOrders(a,p,spot,at,record){
 if(!p?.orders.length)return
 for(const o of p.orders){
  if(!o.passive||o.cancelAt||at>=o.deadline)continue
  const sign=(o.side===0?1:-1)*(o.sell?-1:1)
  const valid=Number.isFinite(spot)&&spot>0&&o.refSpot>0
  if(valid&&(spot/o.refSpot-1)*10000*sign> -2.5+1e-9)continue
  o.cancelAt=at+cancelLatency
  o.cancelReason=valid?'adverse':'spot_gap'
  record(p,at,'cancel_request',{id:o.id,why:o.cancelReason,ref:o.refSpot,spot,due:o.cancelAt})
 }
}
export class TradeSpot{
 constructor(observe,fault){this.observe=observe;this.fault=fault;this.next=0}
 price(now){
  return this.last&&this.last.t<=now&&now-this.last.t<=1500?this.last.p:null
 }
 clear(now){
  this.last=null
  this.observe(null,now)
 }
 read(v,now){
  const t=v.T,id=v.t,p=Number(v.p)
  if(v.e!=='trade'||v.s!=='BTCUSDT'||!Number.isSafeInteger(t)||!Number.isSafeInteger(id)||
     !Number.isFinite(p)||p<=0||t>now||now-t>500)return
  const prev=this.last
  if(prev&&id<=prev.id)return
  if(prev&&(id!==prev.id+1||t<prev.t||now-prev.t>1500)){
   this.fault('risk_gap');this.clear(now)
  }
  this.receivedAt=now
  this.last={id,t,p}
  if(this.last.p!==prev?.p)this.observe(p,now)
 }
 tick(now){
  if(this.last&&this.price(now)===null)this.clear(now)
  // Invalidating a stale reference must not reset the socket's idle clock.
  if(this.socket&&now-this.receivedAt>12000)this.socket.onclose()
  if(this.socket||now<this.next)return
  this.receivedAt=now
  const s=this.socket=new WebSocket('wss://stream.binance.com:443/ws/btcusdt@trade')
  s.onclose=s.onerror=()=>{
   if(this.socket!==s)return
   this.close();this.next=Date.now()+1500
   this.fault('risk_socket');this.clear(Date.now())
  }
  s.onmessage=e=>{
   if(this.socket!==s)return
   let x
   try{x=JSON.parse(e.data)}catch{return s.onclose()}
   this.read(x,Date.now())
  }
 }
 close(){const s=this.socket;this.socket=null;s?.close()}
}
