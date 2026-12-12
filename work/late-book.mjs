import fs from 'node:fs'
import {loadSpot,inputMarket,lastIndex} from './zerbit-signal/market-input.mjs'
let a=JSON.parse(fs.readFileSync('work/late.json')),f=loadSpot(1794441600,1796947200),x=t=>f.x[t-f.first]??extra.get(t),extra=new Map(JSON.parse(fs.readFileSync('work/zerbit-signal/spot/dec12-check.json')).closes)
let cheap=a.filter(([w,t,s,p])=>p>=.01&&p<=.05&&t>=w+240&&t<w+300)
for(let [w,t] of cheap)if(!x(t-1)){
 let r=await fetch('https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=1s&startTime='+w*1000+'&limit=310')
 if(r.ok)for(let l of await r.json())extra.set(+l[0]/1000,+l[4]);else console.log(t,r.status)
}
let z=[],cases=[]
function row(w,t,s){let m=(i,k)=>Math.round((x(t-1+i)-x(t-1+i-k))*(s?-1:1)*100)/100
return [w,t,s,...[-4,-3,-2,-1,0,1,2].map(i=>m(i,1)),...[2,3,5,10,20,30,60,t-w-1].map(k=>m(0,k))]}
for(let [w,t,s] of cheap)cases.push(row(w,t,s))
fs.writeFileSync('work/moves.json',JSON.stringify(cases))
for(let meta of JSON.parse(fs.readFileSync('work/zerbit-signal/markets.json'))){
 let w=meta.start;if(w<1794516300||w>=1796947200)continue
 let b=inputMarket(meta);if(!b)continue
 for(let s of [0,1])for(let t=w+240;t<w+300;t++){
 let q=b.book[s],r=q[lastIndex(q,(t-w)*1000)]
 if(!r||!r[3].length||r[3][0][0]>.05||r[3][0][0]<.01||(t-w)*1000-r[0]>2000)continue
 z.push([...row(w,t,s),r[3][0][0],r[3][0][1],meta.winner])
 }}
fs.writeFileSync('work/controls.json',JSON.stringify(z));console.log(z.length)
