// Read-only paired audit. The same Binance trade ID or closed candle must have the same price.
import {transport,wireInfo} from '../opt/zerbit-competition/wire.mjs'
const modes=['js','rust'],start=Date.now(),sockets=[]
const data={trade:[new Map(),new Map()],candle:[new Map(),new Map()]}
let lost=0
for(const [kind,maps] of Object.entries(data))for(const [idx,mode] of modes.entries()){
 const s=transport('wss://stream.binance.com:443/ws/btcusdt@'+(kind==='trade'?'trade':'kline_1s'),kind,mode)
 sockets.push(s)
 s.onclose=s.onerror=()=>lost++
 s.onmessage=e=>{
   const at=Date.now(),x=JSON.parse(e.data)
   if(kind==='candle'&&!x.k.x)return
   const id=kind==='trade'?x.t:x.k.t
   maps[idx].set(id,{at,p:kind==='trade'?x.p:x.k.c,t:x.E})
 }
}
function q(v){
 v.sort((a,b)=>a-b)
 return [.5,.95,.99].map(p=>v[Math.floor(v.length*p)])
}
setTimeout(()=>{
 const end=Date.now()
 for(const [kind,maps] of Object.entries(data)){
   const inRange=([_,x])=>x.t>=start+4000&&x.t<=end-3000
   const both=[...maps[0]].filter(inRange).filter(([id])=>maps[1].has(id))
   console.log(kind,JSON.stringify({counts:maps.map(m=>[...m].filter(inRange).length),both:both.length,
   diff:both.filter(([k,v])=>v.p!==maps[1].get(k).p).length,lag:maps.map(m=>q(both.map(([k])=>m.get(k).at-m.get(k).t))),
   delta:q(both.map(([k,v])=>maps[1].get(k).at-v.at))}))
 }
 console.log('connections lost',lost,JSON.stringify(wireInfo()))
 for(const s of sockets)s.close()
 process.exit(0)
},120000)
