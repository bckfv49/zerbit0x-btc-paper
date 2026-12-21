import assert from 'node:assert/strict'
import {Stream,ready,priorAt,verdict} from './depth.mjs'
import {Spot,Accounts,Test,times} from './direction.mjs'
import {Lab} from './lab.mjs'
const start=1797871500,t=(start+90)*1000,at=t+175
const m={slug:'btc-updown-5m-'+start,start,end:start+300,asset:'btc',period:300,condition:'0x'+'b'.repeat(64),rate:.05,tokens:['1','2'],min:5,tickSize:.01}
const pair=(seq,ts,side,ask=30)=>({market:m.condition,asset_id:m.tokens[side],timestamp:String(ts),epoch:'e',seq,event_type:'book',hash:'',
 bids:Array.from({length:5},(_,i)=>({price:String(((side?100-ask:ask-1)-i)/100),size:'160'})),
 asks:Array.from({length:5},(_,i)=>({price:String(((side?101-ask:ask)+i)/100),size:'160'}))})
const s=new Stream(m,()=>{})
for(const i of [0,1])s.feed(pair(1,t,i),at)
assert(ready(s.last,at));assert.equal(s.last.down.bids.length,5)
assert(!ready(s.last,t+501));assert(!priorAt(s.history,at-1))
assert.throws(()=>s.feed({market:m.condition,timestamp:String(t+1),event_type:'price_change',price_changes:[{asset_id:'1',side:'BUY',size:'25',price:'.29',seq:3,epoch:'e'}]},at+1),/nex_gap/)
assert.equal(s.last,null);assert.equal(s.history.length,0)
const q=new Stream(m,()=>{})
for(const i of [0,1])q.feed(pair(1,t,i),at)
for(let seq=2;seq<802;seq++){
 const p=1+seq*13%28,n=seq%4?seq:0
 const price_changes=[{asset_id:'1',side:'BUY',size:n,price:p/100,seq,epoch:'e'},
 {asset_id:'2',side:'SELL',size:n,price:(100-p)/100,seq,epoch:'e'}]
 q.feed({market:m.condition,timestamp:t+seq,event_type:'price_change',price_changes},at+seq)
 assert.deepEqual(q.last.up.bids,[...q.book.books[0].BUY].sort((a,b)=>b[0]-a[0]).slice(0,5))
 assert.deepEqual(q.last.down.asks,[...q.book.books[1].SELL].sort((a,b)=>a[0]-b[0]).slice(0,5))
}
const winner={slug:m.slug,conditionId:m.condition,endDate:new Date(m.end*1e3).toISOString(),closed:true,umaResolutionStatus:'resolved',outcomes:['Up','Down'],outcomePrices:['1','0']}
assert.equal(verdict(m,{markets:[winner]}),0)
assert.equal(verdict(m,{markets:[{...winner,closed:false}]}),null)
assert.equal(verdict(m,{markets:[{...winner,conditionId:'other'}]}),null)
assert.deepEqual(times(null),{fixed:175})
for(const scenario of ['normal','moved','gap']){
 const ac=new Accounts(),logs=[],sim=new Test(m,ac,x=>logs.push(x)),spot=new Spot()
 for(let n=100;n>=0;n--)spot.candle(t-1000*n,n?50000:50013,t-1000*n+175)
 const lab=new Lab()
 lab.push({...m,type:'meta',rx:t-800})
 const v=new Stream(m,x=>{lab.push(x);sim.onEvent(x)})
 for(const i of [0,1])v.feed(pair(1,at-400,i),at-305)
 const x={...v.last,rx:at,up:{...v.last.up,t:at-25,seq:2},down:{...v.last.down,t:at-25,seq:2}}
 v.last=x;v.history.push(x);sim.onEvent(x)
 sim.decide(t,at,spot,v,20)
 const k='btc/300/v3/control/fixed/1'
 assert(ac.stats[k]?.tries===1)
 assert.equal(logs.find(z=>z.model==='v3').prev.rx,at-305)
 if(scenario==='gap')sim.onEvent({type:'gap',rx:at+10})
 else for(const [seq,dt] of [[3,140],[4,190]])sim.onEvent({...x,rx:at+dt+5,up:{...x.up,seq,t:at+dt,asks:scenario==='moved'?[[.31,160]]:x.up.asks},down:{...x.down,seq,t:at+dt}})
 sim.expire(at+1000)
 const c=new Accounts(ac.state())
 c.settle(m.slug,0,at+300000)
 assert.equal(c.stats[k].fills,scenario==='normal'?1:0)
 assert.equal(c.stats[k+'/other'],undefined)
 if(scenario==='normal'){
  assert.equal(c.stats[k].pnl,34.475)
  assert.equal(c.stats['btc/300/v3/control/fixed/0.1'].fills,0)
 }
 assert.deepEqual(c.settle(m.slug,0,at+300001),{})
}
console.log('OK: cursors, timing, metadata, signal, price cap, depth, gap, restart, settlement')
