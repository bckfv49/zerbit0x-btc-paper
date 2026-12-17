// Read-only live check. No accounts, writes, credentials or trading endpoints.
// Compare two independent books on the same socket, then close after ~45 s.
import assert from 'node:assert/strict'
import {transport,wireInfo} from '../opt/zerbit-competition/wire.mjs'
import {Books} from '../opt/zerbit-competition/nex-book.mjs'
import {TradeWindow} from '../opt/zerbit-competition/trade-window.mjs'
import {native,upgradeBooks,counters,newTradeReader} from '../opt/pulse-book/engine.mjs'
assert(native && wireInfo().enabled && wireInfo().bytes)
const start=Math.floor(Date.now()/300000)*300
const slug='btc-updown-5m-'+start
const response=await fetch('https://gamma-api.polymarket.com/events/slug/'+slug,{signal:AbortSignal.timeout(6000)})
assert(response.ok)
const m=(await response.json()).markets.find(x=>x.slug===slug)
const tokens=m.positionIds??JSON.parse(m.clobTokenIds)
assert(m.acceptingOrders && !m.closed && tokens.length===2 && tokens.every(id=>/^\d{1,78}$/.test(id)))
const meta={condition:m.conditionId,tokens},Native=upgradeBooks(Books)
const left=new Native(meta),right=new Native(meta)
const trade=newTradeReader(TradeWindow,true),textTrade=newTradeReader(TradeWindow,true)
const bins=[],ages=[],receive=[],boot=Date.now()
let ready=0,total=0,candles=0,stopped=false
function read(book,raw,at){
 if(book.ingest(raw,at))return
 const parsed=JSON.parse(raw)
 for(const x of Array.isArray(parsed)?parsed:[parsed])book.read(x,at)
}
function socket(channel,f){
 const s=transport('',channel,'rust')
 s.onclose=()=>{if(!stopped)throw Error('wire closed')}
 s.onmessage=({data,received})=>{
  const at=Date.now()
  assert(Buffer.isBuffer(data))
  f(data,at,received)
 }
 return s
}
const sockets=[
 socket('market '+tokens.join(' ')+' 1',(raw,at,rx)=>{
  read(left,raw.toString('utf8'),at);read(right,raw,at)
  total++
  assert.equal(left.ready(at),right.ready(at))
  assert.equal(left.changes,right.changes)
  for(const i of [0,1]){
   assert.equal(left.books[i]?.bid,right.books[i]?.bid)
   assert.equal(left.books[i]?.ask,right.books[i]?.ask)
   assert.equal(left.cursors[i]?.seq,right.cursors[i]?.seq)
  }
  if(total%100===0)assert(left.core.sameDepth(right.core))
  if(left.ready(at))ready++
  if(left.last && left.last===at)ages.push(left.age(at))
  receive.push(at-rx)
 }),
 socket('trade',(raw,at)=>{
  const x=trade(raw,at)
  assert.deepEqual(x,textTrade(raw.toString('utf8'),at))
  if(x)bins.push(at-x.t)
 }),
 socket('candle',raw=>{assert.equal(JSON.parse(raw).s,'BTCUSDT');candles++})
]
function percentiles(a){
 a.sort((x,y)=>x-y)
 return [.5,.95,.99].map(p=>a[Math.floor(p*a.length)])
}
setTimeout(()=>{
 stopped=true
 const info=wireInfo()
 for(const s of sockets)s.close()
 assert(left.core.sameDepth(right.core))
 assert(total>0 && ready>0 && candles>0 && bins.length>0)
 assert(counters.byteBooks>0 && counters.byteTrades>0)
 assert.equal(counters.demotions+info.losses+info.jsFallback,0)
 console.log(JSON.stringify({start:boot,end:Date.now(),total,ready,candles,trades:bins.length,
  quantiles:[.5,.95,.99],ageAtEventMs:percentiles(ages),helperToAppMs:percentiles(receive),
  binanceMs:percentiles(bins),counters,info}))
 process.exit(0)
},45000)
