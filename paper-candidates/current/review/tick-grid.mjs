import assert from 'node:assert/strict'
import {applyTick} from '../opt/zerbit-competition/tick-rules.mjs'
import {Stream,ready} from '../opt/pulse-nex-watch/depth.mjs'
import {Lab} from '../opt/pulse-nex-watch/lab.mjs'
const t=1797929000000
const fresh=()=>({slug:'btc-updown-5m-1797928800',asset:'btc',period:300,start:1797928800,end:1797929100,condition:'x',tokens:['a','b'],tickSize:.01,min:5,rate:.05})
const change=(v,ts=t)=>({market:'x',event_type:'tick_size_change',asset_id:'a',new_tick_size:String(v),timestamp:ts})
const snapshot=(i,seq,ts=t,step=.001)=>({event_type:'book',market:'x',asset_id:'ab'[i],timestamp:ts,epoch:'same',seq,tick_size:step,
  bids:Array.from({length:5},(_,k)=>({price:((i?85:912)-k)/1000,size:100})),
  asks:Array.from({length:5},(_,k)=>({price:((i?88:915)+k)/1000,size:100}))})
const m=fresh(),lab=new Lab()
lab.push({...m,type:'meta',rx:t-1000,partial:false})
const stream=new Stream(m,v=>lab.push(v))
for(const i of [0,1])stream.feed(snapshot(i,7),t+100)
assert.equal(stream.last.tickSize,.001)
assert(ready(stream.last,t+100))
assert.equal(lab.summary().feed.invalid,0)
assert.equal(lab.summary().feed.books,1)
stream.feed(snapshot(0,6,t+1,.01),t+120)
assert.equal(m.tickSize,.001)
assert.equal(stream.last.up.seq,7)
stream.feed(change(.01,t-20),t+130)
assert.equal(m.tickSize,.001)
stream.feed(change(.01,t+1),t+130)
assert.equal(m.tickSize,.01)
assert.equal(stream.last,null)
assert.equal(stream.history.length,0)
for(const mod of ['zerbit-competition/market-gate','pulse-traders/market-gate','pulse-ab/base/gate','pulse-five/base/market-gate']){
 const {MarketGate}=await import('../opt/'+mod+'.mjs')
 const meta=fresh(),q=[],gate=new MarketGate(()=>t+200,()=>new Promise(r=>q.push(r)))
 const res=(mts,rate=.05,age=0)=>({ok:true,status:200,headers:{get:()=>age},json:async()=>({c:'x',t:[{t:'a',o:'Up'},{t:'b',o:'Down'}],fd:{r:rate,e:1,to:true},mos:5,mts})})
 let refinements=0
 gate.onRefine=()=>refinements++
 gate.open(meta)
 const first=gate.verify(meta),second=gate.verify(meta)
 q[1](res(.001));await second
 assert.equal(meta.tickSize,.001)
 assert.equal(refinements,1)
 q[0](res(.01));await first
 assert.equal(gate.audit.tickSize,.001)
 assert.equal(gate.blocked(t+1),null)
 const delayed=gate.verify(meta)
 assert(applyTick(meta,change(.01),t,gate))
 q[2](res(.001));await delayed
 assert.equal(gate.nextAudit,0)
 assert.equal(meta.tickSize,.01)
 const same=gate.verify(meta)
 assert(!applyTick(meta,snapshot(1,8,t+1,.01),t+2,gate))
 q[3](res(.01));await same
 assert.equal(gate.audit.tickSize,.01)
 const wrongFee=gate.verify(meta)
 q[4](res(.001,.01));await wrongFee
 assert.equal(meta.tickSize,.01)
 assert.equal(gate.blocked(t+100),'market_rules_mismatch')
 const stale=gate.verify(meta)
 q[5](res(.001,.05,12));await stale
 assert.equal(meta.tickSize,.01)
 assert.equal(gate.blocked(t+100),'market_rules_mismatch')
 for(const e of [{...change(.001),asset_id:'c'},{...change(.001),market:'y'},change(.001,t+999),change(.001,t-50)])assert(!applyTick(meta,e,t+50,gate))
 assert.equal(meta.tickSize,.01)
 assert(applyTick(meta,change(.001,t+40),t+50,gate))
 assert(!applyTick(meta,snapshot(0,9,t+40,.01),t+50,gate))
 assert.equal(meta.tickSize,.001)
 const coarse=gate.verify(meta)
 q[6](res(.01));await coarse
 assert.equal(gate.blocked(t+100),'market_rules_mismatch')
 const correct=gate.verify(meta)
 q[7](res(.001));await correct
 assert.equal(gate.blocked(t+100),null)
 assert.equal(gate.blocked(t+40000),'status_stale')
 // A newer WS snapshot invalidates grid metadata, never an independent fee/size veto.
 const concurrent=gate.verify(meta)
 assert(!applyTick(meta,snapshot(0,10,t+50,.001),t+55,gate))
 q[8](res(.01,.09));await concurrent
 assert.equal(meta.tickSize,.001)
 assert.equal(gate.blocked(t+100),'market_rules_mismatch')
 const cleared=gate.verify(meta)
 q[9](res(.001));await cleared
 assert.equal(gate.blocked(t+100),null)
 const wrongSize=gate.verify(meta)
 assert(applyTick(meta,change(.01,t+65),t+70,gate))
 const sizeResponse=res(.001)
 const originalBody=await sizeResponse.json()
 sizeResponse.json=async()=>({...originalBody,mos:10})
 q[10](sizeResponse);await wrongSize
 assert.equal(meta.tickSize,.01)
 assert.equal(gate.blocked(t+100),'market_rules_mismatch')
}
console.log('OK: tick snapshots, timestamp, wrong asset, old seq, stale REST, four audit gates and lab')
