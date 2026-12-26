import assert from 'node:assert/strict'
import {Interval,hostDelta} from '../opt/zerbit-competition/lag-catcher.mjs'
import {MarketFeeds} from '../opt/zerbit-competition/market-feeds.mjs'
import {counters} from '../opt/pulse-book/engine.mjs'
const t=1797931500000
const s=new Interval()
s.frame(undefined,t,t-22)
s.frame(t+1,t,t-22)
assert.deepEqual(s.row(t,10000).slice(1,12),[null,null,0,null,null,null,null,0,10,null,null])
for(let i=1;i<=9;i++)s.frame(t,t+i,t+10)
s.frame(t,t+1009,t-1500)
s.stall=340.1
assert.deepEqual(s.row(t,10000).slice(1,12),[9,-10,340.1,null,null,null,90,10,10,1009,1500])
const a={time:1,ticks:[0,0,0,0,0,0,0,0],uses:new Map([['pulse-five',1000],['pulse-ab',9000000]])}
const b={time:10001,ticks:[400,0,0,590,0,0,0,10],uses:new Map([['pulse-five',5001000],['pulse-ab',1000]]),load:1.75}
assert.deepEqual(hostDelta(a,b),{cpu:50,load:1.75,steal:1,top:[['pulse-five',50]]})
globalThis.WebSocket=class{readyState=1;send(){}close(){}}
const callbacks=[],faults=[]
const noop=()=>{}
const relay={push:noop,reset:noop,lagFrame:(...v)=>callbacks.push(v)}
const meta={start:t/1000,condition:'test',tokens:['u','d'],tickSize:.01}
const f=new MarketFeeds({limit:500,dual:true,printsOnly:true,relay,onPrint:noop,onClose:noop,fault:x=>faults.push(x)})
Date.now=()=>t
f.tick(meta,t)
if(!f.lanes[1].socket)f.connect(f.lanes[1],meta,t)
function send(lane,x){
  f.lanes[lane].socket.onmessage({data:Buffer.from(JSON.stringify(x)),received:t-5})
}
const book=(id,seq,time)=>({event_type:'book',market:'test',asset_id:id,timestamp:String(time),seq,epoch:'e',
  bids:[{price:'0.49',size:'60'}],asks:[{price:'0.51',size:'70'}]})
send(0,[book('u',1,t-1500),book('d',1,t+1)])
send(1,[book('u',1,t-1500),book('d',1,t+1)])
send(0,book('d',2,t-6))
send(0,book('u',2,t+3))
send(0,{event_type:'tick_size_change',market:'test',asset_id:'u',timestamp:String(t),new_tick_size:'.001'})
assert.deepEqual(callbacks,[[t-5,t,t-1500,t+1],[t-5,t,t-6,t-6],[t-5,t,t+3,t+3]])
assert(!f.primary.ready(t))
assert(f.primary.ready(t+3))
relay.lagFrame=()=>{throw Error('diagnostic')}
send(0,book('d',3,t))
assert.deepEqual(faults,['lag_monitor'])
assert.equal(f.primary.cursors[1].seq,3)
if(process.env.PULSE_NATIVE==='required')assert(counters.byteBooks>=3&&counters.demotions===0)
f.close()
console.log('PASS lag clocks, p90, CPU, duplicate lanes, Rust callback and isolation',counters.engine)
