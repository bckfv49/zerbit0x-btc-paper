// No network, order gateway, credentials or real ledgers. Reproduce with
// PULSE_NATIVE=required node review/rust-parity.mjs after building the add-on.
import assert from 'node:assert/strict'
import {Books} from '../opt/zerbit-competition/nex-book.mjs'
import {Releases} from '../opt/zerbit-competition/release.mjs'
import {TradeWindow} from '../opt/zerbit-competition/trade-window.mjs'
import {cross,scenarios} from '../opt/zerbit-competition/competition.mjs'
import {native,upgradeBooks,counters,newTradeReader} from '../opt/pulse-book/engine.mjs'
import {computeBatch} from '../opt/pulse-book/batch.mjs'
import {startPair,applyDepth,rawDepth,canQuote} from '../opt/zerbit-paper-filters/book-pair.mjs'
import {selectBook} from '../opt/zerbit-competition/market-feeds.mjs'
const meta={tokens:['up','dn'],condition:'m',start:Math.floor(Date.now()/300000)*300}
const now=meta.start*1000
const Rust=upgradeBooks(Books)
const snap=(i,seq=0,epoch='a')=>({market:'m',event_type:'book',asset_id:meta.tokens[i],timestamp:String(now),epoch,seq,
  bids:[{price:'0.05',size:10},{price:0.46,size:50}],asks:[{price:0.54,size:50}]})
const snapshots=()=>meta.tokens.map((_,i)=>snap(i))
const delta=(seq=1,extra={})=>({market:'m',event_type:'price_change',timestamp:now+10,
 price_changes:meta.tokens.map((asset_id,i)=>({asset_id,epoch:'a',seq,side:i?'SELL':'BUY',
 price:i?'0.54':'0.46',size:20,best_bid:0.46,best_ask:0.54,...extra}))})
