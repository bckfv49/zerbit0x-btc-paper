import assert from 'node:assert/strict'
import {student,windowPrice,frame,score,imbalance} from './signals.mjs'
import {decision,Paper,replay} from './replay.mjs'
const close=(a,b,tol=1e-8)=>assert(Math.abs(a-b)<tol,[a,b])
close(student(0),.5)
close(student(2.570581835636305,false),.975)
close(student(Math.sqrt(3/5)*2.570581835636305),.975)
for(const v of [.05,1,5,9])close(student(-v)+student(v),1)
const avg=(end,n)=>end-(n-1)/2
close(windowPrice(298,300,3,avg,298,0,1,0).expected,267.5)
close(windowPrice(296,300,3,avg,296,0,6,0).sd,.1)
close(windowPrice(296,300,3,avg,296,0,6,0).expected,267.5-1/60)
close(windowPrice(237,300,3,avg,237,0,1,0).sd**2,60*61*121/21600)
const start=5000,t=start+120,at=1000*t+175
let now=t
const feed={
 spot:s=>{assert(s<=now);return 44100+(s-start)*.01},
 flow:s=>{assert(s<=now-1);return 3},
 report:s=>{assert(s<=now);return {p:44060+(s-32.5-start)*.01,rx:s*1000+1200}}
}
const input={start,t,at,...feed},f=frame(input)
assert(f&&f.cash===90&&f.normal>.5)
close(f.basis,-40)
assert.equal(frame({...input,t:t+1}),null)
assert.equal(frame({...input,at:at+2100}),null)
assert.equal(frame({...input,report:s=>s===start?{p:5,rx:at+1}:feed.report(s)}),null)
const later=frame({...input,report:s=>s>=t-1?{p:1e6,rx:at+5}:feed.report(s)})
assert.deepEqual(f,later)
assert.equal(imbalance([[.3,1]],[[.2,1]]),null)
const book=[[.31,80],[.32,100],[.33,10]],bid=[[.30,500],[.29,50],[.28,30]]
const r={start,at,model:'v3',leg:'early',sec:120,side:0,initial:book,bid,
 refGap:-20,rate:.05,min:5,reserve:24.1501,order:{shares:50,maxPrice:.46}}
assert(!score({...r,refGap:null},f).near)
assert(!score(r,f).flip&&score(r,f).flipAvailable)
const bad={...r,initial:[[.31,900],[.32,900],[.33,300]],prev:{a:book,b:bid}}
assert(!score(bad,f).flipAvailable&&!score(bad,f).flip)
assert(score({...r,prev:{a:book,b:bid}},f).flip)
assert.equal(imbalance([[.31,80],[.31,90],[.32,10]],bid),null)
assert(score(r,f).top3&&!score({...r,bid:undefined},f).top3)
assert(!score(r,null).shift&&!score(r,null).consensus)
assert(!score(r,{normal:.34}).shift&&score(r,{normal:.341}).shift)
assert(score({...r,side:1},{normal:.659}).shift)
const x={...r,settledMs:(start+325)*1000,payouts:[1e6,0],
 depth:{175:{at:at+175,observedAt:at+250,valid:true,offers:book}}}
assert.deepEqual(decision(x,feed),decision({...x,payouts:[0,1e6],depth:null},feed))
const a=new Paper(),v=a.admit(r)
assert.equal(v.entryRisk.reason,undefined)
const [yes,half,tenth]=a.settle(v,x)
assert(yes.fill.qty===50&&!half.fill&&!tenth.fill)
close(yes.fill.cost,50*.31*(1+.05*.69))
assert.equal(a.admit({...r,at:at+200}).entryRisk.open,r.reserve)
assert.equal(a.admit({...r,at:at+265}).entryRisk.open,yes.fill.cost)
assert.equal(a.balance,4114)
a.advance(x.settledMs)
close(a.balance,4114+50-yes.fill.cost)
assert.throws(()=>a.advance(at))
for(const d of [{valid:false,offers:book},{valid:true,offers:[[.32,1000]]}]){
 const b=new Paper()
 assert(!b.settle(b.admit(r),{...x,depth:{175:d}})[0].fill)
}
const results=[]
replay([x],feed,(v,k,s,res)=>{if(res.fill)results.push([k,s])})
assert(results.some(([k,s])=>k==='shift'&&s===1)&&!results.some(([,s])=>s<1))
console.log('BTC direction: causal clocks, TWAP, t5, decisions, 175 ms execution, fees, risk and competing liquidity OK')
