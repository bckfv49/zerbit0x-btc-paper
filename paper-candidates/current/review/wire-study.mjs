import {deliver} from '../opt/zerbit-competition/delivery.mjs'
import {wireInfo} from '../opt/zerbit-competition/wire.mjs'
// Public, isolated BTC 5m transport A/B. No wallet access or orders.
// One timestamp per pair. Periodic probes are NOT user trades.
import {MarketFeeds} from '../opt/zerbit-competition/market-feeds.mjs'
import {BookRotation} from '../opt/zerbit-competition/book-rotation.mjs'
import {TradeWindow} from '../opt/zerbit-competition/trade-window.mjs'
import {select,possiblePrice,canPlan,plan} from '../opt/zerbit-competition/shadow-rules.mjs'
import {candidate,allowed} from '../opt/zerbit-competition/replica-rules.mjs'
import {newTradeReader} from '../opt/pulse-book/engine.mjs'
import {monitorEventLoopDelay} from 'node:perf_hooks'
const loop=monitorEventLoopDelay({resolution:10})
loop.enable()
const now=Date.now, base=now(), windowAt=t=>Math.floor(t/300000)*300
const noop=()=>{}, out=x=>console.log(JSON.stringify(x))
async function market(start){
 const slug='btc-updown-5m-'+start
 const res=await fetch('https://gamma-api.polymarket.com/events/slug/'+slug,{signal:AbortSignal.timeout(4500)})
 if(!res.ok)throw Error('http')
 const m=(await res.json()).markets.find(x=>x.slug===slug)
 const tokens=m.positionIds??JSON.parse(m.clobTokenIds)
 if(!m.acceptingOrders||m.closed||tokens.length!==2||!/^0x[0-9a-f]{64}$/i.test(m.conditionId))throw Error('metadata')
 return {start,tokens,condition:m.conditionId,rate:m.feeSchedule.rate,min:+m.orderMinSize}
}
const clients=process.argv.slice(2).map(mode=>{
 const fault=r=>out({at:now(),mode,fault:r})
 const opt={limit:500,dual:true,fault,relay:null,onPrint:noop,onClose:noop,printsOnly:true,transport:mode==='js'?'js':'rust',third:mode==='rust3',standby:mode==='rust3'}
 return {mode,feeds:new MarketFeeds(opt),rotation:new BookRotation(opt,market)}
})
let meta,busy=false,retry=0
async function activate(start){
 busy=true;retry=now()+3000
 try{
  const fresh=await market(start),t=now()
  if(start!==windowAt(t))return
  for(const c of clients)c.feeds=c.rotation.activate(c.feeds,fresh,t)
  meta=fresh
 }catch{out({at:now(),fault:'metadata'})}
 finally{busy=false}
}
function check(c,at,type,side=0){
 const {mode,feeds}=c,p=feeds.select(at)
 const b=feeds.lanes.map(l=>l.book)
 const item={at,mode,type,lane:p?.lane??-1,age:b.map(j=>j?.age(at)??null),ready:b.map(j=>!!j?.ready(at)),usable:!!p?.ready(at)}
 const ready=p&&item.usable
 if(!ready){out(item);return}
 function finish(r,source){
  item.main={why:r.reason??'ok',lag:r.observedAt-at-175,age:feeds.live(p)?p.age(r.observedAt):null,
   silence:feeds.live(p)?r.observedAt-p.last:null,seq:r.seq,level:r.levels?.[0]?.[0],from:source?.lane,backup:r.backup||false,confirmed:r.confirmedAt}
  out(item)
 }
 if(type!=='grid'&&mode==='rust3')feeds.arm(at)
 if(c.mode==='js')feeds.release(p).add(p,side,at,175,false,finish)
 else deliver(feeds,p,side,at,175,false,finish,undefined,type!=='grid')

}
let tickCount=0,ws,rx=0,backoff=0,history=new Map()
function tick(){
 const t=now(),start=windowAt(t)
 if(meta&&meta.start!==start){
  for(const c of clients)c.feeds.close()
  meta=null;retry=0;history.clear()
 }
 if(!meta&&!busy&&t>=retry)void activate(start)
 for(const c of clients){
  c.feeds.tick(meta,t);c.rotation.tick(meta,t)
  if(t>base+4000)check(c,t,'grid')
 }
 if(!ws&&t>=backoff)fast()
 if(ws&&t-rx>10000){const o=ws;ws=null;o.close()}
 if(++tickCount%40===0){
   out({at:t,wire:wireInfo(),stats:clients.map(c=>[c.mode,c.feeds.describe(t)]),loop99:loop.percentile(99)/1e6,max:loop.max/1e6})
   loop.reset()
 }
}
function fast(){
 const s=ws=new WebSocket('wss://stream.binance.com:443/ws/btcusdt@trade')
 const parse=newTradeReader(TradeWindow,true)
 rx=now()
 s.onmessage=e=>{
  if(ws!==s)return
  const at=rx=now()
  let x
  try{x=parse(e.data,at)}catch{return s.close()}
  if(!meta||!x?.closes?.[0]||at<x.t||at-x.t>500||meta.start!==windowAt(at)||meta.start!==windowAt(x.t))return
  const prices=x.closes,sec=x.t/1000-meta.start
  const delta=1e4*(prices[6].c/prices[3].c-1)
  const leg=select(sec,delta)
  const big=candidate('big',sec,prices),small=candidate('small',sec,prices)
  if(!leg&&!big&&!small)return
  for(const c of clients){
   const b=c.feeds.select(at)
   if(!b?.ready(at))continue
   for(const kind of [leg,big?'big':null,small?'small':null]){
    if(!kind)continue
    const key=c.mode+kind,prior=history.get(key)??[]
    const a=kind==='big'?big:kind==='small'?small:null,side=a?a.side:delta>0?0:1
    if(a?!allowed(kind,sec,prior)||b.books[side].ask>a.cap:
        !canPlan(kind,sec,prior)||!possiblePrice(kind,b.books[side].ask)||
        !plan(kind,sec,prior,b.levels(side,at),meta.rate,meta.min).order)continue
    history.set(key,[...prior,sec])
    check(c,at,kind,side)
   }
  }
 }
 s.onclose=s.onerror=()=>{if(s===ws){ws=null;backoff=now()+1800}}
}
tick()
setInterval(tick,250)
