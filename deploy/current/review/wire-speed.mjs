// Offline comparison. Feed an identical public tape to both adapters in
// alternating order. CPU time does not include sleep from VPS CPU quotas.
import fs from 'node:fs'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {createInterface} from 'node:readline'
import assert from 'node:assert/strict'
import {Decoder} from '../opt/zerbit-competition/wire.mjs'
import {relayLine} from '../opt/zerbit-competition/public-feed.mjs'
import {Books} from '../opt/zerbit-competition/nex-book.mjs'
import {TradeWindow} from '../opt/zerbit-competition/trade-window.mjs'
import {native,upgradeBooks,counters,newTradeReader} from '../opt/pulse-book/engine.mjs'

const [tape,binance]=process.argv.slice(2)
assert(native?.Pair.prototype.applyBytes && native?.Trades.prototype.pushBytes)
const Rust=upgradeBooks(Books)
// Optional path to the previous trusted export, built on this same machine.
// Without it only compare two adapters of the currently loaded module.
const baseline=process.argv[4]
const load=name=>import(pathToFileURL(resolve(baseline,'opt',name)))
const old=baseline?await load('pulse-book/engine.mjs'):null
const Old=old?old.upgradeBooks(Books):Rust
const OldDecoder=baseline?(await load('zerbit-competition/wire.mjs')).Decoder:Decoder
const legacyLine=raw=>Buffer.from((raw.includes('\n')?raw.replaceAll('\n',''):raw)+'\n')
if(old)assert(old.native)
async function capture(file,limit){
 const frames=[]
 for await(const line of createInterface({input:fs.createReadStream(file),crlfDelay:Infinity})){
  if(line==='!'){frames.push(null);continue}
  const i=line.indexOf(' '), s=line.slice(i+1)
  const b=Buffer.alloc(Buffer.byteLength(s)+17)
  b.writeUInt32LE(b.length-17)
  b.writeUInt32LE(1,4)
  b.writeBigUInt64LE(BigInt(line.slice(0,i)),8)
  b[16]=2
  b.write(s,17)
  frames.push(b)
  if(frames.length>=limit)break
 }
 return frames
}
function processTape(frames,venue,binary){
 let book, n=0, sum=0, reads=0
 const Adapter=binary?Decoder:OldDecoder
 const Model=binary?Rust:Old
 const line=binary?relayLine:legacyLine
 const tick=(binary||!old?newTradeReader:old.newTradeReader)(TradeWindow,true)
 const decoder=new Adapter((id,k,s,t)=>{
  n++
  if(venue==='binance'){
   const v=tick(s,t)
   if(v)sum+=v.c
   return
  }
  if(!book){
   const pair=JSON.parse(s)
   book=new Model({condition:pair[0].market,tokens:pair.map(x=>x.asset_id)})
  }
  if(!book.ingest(s,t)){
   const data=JSON.parse(s)
   for(const x of Array.isArray(data)?data:[data])book.read(x,t)
  }
  // One of three lanes relays to local observers. No socket latency included.
  if(n%3===0)reads+=line(s).length
  sum+=book.books[0]?.bid??0
 },()=>assert.fail('framing'),binary)
 const start=process.cpuUsage()
 for(const b of frames){if(b)decoder.read(b);else book=null}
 const elapsed=process.cpuUsage(start)
 return {n,sum,reads,us:(elapsed.user+elapsed.system)/n}
}
for(const [venue,frames] of [['polymarket',await capture(tape,60000)],['binance',await capture(binance,60000)]]){
 const times=[[],[]]
 const repeat=venue==='binance'?6:1
 for(let j=0;j<20;j++){
  const results=[]
  for(const mode of [j%2,1-j%2]){
   let use=0
   for(let i=0;i<repeat;i++){
    const {us,...check}=processTape(frames,venue,Boolean(mode))
    results[mode]=check
    use+=us
   }
   if(j>3)times[mode].push(use/repeat)
  }
  assert.deepEqual(results[0],results[1])
 }
 const [text,bytes]=times.map(a=>{const b=a.slice().sort((x,y)=>x-y);return (b[7]+b[8])/2})
 console.log(JSON.stringify({venue,baseline:old?'previous':'text',events:frames.filter(Boolean).length,unit:'CPU us/frame',text,bytes,saving:1-bytes/text,times}))
}
assert.equal(counters.demotions,0)
if(old)assert.equal(old.counters.demotions,0)
