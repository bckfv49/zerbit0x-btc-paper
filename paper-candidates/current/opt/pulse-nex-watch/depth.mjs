import {applyTick} from '../zerbit-competition/tick-rules.mjs'
import {Books} from './core/nex-book.mjs'
import {createHash} from 'node:crypto'
export const fresh=500
// A snapshot is immutable once published. Reuse unchanged top levels between deltas.
const cached=new WeakMap()
function top(map,bids){
 let a=cached.get(map)
 if(a)return a
 a=[]
 for(const p of map.keys()){
  if(a.length===5&&(bids?p<a[4][0]:p>a[4][0]))continue
  let k=a.length
  while(k>0&&(bids?p>a[k-1][0]:p<a[k-1][0]))k--
  a.splice(k,0,[p,map.get(p)])
  if(a.length>5)a.pop()
 }
 cached.set(map,a)
 return a
}
function invalidate(b,m,rows){
 for(const r of rows){
  const map=b.books[m.tokens.indexOf(r.asset_id)]?.[r.side]
  if(!map)continue
  const a=cached.get(map)
  if(a&&(a.length<5||(r.side==='BUY'?+r.price>=a[4][0]:+r.price<=a[4][0])))cached.delete(map)
 }
}
export function snapshot(b,rx){
 if(!b.ready(rx)||!b.cursors.every(x=>x&&Number.isSafeInteger(x.seq)&&x.epoch))return null
 const [up,down]=b.books.map((x,i)=>({t:x.t,received:x.rx,...b.cursors[i],
    bids:top(x.BUY,true),asks:top(x.SELL,false)}))
 return {type:'book',slug:b.meta.slug,tickSize:b.meta.tickSize,rx,up,down}
}
export function ready(x,t){
 return !!x&&x.rx<=t&&x.up.epoch===x.down.epoch&&x.up.seq===x.down.seq&&
  [x.up,x.down].every(z=>z.epoch&&z.asks.length&&z.bids.length&&z.t<=t&&z.received<=t&&t-Math.min(z.t,z.received)<=fresh)
}
export function priorAt(events,t){
 for(let i=events.length-1;i>=0;i--){
  const x=events[i]
  if(x.rx<=t)return ready(x,t)?x:null
 }
 return null
}
export function trade(x,meta,rx){
 const i=meta.tokens.indexOf(x.asset_id),price=+x.price,size=+x.size,t=+x.timestamp
 if(i<0||!(price>0&&price<1&&size>0&&Number.isFinite(size)&&Number.isSafeInteger(t)&&t>0)||!['BUY','SELL'].includes(x.side))return null
 // Do not turn equal anonymous matches into one synthetic transaction.
 const id=x.transaction_hash?createHash('sha256').update(String(x.transaction_hash)).digest('hex').slice(0,24):null
 return {type:'trade',rx,t,slug:meta.slug,side:x.side,i,price,size,id}
}
export class Stream {
 constructor(meta,send){
  this.meta=meta;this.send=send;this.history=[];this.book=new Books(meta,fresh)
  this.bad=true;this.last=null;this.prevRx=0
 }
 reset(rx,reason){
  this.history.length=0;this.last=null
  if(!this.bad)this.send({type:'gap',rx,slug:this.meta.slug,reason})
  this.bad=true
 }
 tick(rx){
  if(this.last&&!ready(this.last,rx))this.reset(rx,'stale')
 }
 feed(x,rx){
  const b=this.book,m=this.meta
  if(x.market!==m.condition)return
  if(rx<this.prevRx){this.reset(rx,'clock');throw Error('clock')}
  this.prevRx=rx
  this.tick(rx)
  if(x.event_type==='tick_size_change'){
   if(applyTick(m,x,rx))this.reset(rx,'tick')
   return
  }
  if(x.event_type==='last_trade_price'){
   const a=trade(x,m,rx)
   if(a&&!this.bad&&rx>=a.t&&rx-a.t<=fresh)this.send(a)
   return
  }
  if(!['book','price_change'].includes(x.event_type))return
  const n=b.changes+b.snapshots
  try{b.read(x,rx)}catch(err){this.reset(rx,err.message);throw err}
  if(b.blocked){this.reset(rx,'quarantine');throw Error('quarantine')}
  if(n===b.changes+b.snapshots)return
  if(x.event_type==='book'&&applyTick(m,x,rx))this.reset(rx,'tick')
  if(x.event_type==='price_change')invalidate(b,m,x.price_changes)
  const s=snapshot(b,rx)
  if(!s){this.reset(rx,'unaligned');return}
  if(this.last&&this.last.up.epoch!==s.up.epoch)this.reset(rx,'epoch')
  if(this.last&&(s.up.t<this.last.up.t||s.down.t<this.last.down.t)){
   this.reset(rx,'backwards');throw Error('backwards')
  }
  this.last=s;this.bad=false
  const h=this.history
  if(h.length>0&&h.at(-1).rx===rx)h[h.length-1]=s
  else h.push(s)
  if(h.length>=1200)h.splice(0,300)
  this.send(s)
 }
}
export function market(req,e){
 const m=e.markets?.find(x=>x.slug===req.slug),arr=a=>typeof a==='string'?JSON.parse(a):a
 if(!m||m.closed||m.acceptingOrders!==true)throw Error('inactive')
 const tokens=m.positionIds??arr(m.clobTokenIds),f=m.feeSchedule
 const min=+m.orderMinSize,tickSize=+m.orderPriceMinTickSize
 if(Date.parse(m.eventStartTime)!==req.start*1000||Date.parse(m.endDate)!==req.end*1000||
    arr(m.outcomes).join(',')!=='Up,Down'||tokens.length!==2||tokens[0]===tokens[1]||
    !tokens.every(x=>typeof x==='string'&&/^\d+$/.test(x))||!/^0x[0-9a-f]{64}$/i.test(m.conditionId)||
    !m.description.includes('60-second')||!m.description.toLowerCase().includes('chainlink')||
    f?.takerOnly!==true||f.exponent!==1||!Number.isFinite(f.rate)||f.rate<0||f.rate>.10||
    !(min>0&&min<=100)||![.1,.01,.005,.0025,.001,.0001].includes(tickSize))throw Error('metadata')
 return {...req,condition:m.conditionId,tokens,rate:f.rate,min,tickSize}
}
export function verdict(m,e){
 const x=e.markets?.find(v=>v.slug===m.slug)
 if(!x||x.conditionId!==m.condition||x.closed!==true||Date.parse(x.endDate)!==m.end*1000||
    (x.umaResolutionStatus!=='resolved'&&x.resolutionStatus!=='resolved'))return null
 const arr=a=>typeof a==='string'?JSON.parse(a):a
 if(arr(x.outcomes).join(',')!=='Up,Down')return null
 const a=arr(x.outcomePrices).map(Number)
 return a.length===2&&a[0]===1&&a[1]===0?0:a.length===2&&a[0]===0&&a[1]===1?1:null
}
