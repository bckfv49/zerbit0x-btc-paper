// Standalone diagnostic on external, anonymized 100 ms CSVs. No real orders.
// Exchanges are normalized to Up; direct SELL-only counts cannot be inferred.
import {readFileSync,readdirSync} from 'node:fs'
import {join} from 'node:path'
import {gunzipSync} from 'node:zlib'
import assert from 'node:assert/strict'
import {makerPlan} from '../opt/pulse-ab/rules.mjs'
import {sellPrint} from '../opt/pulse-ab/execution.mjs'
const folder=process.argv[2]
if(!folder)throw Error('Provide the folder of hourly BTC 5m CSV.gz files')
const map=new Map(),res={markets:0,books:0,prints:0,btc:0}
function rows(file,fn){
 const raw=gunzipSync(readFileSync(join(folder,file))).toString()
 let i=raw.indexOf('\n')+1
 while(i<raw.length){
  const k=raw.indexOf('\n',i),end=k<0?raw.length:k
  if(end>i)fn(raw.slice(i,end).trim().split(','))
  i=end+1
 }
}
for(const file of readdirSync(folder).filter(n=>n.endsWith('-results.csv.gz')).sort()){
 const f=kind=>file.replace('results',kind)
 rows(file,([s,k,v,y,gap])=>{
  assert(!map.has(+s)&&+y===Number(+v>=+k))
  map.set(+s,{up:+y,books:[],trades:[],gap:+gap});res.markets++
 })
 rows(f('books'),r=>{
  const a=map.get(+r[0]);res.books++
  if(a&&+r[1]>=0&&+r[1]<80000)a.books.push(r.slice(1).map(Number))
 })
 rows(f('trades'),([s,t,l,dir,p,q])=>{
  const a=map.get(+s);res.prints++
  if(a&&+t>15000&&+t<105000)a.trades.push({t:+t,rx:+t+Math.max(0,+l),dir,p:+p/100,q:+q})
 })
 rows(f('binance'),r=>{if(+r[2]>0)res.btc++})
}
for(const m of map.values()){
 m.books.sort((a,b)=>a[0]-b[0]);m.trades.sort((a,b)=>a.rx-b.rx)
}
for(const delay of [175,750]){
 let posted=0,fills=0,net=0,peak=0,dd=0,unknown=0,skips=0
 for(const [s,m] of [...map].sort(([x],[y])=>x-y)){
  if(m.gap>5000){skips++;continue}
  let retry=15000
  for(const [t,lag,bid,,,,,,,,,,ask] of m.books){
   const rx=t+Math.max(lag,0)
   if(rx<retry||rx>=76000||lag>500||!bid||!(ask>bid&&ask<100))continue
   const plan=makerPlan({safe:false},[{ask:ask/100},{ask:(100-bid)/100}],{hold:'unused'},0)
   if(!plan)continue
   const at=rx+delay
   retry=rx+2000
   const snap=m.books.find(r=>r[0]>=at)
   if(!snap||snap[0]-at>500||snap[1]>500||snap[2]>=snap[12])continue
   const i=plan.side
   if((i?100-snap[2]:snap[12])<=46)continue
   const queue=new Map()
   for(let j=i?12:2;j<(i?22:12);j+=2){
    let p=i?100-snap[j]:snap[j]
    if(p>0&&p<100)queue.set(p,snap[j+1])
   }
   if(!queue.size||(!queue.has(46)&&Math.min(...queue.keys())>46)){unknown++;break}
   const release=s*1000+snap[0]
   const o={...plan,live:true,tokens:['up','dn'],condition:String(s),qty:0,release,until:release+25000,ahead:queue.get(46)??0}
   const ledger={maker(o,ms,n){o.qty+=n;if(o.qty>=50)o.live=false},put(){}}
   posted++
   for(const e of m.trades){
    if(e.rx>=snap[0]+25000)break
    if(e.rx<snap[0]+Math.max(snap[1],0))continue
    sellPrint(ledger,o,{market:String(s),asset_id:'up',event_type:'last_trade_price',transaction_hash:'',timestamp:s*1000+e.t,side:e.dir,price:e.p,size:e.q},s*1000+e.rx,.5)
   }
   assert(o.qty>=0&&o.qty<=50)
   if(o.qty>0){fills++; net+=o.qty*((i?1-m.up:m.up)-.46);peak=Math.max(peak,net);dd=Math.max(dd,peak-net)}
   break
  }
 }
 res[delay]={posted,fills,net:+net.toFixed(2),dd:+dd.toFixed(2),unknown,skips}
}
console.log(JSON.stringify(res))