function compare(a,b,t){
 for(const k of ['last','staleSince','blocked','broken','recovered','need','changes','snapshots','duplicates','skipped','sequenced','failed'])assert.equal(a[k],b[k],k)
 assert.deepEqual(a.health(),b.health())
 assert.equal(a.age(t),b.age(t));assert.equal(a.ready(t),b.ready(t));assert.equal(a.synced(t),b.synced(t))
 for(const [i,z] of a.books.entries()){
  const y=b.books[i]
  if(!z){assert.equal(y,z);continue}
  for(const k of ['BUY','SELL'])assert.deepEqual([...y[k]],[...z[k]])
  for(const k of ['t','rx','bid','ask'])assert.equal(z[k],y[k])
  assert.deepEqual(a.levels(i,t),b.levels(i,t))
  assert.deepEqual(a.levels(i,t,true),b.levels(i,t,true))
  if(b.core){
    assert.deepEqual([...z.BUY].sort((a,b)=>b[0]-a[0]).slice(0,3),b.topBids(i,3))
    assert.equal(z.BUY.get(.46)??0,b.core.bidSize(i,.46))
  }
 }
}
function replay(messages){
 const a=new Books(meta),b=new Rust(meta)
 const run=(r,x,t)=>{try{
   if(!r.ingest?.(JSON.stringify(x),t))r.read(x,t)
 }catch(e){return e.message}}
 for(const [j,x] of messages.entries()){
   const t=now+j*10
   assert.equal(run(a,x,t),run(b,x,t))
   compare(a,b,t)
 }
 return b
}
// A valid first change followed by a gap on the opposite token must
// preserve diagnostic counts but never leak a partial quote.
const brokenPair=delta()
brokenPair.price_changes[1].seq=3
assert(replay([...snapshots(),brokenPair]).failed)
if(native){
 const raw=new native.Pair('m','up','dn',500),out=new Float64Array(23)
 for(const x of snapshots())raw.apply(JSON.stringify(x),now,out)
 assert.throws(()=>raw.apply(JSON.stringify(brokenPair),now+10,out),/nex_gap/)
 assert.equal(out[6],1)
 assert.equal(out[10],1)
 assert(out.slice(11).every(v=>v===0))
 for(const token of [0,1]){
   assert.equal(raw.epoch(token),null)
   assert.equal(raw.bidSize(token,.46),0)
   assert.equal(raw.levels(token,false,true).length,0)
   assert.equal(raw.topBids(token,5).length,0)
 }
 assert.throws(()=>raw.apply(JSON.stringify(snap(0)),now+11,out),/nex_resync/)
 const tr=new native.Trades(),buf=new Float64Array(12)
 for(const bad of [NaN,Infinity,-Infinity,1.5,2**53,-(2**53)]){
   assert.equal(tr.decoded(bad,1,1,now,buf),1)
   assert.equal(tr.decoded(now,bad,1,now,buf),1)
 }
 assert.equal(tr.decoded(now,1,1,now,buf),2)
}
const base=[...snapshots(),delta()]
assert(replay(base).ready(now+40))
assert(replay([delta(),...snapshots(),delta(),delta(),snap(0),snap(1)]).duplicates===4)
for(const v of [delta(3),delta(2,{epoch:'b'}),delta(2,{seq:1.9}),delta(2,{seq:0}),delta(2,{seq:undefined}),delta(2,{epoch:'',seq:3}),delta(2,{seq:undefined,epoch:undefined}),delta(2,{price:1}),delta(2,{price:'x'}),delta(2,{size:''}),delta(2,{size:null}),delta(2,{size:-1}),delta(2,{side:'HOLD'}),delta(2,{asset_id:'unknown'}),{...delta(2),timestamp:now+500},{...delta(2),timestamp:-1}]){
 assert(replay([...base,v,delta(3)]).failed)
}
const reset=replay([...base,delta(2,{best_ask:0.56}),snap(0,2),snap(1,2),snap(0,0,'b'),snap(1,0,'b'),delta(1,{epoch:'b'})])
assert.equal(reset.recovered,1)
assert(reset.ready(now+80))
replay([...base,delta(2,{size:0}),delta(3)])
replay([...base,delta(2,{size:0.00001}),{...delta(3),price_changes:[...delta(3).price_changes,...delta(4).price_changes]}])
replay([...base,delta(2,{size:' 33 '}),delta(3)]) // transfer to reference
const canonical=snapshots().map(z=>({...z,bids:z.bids.map(x=>({...x,price:Number(x.price)}))}))
const pair=replay([...canonical,delta()]),other=replay([...canonical,delta()])
if(native){
 assert(pair.core&&other.core)
 assert.equal(selectBook(pair,other,now+40),pair)
 const different=replay([...canonical,delta(1,{size:'30'})])
 assert.equal(selectBook(pair,different,now+40),null)
 const legacy={...meta}
 startPair(legacy)
 for(const x of canonical)applyDepth(legacy,x,now)
 assert.equal(rawDepth(legacy,JSON.stringify({...delta(),timestamp:now-300001}),now),null)
 assert.equal(rawDepth(legacy,JSON.stringify({...delta(),timestamp:now+2501}),now),null)
 assert.equal(rawDepth(legacy,JSON.stringify(delta()),now+10),0)
 assert(canQuote(legacy,now+10))
 assert.equal(legacy.books[0].bids.get(.46),20)
}
for(const Klass of [Books,Rust]){
 const book=new Klass(meta), rel=new Releases()
 for(const x of canonical)book.read(x,now)
 let value
 rel.add(book,1,now,175,false,v=>value=v)
 rel.read(book,delta(1),now+11)
 rel.read(book,{...delta(2,{size:45}),timestamp:now+176},now+180)
 assert.equal(value.levels[0][1],20)
 assert.equal(book.levels(1,now+180)[0][1],45)
 assert.equal(value.ahead,50)
 assert.equal(value.seq,1)
}
// The event *at* the deadline is included. The first later event must not
// mutate either side until both the execution and diagnostic are frozen.
for(const Klass of [Books,Rust]){
 const b=new Klass(meta), rel=new Releases(),values=[]
 for(const x of canonical)b.read(x,now)
 for(const ms of [350,175,175])rel.add(b,1,now,ms,false,v=>values.push(v))
 for(const j of rel.pending)clearTimeout(j.timer)
 for(const [seq,ms,qty] of [[1,175,11],[2,176,22],[3,350,33],[4,351,44]]){
   const x={...delta(seq,{size:qty}),timestamp:String(now+ms)}
   const handled=rel.ingest(b,JSON.stringify(x),now+ms+2)
   assert.equal(Boolean(handled),Boolean(b.core&&(ms===175||ms===350)))
   if(!handled){
     assert.equal(b.cursors[1].seq,seq-1)
     rel.read(b,x,now+ms+2)
   }
   assert.equal(b.cursors[1].seq,seq)
 }
 assert.deepEqual(values.map(v=>[v.at-now,v.seq,v.levels[0][1]]),[[175,1,11],[175,1,11],[350,3,33]])
 assert.equal(rel.pending.size,0)
}
let seed=12345678
function rand(){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296}
const reader=newTradeReader(TradeWindow,true), orig=new TradeWindow()
let id=7000000000, at=now
for(let n=0;n<35000;n++){
 at+=Math.floor(rand()*10)
 if(n%12151===0)id+=2
 if(n%24595===0)at-=100
 const x={e:'trade',s:n%1000?'BTCUSDT':'OTHER',T:at+(n%2000===0?122:0),t:++id,p:String(50000+Math.round(rand()*1e5)/100)}
 assert.deepEqual(reader(JSON.stringify(x),at),orig.push(x,at))
 if(n%123===0)assert.equal(reader(JSON.stringify(x),at),null)
}
assert.throws(()=>reader('{',now),SyntaxError)
const batch=computeBatch(scenarios,0)
let nFills=0
for(let i=0;i<10000;i++){
 const big=i%3===0,small=i%3===1
 const levels=Array.from({length:i%36+1},(_,j)=>[(25+i%720+j)/1000,Math.floor(rand()*18000+1)/1000])
 const row={leg:big?'big':small?'small':'early',model:big?'replica':'v3',at:now,rate:[0,.05,.07][Math.floor(i/3)%3],min:[1,5,7][i%3],
  order:small?{dollars:5,maxPrice:Math.min(.75,levels[0][0]+.02)}:{shares:50,maxPrice:.46}}
 const prices=batch(row,levels,175)
 for(const [k,s] of Object.entries(scenarios)){
   const t=now+s.delay
   const ref=cross(row,k,levels,100,t)
   const nativeFill=s.delay===175?prices?.[k]:undefined
   if(nativeFill)nFills++
   const next=cross(row,k,levels,100,t,nativeFill)
   assert.deepEqual(next,ref)
 }
}
if(native)assert(nFills>5000)
// Exercise the live cutoff, including a partial maker remainder and a failed
// fill-or-kill in the thin scenario. All results include the original fees.
const actual=computeBatch(scenarios)
for(const n of [127,128,400]){
 const offers=Array.from({length:n},(_,i)=>[(300+i)/1000,(i%7+1)*.19])
 for(const leg of ['big','small','early']){
   const row={model:leg==='early'?'v3':'replica',leg,min:5,rate:.05,at:now,
     order:leg==='small'?{dollars:5,maxPrice:.338}:{shares:50,maxPrice:.46}}
   const fills=actual(row,offers,175)
   assert.equal(Boolean(fills),Boolean(native&&n>=128))
   assert.equal(actual(row,offers,350),null)
   assert.equal(actual({...row,model:'extra'},offers,175),null)
   if(fills)assert(fills.control)
   for(const [k,s] of Object.entries(scenarios)){
     const t=now+s.delay
     assert.deepEqual(cross(row,k,offers,90,t,fills?.[k]),cross(row,k,offers,90,t))
   }
 }
}
console.log(JSON.stringify({ok:true,trades:35000,executions:50000,nFills,counters}))
