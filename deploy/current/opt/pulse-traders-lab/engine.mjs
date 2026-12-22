// An isolated simulation. Prices are per share, cash and shares rounded to 1e-6.
// Only a print from the public market feed can advance a passive order.
import {budget,executionVersion} from '../zerbit-competition/depth.mjs'
import {printId} from '../zerbit-competition/prints.mjs'
import {exposurePlan,reducing,effective} from '../pulse-traders/entry-budget.mjs'
import {delay,deposit,cap,daily,round,specs,mergeModels,propose} from './rules.mjs'
const eps=1e-7
export const day=t=>Math.floor((t+10800000)/86400000)
export const sum=(xs,f)=>xs.reduce((s,x)=>s+f(x),0)
const fee=(q,p,rate)=>Math.round(q*p*(1-p)*rate*1e5)/1e5
export const initial=()=>({total:0,day:-1,dayNet:0,markets:{},attempts:0,filled:0,parts:0,miss:0,maker:0,taker:0,
 fees:0,equivalent:0,merged:0,blocks:0,windows:0,seq:0,volume:0,exit:0,reason:'waiting',counts:{}})
const marketState=m=>({slug:m.slug,condition:m.condition,start:m.start,end:m.end,period:m.period,qty:[0,0],basis:[0,0],spent:0,
 net:0,matched:0,orders:[],last:0,exited:false,executions:0,fees:0,paired:0})
