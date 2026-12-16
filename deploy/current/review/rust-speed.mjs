// CPU time per call on the same connection trace, with interleaved runs.
// Excludes disk reads, network wait and clock differences between VPS/exchange.
import fs from 'node:fs'
import {createInterface} from 'node:readline'
import assert from 'node:assert/strict'
import {Books} from '../opt/zerbit-competition/nex-book.mjs'
import {Releases} from '../opt/zerbit-competition/release.mjs'
import {TradeWindow} from '../opt/zerbit-competition/trade-window.mjs'
import {cross,scenarios} from '../opt/zerbit-competition/competition.mjs'
import {native,upgradeBooks,newTradeReader} from '../opt/pulse-book/engine.mjs'
import {computeBatch} from '../opt/pulse-book/batch.mjs'
assert(native)
const [tape,feed]=process.argv.slice(2)
async function load(file,n){
 const a=[]
 for await(const line of createInterface({input:fs.createReadStream(file),crlfDelay:Infinity})){
  if(line==='!'){a.push(null);continue}
  const i=line.indexOf(' ')
  a.push([+line.slice(0,i),line.slice(i+1)])
  if(a.length>=n)break
 }
 return a
}
const data=await load(tape,48000),trades=await load(feed,12000)
const Rust=upgradeBooks(Books)
const samples={}
const report=(name,n,left,right)=>{
 const times=[[],[]]
 let check
 for(let round=0;round<10;round++){
  for(const k of round%2?[1,0]:[0,1]){
   const start=process.cpuUsage()
   const v=k?right():left()
   const d=process.cpuUsage(start)
   if(check===undefined)check=v;else assert.equal(v,check,name)
   if(round>=2)times[k].push((d.user+d.system)/n)
  }
 }
 const med=z=>{const a=[...z].sort((a,b)=>a-b);return (a[3]+a[4])/2}
 const a=med(times[0]),b=med(times[1])
 samples[name]={n,usJs:a,usRust:b,speed:a/b,wins:times[0].filter((v,i)=>v>times[1][i]).length,times}
 console.log(name,n,a,b,a/b,samples[name].wins)
}
function book(Cls){
 let sum=0,b
 for(const x of data){
  if(!x){b=null;continue}
  const [t,s]=x
  if(!b){const init=JSON.parse(s);b=new Cls({condition:init[0].market,tokens:init.map(x=>x.asset_id)})}
  if(!b.ingest?.(s,t)){
    const row=JSON.parse(s)
    if(Array.isArray(row))for(const r of row)b.read(r,t)
    else b.read(row,t)
  }
  sum+=b.changes+b.snapshots+Number(b.ready(t))
 }
 return sum
}
const reps=Math.max(1,Math.ceil(50000/trades.length))
function spot(upgrade){
 let sum=0
 for(let i=0;i<reps;i++){
  const ref=new TradeWindow(),rd=upgrade?newTradeReader(TradeWindow,true):(s,t)=>ref.push(JSON.parse(s),t)
  for(const [t,s] of trades){
    const tick=rd(s,t)
    if(tick?.closes[0])sum+=tick.closes[0].c+tick.closes[3].c+tick.c
  }
 }
 return sum
}
report('book',data.filter(Boolean).length,()=>book(Books),()=>book(Rust))
// Continuous wait stress test. Same actual trace, hypothetical pending
// deadlines kept ahead of each message. Boundary pricing is tested in replay.
function waitLoop(Cls,enabled){
 let sum=0,b
 const rel=new Releases()
 const jobs=[{target:0},{target:0},{target:0}]
 for(const j of jobs)rel.pending.add(j)
 for(const x of data){
   if(!x){b=null;continue}
   const [t,s]=x
   if(!b){const init=JSON.parse(s);b=new Cls({condition:init[0].market,tokens:init.map(x=>x.asset_id)})}
   jobs[0].target=t+350;jobs[1].target=t+175;jobs[2].target=t+750
   if(!enabled||!rel.ingest(b,s,t)){
     const row=JSON.parse(s)
     if(Array.isArray(row))for(const r of row)rel.read(b,r,t)
     else rel.read(b,row,t)
   }
   sum+=b.changes+b.snapshots+Number(b.ready(t))
 }
 return sum
}
report('waiting',data.filter(Boolean).length,()=>waitLoop(Books,false),()=>waitLoop(Rust,true))
report('trades',trades.length*reps,()=>spot(false),()=>spot(true))
const batch=computeBatch(scenarios,0),names=Object.keys(scenarios).filter(k=>scenarios[k].delay===175)
for(const n of [4,50,100,400]){
 const rounds=Math.ceil(76000/Math.max(4,n/4))
 const asks=Array.from({length:n},(_,i)=>[.4+i*.001,10+i%6])
 const row={leg:'big',model:'replica',rate:.05,min:5,at:1,order:{shares:50,maxPrice:.46}}
 function loop(use){
  let sum=0
  for(let i=0;i<rounds;i++){
    const f=use?batch(row,asks,175):null
    for(const k of names)sum+=cross(row,k,asks,0,176,f?.[k]).fill?.cost??0
  }
  return sum
 }
 report('batch'+n,rounds,()=>loop(false),()=>loop(true))
}
if(process.argv[4])fs.writeFileSync(process.argv[4],JSON.stringify(samples))
