// An isolated simulation. Prices are per share, cash and shares rounded to 1e-6.
// Only a print from the public market feed can advance a passive order.
import {executionVersion} from '../zerbit-competition/depth.mjs'
import {onGrid,gridReason} from '../zerbit-competition/execution-clock.mjs'
import {trace,recordingEnabled} from '../zerbit-competition/recorder.mjs'
import {bookSide,bidPrice,levels,depth,quotes,gridOK,decisionBook,watch,forget,continuity,proof,proofWait} from './trader-book.mjs'
export {readBook} from './trader-book.mjs'
import {printId} from '../zerbit-competition/prints.mjs'
import {exposurePlan,reducing,effective} from './entry-budget.mjs'
import {delay,deposit,cap,daily,round,specs,mergeModels,propose} from './rules.mjs'
import {guarded,cancelLatency} from './protection.mjs'
const eps=1e-7, printLag=1500
export const day=t=>Math.floor((t+10800000)/86400000)
export const sum=(xs,f)=>xs.reduce((s,x)=>s+f(x),0)
const fee=(q,p,rate)=>Math.round(q*p*(1-p)*rate*1e5)/1e5
export const initial=()=>({total:0,day:-1,dayNet:0,markets:{},attempts:0,filled:0,parts:0,miss:0,maker:0,taker:0,
 fees:0,equivalent:0,merged:0,blocks:0,windows:0,seq:0,volume:0,exit:0,reason:'waiting',counts:{}})
const marketState=m=>({slug:m.slug,tokens:m.tokens,condition:m.condition,start:m.start,end:m.end,period:m.period,qty:[0,0],basis:[0,0],spent:0,
 net:0,matched:0,orders:[],last:0,exited:false,executions:0,fees:0,paired:0})