const bookSide=o=>o.sell?1-o.side:o.side
const bidPrice=o=>o.sell?round(1-o.px):o.px
function hold(o,rate){return o.sell?0:o.left*o.px+(o.passive?0:o.left*rate*o.px*(1-o.px)+.0001)}
function roll(a,t){if(day(t)>a.day){a.day=day(t);a.dayNet=0;return true}return false}
export function risk(a){
 const all=Object.values(a.markets)
 const waiting=sum(all,p=>sum(p.orders,o=>hold(o,p.rate)))
 // Lock merged proceeds until settlement. Do not spend a hypothetical on-chain refund.
 const debit=sum(all,p=>p.split||Math.max(0,p.paired-p.net))
 return {waiting,debit,free:deposit+a.total-waiting-debit}
}
export function check(a,id){
 if(!Number.isFinite(a.total)||risk(a).free<-.00001)throw Error('cash')
 for(const p of Object.values(a.markets)){
  const open=sum(p.orders,o=>hold(o,p.rate))
  if(p.spent+open>Math.min(specs[id][2],cap)+.00001||!Number.isFinite(p.net)||p.spent<0||p.spent+p.net<-.00001)throw Error('window')
  for(const i of [0,1]){
   const mine=p.orders.filter(o=>o.side===i)
   if(!Number.isFinite(p.qty[i])||p.qty[i]<-eps||p.basis[i]<-eps||
      sum(mine,o=>o.sell?o.left:0)>p.qty[i]+eps)throw Error('quantity')
  }
 }
}
function note(a,reason){a.reason=reason;a.counts[reason]=(a.counts[reason]||0)+1}
export function cancel(a,p,why,now,record,filter=()=>true){
 if(!p?.orders.length)return false
 let dirty=false
 p.orders=p.orders.filter(o=>{
  if(!filter(o))return true
  if(o.left===o.qty)a.miss++
  record(p,now,'cancel',{id:o.id,why,left:o.left,ahead:o.ahead})
  note(a,why);dirty=true;return false
 })
 return dirty
}
function place(a,id,p,m,v,now,record){
 const conflict=p.orders.some(o=>bookSide(o)===bookSide(v)
  ? Math.abs(bidPrice(o)-bidPrice(v))<eps:(o.passive||v.passive)&&bidPrice(o)+bidPrice(v)>=1-eps)
 if(conflict)return false
 if(v.qty<m.min||!Number.isFinite(v.qty)||!(v.px>0&&v.px<1)||Math.abs(v.px/m.tickSize-Math.round(v.px/m.tickSize))>1e-6||v.deadline<=now+delay)return false
 const o={...v,id:a.seq+1,placed:now,due:now+delay,live:0,left:v.qty,ahead:0}
 const cash=risk(a),res=hold(o,m.rate)
 if(v.sell){
  if(v.qty+sum(p.orders,z=>z.sell&&z.side===v.side?z.left:0)>p.qty[v.side]+eps)return false
 }else{
  const side=v.side
  const projected=p.qty[side]-p.qty[1-side]+v.qty+sum(p.orders,z=>bookSide(z)===side?z.left:0)
  const why=projected>specs[id][3]+eps?'skew':
    res+sum(p.orders,z=>hold(z,m.rate))+p.spent>Math.min(cap,specs[id][2])+eps?'window':
    cash.free+eps<res?'cash':cash.debit+cash.waiting+res-a.dayNet>daily+eps&&!(m.start>=effective&&reducing(id,p,o,res))?'daily':''
  if(why){note(a,why);a.blocks++;return false}
 }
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
  if(p.split)p.sale[i]=round(p.sale[i]+base)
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
function activate(a,id,p,m,book,now,record){
 let dirty=false
 for(const o of p.orders.slice()){
  const drop=why=>{dirty=cancel(a,p,why,now,record,v=>v===o)||dirty}
  if(o.deadline<=now){drop('expired');continue}
  if(Math.abs(o.px/m.tickSize-Math.round(o.px/m.tickSize))>1e-6){drop('tick');continue}
  if(o.live||now<o.due)continue
  if(now-o.due>180){drop('late');continue}
  const b=book.books[o.side]
  if(o.passive){
   if(o.sell?o.px<=b.bid:o.px>=b.ask){drop('post_cross');continue}
   o.live=now
   o.ahead=(o.sell?b.SELL:b.BUY).get(o.px)||0
   record(p,now,'rest',{id:o.id,ahead:o.ahead,at:now,seq:book.cursors[o.side].seq})
   dirty=true
  }else{
   // The signal itself is not evidence that liquidity survived the delay.
   // In particular a closing TWAP must never buy from the pre-close book.
   if(!(b.t>o.placed&&b.rx>o.placed&&b.t<=now&&b.rx<=now)){drop('pre_signal_book');continue}
   const depth=[...(o.sell?b.BUY:b.SELL)].sort((u,v)=>o.sell?v[0]-u[0]:u[0]-v[0])
   // Selling one outcome and buying its complement share a volume budget.
   const side=bookSide(o)
   const view=budget(depth,p.consumed?.[side],o.sell)
   const batch=[];let left=o.qty
   for(const [px,n] of view.levels){
    if(left<.000001||(o.sell?px<o.px-eps:px>o.px+eps))break
    // Competing takers may take half of the visible level before us.
    const q=Math.floor(Math.min(left,n)*1e6)/1e6
    if(q>0){batch.push([px,q]);left=round(left-q)}
   }
   if(!batch.length||(!o.sell&&sum(batch,r=>r[0]*r[1])<1-eps)){drop('thin');continue}
   ;(p.consumed??={})[side]=view.use(sum(batch,v=>v[1]))
   for(const [px,q] of batch)fill(a,id,p,o,now,px,q,record,{executionVersion,seq:book.cursors[o.side].seq,bookTime:b.t,received:b.rx})
   if(o.left>eps)drop('unfilled')
   else p.orders=p.orders.filter(v=>v!==o)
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
   !(q>0&&q<1e10&&px>0&&px<1)||!Number.isSafeInteger(ms)||ms>now+50||ms<now-1500)return null
 const i=x.side==='SELL'?side:1-side,price=x.side==='SELL'?px:round(1-px)
 return {i,price,q,ms,uid:printId(m,x,i,price)}
}
export function printFill(a,id,m,e,now,record){
 const p=a.markets[m.slug]
 if(!p?.orders.length)return false
 let left=e.q,dirty=false
 const sorted=p.orders.filter(o=>o.live&&o.passive&&e.ms>o.live&&e.ms<o.deadline&&now<o.deadline&&
  bookSide(o)===e.i&&bidPrice(o)+eps>=e.price).sort((a,b)=>bidPrice(b)-bidPrice(a)||a.id-b.id)
 for(const o of sorted){
  if(left<=eps)break
  // A later trade through our limit cannot grant priority on an older print.
  if(e.ms<o.lastPrintMs)continue
  o.lastPrintMs=e.ms
  // At a worse price the trade has already swept our price level.
  if(e.price+eps<bidPrice(o))o.ahead=0
  const before=o.ahead,consume=Math.min(left,o.ahead)
  o.ahead=round(o.ahead-consume);left=round(left-consume)
  const q=round(Math.min(o.left,left))
  if(q>0&&round(q*o.px)>0){
   fill(a,id,p,o,now,o.px,q,record,{print:e.uid,ms:e.ms,prior:before})
   left=round(left-q);dirty=true
   if(o.left<.01)p.orders=p.orders.filter(v=>v!==o)
  }
 }
 return dirty
}

// The collateral remains locked until the official payout, including windows with no sales.
// No blockchain requests. The five-second confirmation buffer is a simulation assumption.
export function issue(a,m,now,record){
 const sec=now/1000-m.start
 if(!specs.split[1].includes(m.period)||sec< -420||sec> -300||a.markets[m.slug])return false
 roll(a,now)
 const r=risk(a),q=specs.split[2]
 if(r.free<q||r.waiting+r.debit+q-a.dayNet>daily+eps)return false
 const p=a.markets[m.slug]={...marketState(m),rate:m.rate,split:q,qty:[q,q],
   net:-q,spent:q,sale:[0,0],basis:[q/2,q/2],usable:now+5000}
 a.windows++;a.issued=(a.issued||0)+1
 record(p,now,'split',{q,usable:p.usable});note(a,'split')
 return true
}
export function tick(a,id,m,frame,book,now,record){
 let dirty=roll(a,now)
 let p=a.markets[m.slug]
 const spec=specs[id]
 if(!spec[1].includes(m.period))return false
 if(id==='split'&&!p)return false
 if(!p){
  p=a.markets[m.slug]={...marketState(m),rate:m.rate}
  a.windows++;dirty=true
 }
 if(p.condition!==m.condition||p.rate!==m.rate)throw Error('changed market')
 if(activate(a,id,p,m,book,now,record))dirty=true
 if(p.orders.length||now-p.last<spec[4]*1000)return dirty
 const candidates=propose(id,m,frame,book.books,p,now)
 const choices=exposurePlan(id,m,p,candidates)
 if(candidates.length&&!choices.length){
  p.last=now;note(a,'cycle_limit');return true
 }
 if(!choices.length)return dirty
 p.last=now
 for(const o of choices){
  if(place(a,id,p,m,o,now,record))dirty=true
 }
 return dirty
}
export function resolve(a,slug,winner,now,record){
 const p=a.markets[slug]
 if(!p||now<p.end*1000||![0,1].includes(winner))throw Error('invalid resolution')
 roll(a,now)
 cancel(a,p,'settled',now,record)
 const net=round(p.net+p.qty[winner])
 if(p.split&&(!p.executions&&net!==0||Math.abs(net)>5.00001))throw Error('invalid split net')
 a.total=round(a.total+net);a.dayNet=round(a.dayNet+net)
 record(p,now,'resolve',{winner,net})
 delete a.markets[slug]
 return [p.end,net,p.executions]
}
