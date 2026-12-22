// Synthetic events only. No sockets, clocks, files or live ledgers.
import assert from 'node:assert/strict'
import {asSell,printId,freshPrint,queueOrigin,postQueue,makerPrint} from '../opt/zerbit-competition/prints.mjs'
import {onPrint,cross} from '../opt/zerbit-competition/competition.mjs'
import {sellPrint,mature} from '../opt/pulse-ab/execution.mjs'
import {startPair,applyDepth,canQuote,rawDepth} from '../opt/zerbit-paper-filters/book-pair.mjs'
import {Lab} from '../opt/pulse-nex-watch/lab.mjs'
import {trade as watchTrade} from '../opt/pulse-nex-watch/depth.mjs'
const tokens=['up','down'],market='m',start=1797414900,t=start*1000+10000
const m={tokens,condition:market,start,end:start+300,slug:'btc-updown-5m-'+start,min:5,tickSize:.01,rate:.05}
const print=(more={})=>({market,asset_id:'up',event_type:'last_trade_price',side:'BUY',timestamp:t+100,
 price:'.54',size:'15',transaction_hash:'',...more})
const mirror=(more={})=>print({asset_id:'down',side:'SELL',price:'.46',...more})
const hit=x=>asSell(x,tokens,1)
const first=Object.freeze(print())
assert.equal(hit(first).price,.46)
assert.equal(first.side,'BUY')
assert.equal(asSell(first,tokens,0),null)
assert.equal(hit(print({side:'BAD'})),null)
assert.equal(hit(print({asset_id:'z'})),null)
assert.equal(hit(print({price:'.931'})).price,.069)
const id=(x,lane)=>printId(m,x,1,.46,lane)
assert.equal(id(first,0),id(first,0))
assert.equal(id(first,0),id(mirror(),0))
assert.equal(id(first,0),id(print(),1))
assert.notEqual(id(first,0),id(print(),0))
assert.equal(id(print({transaction_hash:'a'})),id(mirror({transaction_hash:'a'})))
assert.notEqual(id(print({transaction_hash:'a'})),id(mirror({transaction_hash:'b'})))
const row={at:t-175,leg:'big',min:5,order:{shares:50,maxPrice:.46},rate:.05}
for(const key of ['control','queue','half']){
 const tr=cross(row,key,[[.47,50]],20,t),seen=new Set()
 const send=x=>onPrint(key,tr,hit(x),'down',seen)
 assert(!send(print({timestamp:t})))
 assert(!send(print({timestamp:tr.until})))
 assert(!send(print({size:'Infinity'})))
 assert(send(first));assert.equal(tr.ahead,5)
 assert(!send(first));assert(!send(mirror()))
 assert(send(print()));assert.equal(tr.fill.qty,10);assert.equal(tr.ahead,0)
 assert(!send(mirror()))
 assert(!send(print({timestamp:t+99})))
 assert(send(print({size:100,timestamp:t+200})))
 assert.equal(tr.fill.qty,50)
 assert(Math.abs(tr.fill.cost-23)<1e-10)
 const noQueue=cross(row,key,[[.49,10]],null,t)
 assert(!noQueue.resting)
}
const bookOrder=()=>({live:true,condition:market,tokens,side:1,release:t,until:t+3000,
 qty:0,order:row.order,ahead:20})
const l={maker(o,ms,n){o.qty+=n},put(){},end(o,why){o.why=why;o.live=false}}
const open=bookOrder()
sellPrint(l,open,print({size:70}),t+105,.46)
assert.equal(open.qty,50)
const through=bookOrder(),send=x=>sellPrint(l,through,x,t+125,.46)
send(print({price:.55,size:5}))
assert.equal(through.qty,5);assert.equal(through.ahead,0)
send(mirror({timestamp:t+50,size:10}));assert.equal(through.qty,5)
through.cancelAt=t+115
send(print({timestamp:t+115}));send(print({timestamp:t+126}))
assert.equal(through.qty,5)
sellPrint(l,through,print({timestamp:t+110}),t+611,.46)
assert.equal(through.qty,5)
const unknown={...bookOrder(),model:'safe',waiting:true,post:true}
mature(l,unknown,{at:t,levels:[[.51,20]],ahead:null,observedAt:t+1},m)
assert.equal(unknown.why,'unverified_queue')
assert(!unknown.live)

// The legacy maker is pinned to one complete pair through the placement delay.
const snap=(i,seq=5,epoch='a',time=t,qty=20)=>({market,event_type:'book',asset_id:tokens[i],epoch,seq,timestamp:time,
 bids:[{price:i?.46:.52,size:i?qty:25}],asks:[{price:i?.48:.54,size:i?25:qty}]})
const input=(x,rx=t)=>rawDepth(m,JSON.stringify(x),rx)??applyDepth(m,x,rx)
function recover(){
 startPair(m);input(snap(0));assert(!canQuote(m,t))
 input(snap(1));assert(canQuote(m,t))
}
recover()
assert(canQuote(m,t+500));assert(!canQuote(m,t+501));assert(!canQuote(m,t-1))
const plan={side:1,price:.46,remaining:50},origin=queueOrigin(m.depth)
const rest={...plan,...postQueue(origin,m.depth,plan,t),liveAt:t,until:t+3000,cancelAt:t+105,trades:new Set()}
assert.equal(rest.ahead,20)
assert(!makerPrint(rest,m.depth,print({timestamp:t+105}),t+106))
assert(!makerPrint(rest,m.depth,print(),t+601))
assert(!makerPrint(rest,m.depth,print({timestamp:t+101}),t+100))
assert(!freshPrint(m.depth,first,t+100,'other'))
assert.equal(makerPrint(rest,m.depth,first,t+100).n,0)
assert.equal(rest.ahead,5)
assert.equal(makerPrint(rest,m.depth,print(),t+100).n,10)
assert(!makerPrint(rest,m.depth,mirror(),t+100))
m.rest=rest
assert.throws(()=>input(snap(0,8)),/nex_gap/)
assert(!m.rest&&!canQuote(m,t));recover()
assert.equal(postQueue(origin,m.depth,plan,t),null)
assert.throws(()=>input(snap(0,6,'b')),/nex_epoch/);recover()
assert.throws(()=>input(snap(0,6,'a',t-1)),/bad_time/);recover()
assert.throws(()=>input(snap(0,6,'a',t+1)),/bad_time/);recover()
startPair(m);input(snap(0));input(snap(1,5,'a',t,21))
assert.equal(postQueue(queueOrigin(m.depth),m.depth,plan,t),null)
recover()
assert.equal(postQueue(queueOrigin(m.depth),m.depth,plan,t).ahead,20)

// Go through the actual recorder converter before the diagnostic lab.
const lab=new Lab()
assert(lab.push({...m,type:'meta',rx:t}))
const watch=x=>lab.push(watchTrade(x,m,t+101))
assert(watch(print()));assert(watch(print()));assert(!watch(mirror()));assert(!watch(mirror()))
assert(watch(print({transaction_hash:'A'})))
assert(!watch(mirror({transaction_hash:'A'})))
assert.equal(lab.feed.trades,3);assert.equal(lab.feed.duplicateTrades,3)
console.log('OK: mirrored prints, anonymous multiplicity, lane duplicates, FIFO, expiry, cancellation and legacy pair recovery')