export function hold(o,rate){return o.sell?0:o.left*o.px+(o.passive?0:o.left*rate*o.px*(1-o.px)+.0001)}
function roll(a,t){if(day(t)>a.day){a.day=day(t);a.dayNet=0;return true}return false}
// Unverified orders consume the same exposure as their last committed state.
const reserved=p=>p.unknownOrders?.length?p.orders.concat(p.unknownOrders):p.orders
export function risk(a){
 const all=Object.values(a.markets)
 const waiting=sum(all,p=>sum(reserved(p),o=>hold(o,p.rate)))
 // Lock merged proceeds until settlement. Do not spend a hypothetical on-chain refund.
 const debit=sum(all,p=>Math.max(0,p.paired-p.net))
 return {waiting,debit,free:deposit+a.total-waiting-debit}
}
export function check(a,id){
 if(!Number.isFinite(a.total)||risk(a).free<-.00001)throw Error('cash')
 for(const p of Object.values(a.markets)){
  const open=sum(reserved(p),o=>hold(o,p.rate))
  if(p.spent+open>Math.min(specs[id][2],cap)+.00001||!Number.isFinite(p.net)||p.spent<0||p.spent+p.net<-.00001)throw Error('window')
  for(const i of [0,1]){
   const mine=reserved(p).filter(o=>o.side===i)
   if(!Number.isFinite(p.qty[i])||p.qty[i]<-eps||p.basis[i]<-eps||
      sum(mine,o=>o.sell?o.left:0)>p.qty[i]+eps)throw Error('quantity')
  }
 }
}
function note(a,reason){a.reason=reason;a.counts[reason]=(a.counts[reason]||0)+1}
function reject(id,m,at,reason,detail){
 if(recordingEnabled)trace('pulse-traders','reject',{model:id,slug:m.slug,start:m.start,step:m.tickSize,reason,...detail},at)
 return false
}
export function interrupt(p,why,now,record,filter=()=>true,detail={}){
 if(!p?.orders.length)return false
 let dirty=false
 p.orders=p.orders.filter(o=>{
  if(!filter(o))return true
  forget(o)
  o.state='unknown';o.unknownReason=why;o.unknownAt=now
  ;(p.unknownOrders??=[]).push(o)
  record(p,now,'unknown',{id:o.id,left:o.left,why,placed:o.placed,target:o.due,...detail})
  dirty=true
  return false
 })
 return dirty
}
// External cancellation, rotation and outcome events have no execution proof.
// The only path to a confirmed miss is activation against the observed book.
export function cancel(a,p,why,now,record,filter){
 return interrupt(p,why,now,record,filter)
}
function confirmed(a,p,o,why,now,record,evidence){
 if(o.left===o.qty)a.miss++
 forget(o)
 p.orders=p.orders.filter(v=>v!==o)
 record(p,now,'cancel',{id:o.id,why,left:o.left,ahead:o.ahead,placed:o.placed,target:o.due,evidence})
 note(a,why)
}
// One matcher for admission and arrival. Do not spend or reserve any depth
// at admission. Only a confirmed execution can debit the account's levels.
function match(p,o,raw,step){
 const invalid=gridReason(o.px,step,raw)
 if(invalid)return {reason:invalid}
 const view=depth(p,o,raw),batch=[]
 let left=o.qty
 for(const [px,n] of view.levels){
  if(left<.000001||(o.sell?px<o.px-eps:px>o.px+eps))break
  const q=Math.floor(Math.min(left,n)*1e6)/1e6
  if(q>0){batch.push([px,q]);left=round(left-q)}
 }
 if(!batch.length||(!o.sell&&sum(batch,r=>r[0]*r[1])<1-eps))return {reason:'thin'}
 return {batch,view}
}
function place(a,id,p,m,v,book,now,record){
 const skip=reason=>reject(id,m,now,reason,{candidate:v,step:m.tickSize})
 const conflict=p.orders.some(o=>bookSide(o)===bookSide(v)
  ? Math.abs(bidPrice(o)-bidPrice(v))<eps:(o.passive||v.passive)&&bidPrice(o)+bidPrice(v)>=1-eps)
 if(conflict)return skip('conflict')
 if(v.qty<m.min||!Number.isFinite(v.qty))return skip('size')
 if(!onGrid(v.px,m.tickSize))return skip('off_tick')
 if(v.deadline<=now+delay)return skip('deadline')
 if(!v.passive){
  const {reason}=match(p,v,levels(book.books[v.side],v.sell),m.tickSize)
  if(reason)return skip(reason)
 }
 const {epoch,seq}=book.cursors[v.side]
 const o={...v,id:a.seq+1,placed:now,due:now+delay,proofBy:now+delay+proofWait,
  live:0,left:v.qty,ahead:0,step:m.tickSize,epoch,seq}
 const cash=risk(a),res=hold(o,m.rate)
 if(v.sell){
  if(v.qty+sum(p.orders,z=>z.sell&&z.side===v.side?z.left:0)>p.qty[v.side]+eps)return skip('quantity')
 }else{
  const side=v.side
  const projected=p.qty[side]-p.qty[1-side]+v.qty+sum(p.orders,z=>bookSide(z)===side?z.left:0)
  const why=projected>specs[id][3]+eps?'skew':
    res+sum(p.orders,z=>hold(z,m.rate))+p.spent>Math.min(cap,specs[id][2])+eps?'window':
    cash.free+eps<res?'cash':cash.debit+cash.waiting+res-a.dayNet>daily+eps&&!(m.start>=effective&&reducing(id,p,o,res))?'daily':''
  if(why){note(a,why);a.blocks++;return skip(why)}
 }
 watch(book,o)
 a.seq++;a.attempts++;p.orders.push(o)
 note(a,'sent');record(p,now,'place',o)
 return true
}
function fill(a,id,p,o,now,price,qty,record,detail){
 const q=round(qty),i=o.side,base=round(q*price)
 if(q<=0||q>o.left+eps||base<=0||!(price>0&&price<1)||(o.sell?price<o.px-eps:price>o.px+eps))throw Error('invalid execution')
 const equiv=fee(q,price,p.rate),cost=o.passive?0:equiv
 if(o.left===o.qty){a.filled++;p.executions++;a[o.passive?'maker':'taker']++}
 else a.parts++
 if(o.sell){
  if(q>p.qty[i]+eps)throw Error('short')
  p.net=round(p.net+base-cost);p.exited=true;a.exit++
  p.basis[i]=round(p.basis[i]*(1-q/p.qty[i]))
  p.qty[i]=round(p.qty[i]-q)
 }else{
  p.net=round(p.net-base-cost);p.spent=round(p.spent+base+cost)
  p.qty[i]=round(p.qty[i]+q);p.basis[i]=round(p.basis[i]+base+cost)
 }
 p.fees=round(p.fees+cost);a.fees=round(a.fees+cost);a.volume=round(a.volume+base)
 if(o.passive)a.equivalent=round(a.equivalent+equiv)
 o.left=round(o.left-q);p.matched++
 record(p,now,'fill',{id:o.id,side:i,sell:o.sell,maker:o.passive,price,q,cost,equivalent:o.passive?equiv:0,...detail})
 note(a,'fill')
 if(mergeModels.has(id)&&Math.min(...p.qty)>0){
  const n=Math.min(...p.qty)
  for(const j of [0,1]){
   p.basis[j]=round(p.basis[j]*(1-n/p.qty[j]))
   p.qty[j]=round(p.qty[j]-n)
  }
  p.paired=round(p.paired+n);p.net=round(p.net+n);a.merged=round(a.merged+n)
  record(p,now,'merge',{q:n})
 }
}
// Called once per accepted boundary, before the next packet (even in a batch).
// The periodic evaluation also checks timeouts when the market goes silent.
export function activate(a,id,p,m,book,now,record){
 let dirty=false
 for(const o of p.orders.slice()){
  const drop=(why,evidence)=>{confirmed(a,p,o,why,now,record,evidence);dirty=true}
  const unknown=(why,detail)=>{dirty=interrupt(p,why,now,record,v=>v===o,detail)||dirty}
  if(!continuity(o,book)){unknown('queue_gap');continue}
  if(o.step!==m.tickSize||!onGrid(o.px,m.tickSize)){unknown('off_tick');continue}
  // A local cancellation is not a rejection. Only a genuine guard request
  // with the configured delay can take precedence, never a tie with arrival.
  if(o.cancelAt!=null&&(!o.passive||!guarded.has(id)||!['adverse','spot_gap'].includes(o.cancelReason)||
     !Number.isSafeInteger(o.cancelRequested)||o.cancelRequested<o.placed||o.cancelRequested>now||
     o.cancelRequested+cancelLatency!==o.cancelAt||o.cancelAt===o.due)){
   unknown('unverified_cancel');continue
  }
  if(o.live){
   const guard=o.cancelAt!=null&&o.cancelAt<o.deadline
   const cutoff=guard?o.cancelAt:o.deadline
   if(now<cutoff+printLag)continue
   // The existing print horizon also covers prints received just after TTL.
   // Require the live queue proof and a continuous pair past the cutoff.
   const seen=proof(o,book)
   if(!o.passive||!seen||seen.reason||seen.observed!==o.observed||o.live!==o.due||
      !book.synced(Math.max(...book.books.map(b=>b?.rx)))||book.books.some(b=>b.t<=cutoff||b.rx<b.t||b.rx>now)){
    unknown('unverified_cancel');continue
   }
   drop(guard?o.cancelReason:'expired',{cutoff,observed:o.observed,through:book.books.map(b=>b.t)})
   continue
  }
  if(o.deadline<=now){unknown('watermark_timeout');continue}
  if(now<o.due)continue
  const result=proof(o,book)
  if(!result){
   if(now>o.proofBy)unknown('watermark_timeout')
   continue
  }
  const {raw,reason,...detail}=result
  if(recordingEnabled)trace('pulse-traders','proof',{model:id,slug:m.slug,id:o.id,...detail,reason},now)
  if(reason){unknown(reason,detail);continue}
  if(o.passive){
   if(o.cancelAt!=null&&o.cancelAt<o.due){drop(o.cancelReason,{...detail,cutoff:o.cancelAt});continue}
   if(o.sell?o.px<=detail.bid:o.px>=detail.ask){drop('post_cross',detail);continue}
   o.live=o.due
   o.ahead=detail.ahead
   o.seq=detail.seq
   o.observed=detail.observed
   record(p,now,'rest',{id:o.id,at:o.live,...detail})
   dirty=true
  }else{
   const {reason,batch,view}=match(p,o,raw,detail.step)
   if(reason==='thin'){drop('thin',detail);continue}
   if(reason){unknown(reason,detail);continue}
   ;(p.consumed??={})[bookSide(o)]=view.use(sum(batch,v=>v[1]))
   for(const [px,q] of batch)fill(a,id,p,o,now,px,q,record,{executionVersion,...detail})
   if(o.left>eps)drop('unfilled',detail)
   else{forget(o);p.orders=p.orders.filter(v=>v!==o)}
   dirty=true
  }
 }
 return dirty
}
// A taker BUY on the opposite token is the same economic direction as a SELL here.
// Mirror IDs share one volume budget. No queue credit for cancellations or quotes.
export function trade(m,x,now){
 const side=m.tokens.indexOf(x.asset_id),ms=Number(x.timestamp),q=Number(x.size),px=Number(x.price)
 if(x.market!==m.condition||x.event_type!=='last_trade_price'||side<0||!['BUY','SELL'].includes(x.side)||
   !(q>0&&q<1e10)||!onGrid(px,m.tickSize)||!Number.isSafeInteger(ms)||ms>now||ms<now-printLag)return null
 const i=x.side==='SELL'?side:1-side,price=x.side==='SELL'?px:round(1-px)
 return {i,price,q,ms,uid:printId(m,x,i,price)}
}
export function printFill(a,id,m,e,now,record,book){
 const p=a.markets[m.slug]
 if(!p?.orders.length)return false
 if(!onGrid(e.price,m.tickSize)||!Number.isSafeInteger(e.ms)||e.ms>now||now-e.ms>printLag||
    !Number.isFinite(e.q)||e.q<=0)return reject(id,m,now,'invalid_print')
 let left=e.q,dirty=interrupt(p,'queue_gap',now,record,o=>o.passive&&(!continuity(o,book)||
  o.step!==m.tickSize||!onGrid(o.px,m.tickSize)||o.live&&!(Number.isFinite(o.ahead)&&o.ahead>=0)))
 // A potentially matching print arrived before the target queue was proved.
 // Never rebuild a maker's position from a later snapshot.
 dirty=interrupt(p,'unverified_queue',now,record,o=>o.passive&&!o.live&&e.ms>o.due&&e.ms<o.deadline&&
  bookSide(o)===e.i&&bidPrice(o)+eps>=e.price)||dirty
 // Do not add a new fill after the original receipt deadline. Such a print
 // also prevents the TTL from certifying that no fill could have occurred.
 dirty=interrupt(p,'late_print',now,record,o=>o.live&&o.passive&&now>=o.deadline&&
  e.ms>o.live&&e.ms<o.deadline&&(!o.cancelAt||e.ms<o.cancelAt)&&
  bookSide(o)===e.i&&bidPrice(o)+eps>=e.price)||dirty
 const sorted=p.orders.filter(o=>o.live&&o.passive&&e.ms>o.live&&e.ms<o.deadline&&now<o.deadline&&
  (!o.cancelAt||e.ms<o.cancelAt)&&
  bookSide(o)===e.i&&bidPrice(o)+eps>=e.price).sort((a,b)=>bidPrice(b)-bidPrice(a)||a.id-b.id)
 for(const o of sorted){
  if(left<=eps)break
  // A later trade through our limit cannot grant priority on an older print.
  if(e.ms<o.lastPrintMs){reject(id,m,now,'older_print',{id:o.id,print:e.uid});continue}
  o.lastPrintMs=e.ms
  const before=o.ahead
  // At a worse price the trade has already swept our price level.
  if(e.price+eps<bidPrice(o))o.ahead=0
  const consume=Math.min(left,o.ahead)
  o.ahead=round(o.ahead-consume);left=round(left-consume)
  if(recordingEnabled)trace('pulse-traders','queue',{model:id,slug:m.slug,id:o.id,price:e.price,
    print:e.uid,ms:e.ms,prior:before,ahead:o.ahead,left},now)
  dirty=true
  const q=round(Math.min(o.left,left))
  if(q>0&&round(q*o.px)>0){
   fill(a,id,p,o,now,o.px,q,record,{print:e.uid,ms:e.ms,prior:before,step:o.step,epoch:o.epoch,seq:o.seq,
    placed:o.placed,target:o.due,observed:o.observed,confirmationLag:o.observed-o.due})
   left=round(left-q);dirty=true
   if(o.left===0){forget(o);p.orders=p.orders.filter(v=>v!==o)}
   else if(o.left<.01)interrupt(p,'dust_remainder',now,record,v=>v===o)
  }
 }
 if(!sorted.length)reject(id,m,now,'no_matching_order',{print:e.uid})
 return dirty
}
// This branch produces diagnostics only, never orders or performance data.
function observeClose(a,m,frame,book,now,record){
 const {started,received}=frame.proof??{}
 if(!Number.isSafeInteger(started)||!Number.isSafeInteger(received)||started<=m.end*1000||
    received<started||received>now||now-received>2500||frame.accepting!==true)
  return reject('shark',m,now,'close_acceptance',{started,received})
 const p=a.markets[m.slug]??marketState(m)
 const last=a.closeObservation?.slug===m.slug?a.closeObservation.at:0
 if(p.unknownOrders?.length||p.orders.length||p.condition!==m.condition)return reject('shark',m,now,'close_open_order')
 if(now-Math.max(p.last,last)<specs.shark[4]*1000)return reject('shark',m,now,'close_cooldown')
 let filtered
 const signals=propose('shark',m,frame,quotes(p,book.books),p,now,reason=>{filtered=reason}).filter(o=>o.why==='close_twap')
 if(!signals.length)return reject('shark',m,now,filtered||'no_close_signal')
 a.closeObservation={slug:m.slug,at:now}
 for(const o of signals)record(p,now,'shadow_signal',{...o,proof:{started,received}})
 return true
}
export function tick(a,id,m,frame,book,now,record,version){
 if(!frame)return reject(id,m,now,'no_frame')
 if(id==='shark'&&m.period===300&&(now>=m.end*1000||frame.sec>=300))return observeClose(a,m,frame,book,now,record)
 let dirty=roll(a,now)
 const skip=reason=>{reject(id,m,now,reason);return dirty}
 let p=a.markets[m.slug]
 if(p?.unknownOrders?.length)return skip('unknown_order')
 const spec=specs[id]
 if(!spec[1].includes(m.period))return skip('period')
 if(!p){
  p=a.markets[m.slug]={...marketState(m),rate:m.rate}
  a.windows++;dirty=true
 }
 if(p.condition!==m.condition||p.rate!==m.rate){reject(id,m,now,'market_change');throw Error('changed market')}
 if(activate(a,id,p,m,book,now,record))dirty=true
 if(p.unknownOrders?.length)return skip('unknown_order')
 const why=decisionBook(book,now)
 if(why)return skip(why)
 if(!gridOK(book.books,m.tickSize))return skip('off_tick_book')
 const available=quotes(p,book.books)
 if(available!==book.books&&!gridOK(available,m.tickSize))return skip('off_tick_book')
 const urgent=id==='wex'&&p.qty.some((q,i)=>q>=m.min&&available[i].bid<=.15)
 if(urgent&&p.orders.some(o=>!o.sell))return interrupt(p,'stop',now,record,o=>!o.sell)||dirty
 if(p.orders.length)return skip('open_order')
 if(now-p.last<(urgent?1500:spec[4]*1000))return skip('cooldown')
 if(guarded.has(id)&&!(Number.isFinite(frame.refSpot)&&frame.refSpot>0))return skip('spot_gap')
 let filtered
 const candidates=propose(id,m,frame,available,p,now,reason=>{filtered=reason})
 const choices=exposurePlan(id,m,p,candidates)
 if(recordingEnabled&&candidates.length)trace('pulse-traders','signal',{model:id,slug:m.slug,start:m.start,
  condition:m.condition,frame,version,candidates,choices,step:m.tickSize,rate:m.rate,min:m.min,delay,
  cursors:book.cursors,books:available.map(b=>({bid:b.bid,ask:b.ask,bookTime:b.t,received:b.rx}))},now)
 if(candidates.length&&!choices.length){
  p.last=now;note(a,'cycle_limit');reject(id,m,now,'cycle_limit');return true
 }
 if(!choices.length)return skip(filtered||'no_signal')
 p.last=now
 for(const o of choices){
  if(o.passive&&guarded.has(id))o.refSpot=frame.refSpot
  place(a,id,p,m,o,book,now,record)
 }
 return true
}
export function resolve(a,slug,winner,now,record){
 const p=a.markets[slug]
 if(!p||p.orders.length||p.unknownOrders?.length||now<p.end*1000||![0,1].includes(winner))throw Error('invalid resolution')
 roll(a,now)
 const net=round(p.net+p.qty[winner])
 a.total=round(a.total+net);a.dayNet=round(a.dayNet+net)
 record(p,now,'resolve',{winner,net})
 delete a.markets[slug]
 return [p.end,net,p.executions]
}
