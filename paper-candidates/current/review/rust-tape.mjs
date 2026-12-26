// Test only. The tape consists of "!\n" session boundaries followed by
// '<local_ms> <raw Polymarket JSON>\n'. Each session starts with [Up, Down].
import fs from 'node:fs'
import {createInterface} from 'node:readline'
import assert from 'node:assert/strict'
import {Books} from '../opt/zerbit-competition/nex-book.mjs'
import {TradeWindow} from '../opt/zerbit-competition/trade-window.mjs'
import {Releases} from '../opt/zerbit-competition/release.mjs'
import {native,upgradeBooks,counters,newTradeReader} from '../opt/pulse-book/engine.mjs'
const [tape,binance,mode='verify']=process.argv.slice(2)
assert(native)
const Rust=upgradeBooks(Books)
const parse=raw=>{const data=JSON.parse(raw);return Array.isArray(data)?data:[data]}
const lines=file=>createInterface({input:fs.createReadStream(file),crlfDelay:Infinity})
const decode=line=>{let i=line.indexOf(' ');return [+line.slice(0,i),line.slice(i+1)]}
function metadata(s){
  const pair=JSON.parse(s)
  assert.equal(pair.length,2)
  return {condition:pair[0].market,tokens:pair.map(x=>x.asset_id)}
}
function equal(a,b,t,all){
 for(const k of ['last','staleSince','broken','blocked','recovered','need','changes','snapshots','duplicates','skipped','sequenced','failed'])assert.equal(a[k],b[k],k)
 assert.deepEqual(a.cursors,b.cursors)
 for(const i of [0,1]){
  const u=a.books[i],v=b.books[i]
  if(!u||!v){assert.equal(u,v);continue}
  for(const key of ['t','rx','bid','ask'])assert.equal(u[key],v[key],key)
  if(all){
   assert.deepEqual([...u.BUY],[...v.BUY])
   assert.deepEqual([...u.SELL],[...v.SELL])
   assert.deepEqual(a.levels(i,t),b.levels(i,t))
   assert.deepEqual(a.levels(i,t,true),b.levels(i,t,true))
  }
 }
 assert.equal(a.ready(t),b.ready(t));assert.equal(a.synced(t),b.synced(t))
}
async function verify(){
 let n=0,sessions=0,full=0,trades=0,errors=0,probes=0
 let a,b,ra,rb
 const left=[],right=[]
 const end=()=>{ra?.cancel(0);rb?.cancel(0);assert.deepEqual(left,right);if(b)equal(a,b,a.last,true);a=null;b=null}
 for await(const line of lines(tape)){
  if(line==='!'){end();continue}
  const [at,raw]=decode(line)
  if(!a){const meta=metadata(raw);a=new Books(meta);b=new Rust(meta);sessions++;ra=new Releases();rb=new Releases()}
  let ea,eb
  const frames=parse(raw)
  for(const rel of [ra,rb]){
    for(const job of rel.pending)if(at>job.target+job.book.limit)rel.finish(job,job.target+job.book.limit+1,null,'watermark_timeout')
  }
  n++
  if(n%719===0&&a.ready(at)){
    // Hasten neither timer. Use captured time for delayed pricing.
    for(const [rel,book,results] of [[ra,a,left],[rb,b,right]]){
     for(const delay of [0,175,350])rel.add(book,n%2,at,delay,false,v=>results.push(v))
    }
    for(const rel of [ra,rb])for(const job of rel.pending)clearTimeout(job.timer)
    probes+=3
  }
  try{for(const x of frames)ra.read(a,x,at)}catch(e){if(!a.failed)throw e;ea=e.message}
  try{if(!rb.ingest(b,mode==='bytes'?Buffer.from(raw):raw,at))for(const x of frames)rb.read(b,x,at)}catch(e){if(!b.failed)throw e;eb=e.message}
  assert.equal(ea,eb)
  if(ea)errors++
  const detail=n%101===0||frames.some(x=>x.event_type==='book')
  if(detail)full++
  equal(a,b,at,detail)
  assert.equal(ra.pending.size,rb.pending.size)
  assert.equal(left.length,right.length)
 }
 end()
 assert.equal(counters.demotions,0)
 const r=new TradeWindow(),t=newTradeReader(TradeWindow,true)
 for await(const line of lines(binance)){
  const [at,raw]=decode(line)
  assert.deepEqual(t(mode==='bytes'?Buffer.from(raw):raw,at),r.push(JSON.parse(raw),at))
  trades++
 }
 console.log(JSON.stringify({n,sessions,full,trades,errors,probes,counters}))
}
async function bench(){
 const start=process.cpuUsage()
 const results={}
 const count=Number(process.env.BENCH_LIMIT||80000)
 const data=[],ticks=[]
 for await(const line of lines(tape)){
  if(line==='!'){data.push(null);continue}
  data.push(decode(line)); if(data.length>=count)break
 }
 for await(const line of lines(binance))ticks.push(decode(line))
 const old=(e,at,raw)=>{for(const x of parse(raw))e.read(x,at)}
 const rust=(e,at,raw)=>{if(!e.ingest(raw,at))old(e,at,raw)}
 for(const k of ['book','trades']){
  const arr=k==='book'?data:ticks
  if(!arr.length)continue
  let expected
  for(const engine of ['js','rust','rust','js','js','rust']){
   let total=0,b,fn
   let ref=new TradeWindow()
   let nativeRead=newTradeReader(TradeWindow)
   const method=engine==='js'?Books:Rust
   if(k==='trades')fn=engine==='js'?(at,s)=>ref.push(JSON.parse(s),at):(at,s)=>nativeRead(s,at)
   else fn=engine==='js'?old:rust
   const begin=process.cpuUsage()
   for(let repeat=0;repeat<(k==='book'?1:Math.max(1,Math.ceil(50000/arr.length)));repeat++){
    if(repeat){ref=new TradeWindow();nativeRead=newTradeReader(TradeWindow)}
    for(const v of arr){
     if(!v){b=null;continue}
     const [t,s]=v
     if(k==='book'){
      b??=new method(metadata(s));fn(b,t,s)
      total+=b.changes+b.snapshots
     }else{
      const x=fn(t,s)
      if(x)total+=x.closes[0]?.c??x.c
     }
    }
   }
   const d=process.cpuUsage(begin)
   const us=(d.user+d.system)/(arr.length*(k==='book'?1:Math.max(1,Math.ceil(50000/arr.length))))
   if(expected===undefined)expected=total;else assert.equal(expected,total)
   ;(results[k+engine]??=[]).push(Number(us.toFixed(3)))
  }
 }
 console.log(JSON.stringify({data:data.length,trades:ticks.length,results,counters,cpu:process.cpuUsage(start)}))
}
if(mode==='verify'||mode==='bytes')await verify();else await bench()
