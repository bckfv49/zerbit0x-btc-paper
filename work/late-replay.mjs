import fs from 'node:fs'
import {gunzipSync} from 'node:zlib'
import {signal,take} from './late-paper/replica-rules.mjs'
import {probe} from './late-paper/paired-core.mjs'
import {features} from './late-paper/shadow-oracle.mjs'
import {pick,lateFill} from './late-paper/late-rules.mjs'
import {inputMarket,lastIndex,readMarkets,pairAfter,observedAt} from './zerbit-signal/market-input.mjs'
const read=f=>JSON.parse(fs.readFileSync('work/'+f+'.json')),spot=new Map([...read('zerbit-signal/spot/dec12-check').closes,...read('zerbit-signal/spot/late-extra').closes])
const oracle=new Map(),lag=Number(process.argv[2]??175)
if(!(Number.isFinite(lag)&&lag>0))throw Error('Require positive delay in ms');
for(let start of [1796940000,1797026400])for(let l of gunzipSync(fs.readFileSync('work/late-'+start+'.gz')).toString().trim().split('\n').slice(1)){
 let x=l.split(','),t=1000*x[0],rx=1000*(+x[8]+1)
 if(+x[1]>0&&rx>=t)oracle.set(t,{p:+x[1],rx})
}
let markets=readMarkets().filter(x=>x.start>=1796947200&&x.start<1797108300),raw=read('latecheck'),base=[],late=[],live=[],wallet=[],seen=new Set(),logs=[],times=[]
const kind=(q,v)=>Math.abs(q-50)<.00001?'big':Math.abs(v-5)<.01?'5':Math.abs(v-6)<.01?'6':'big'
for(let M of markets){
 let w=M.start,b=inputMarket(M)?.book
 if(!b||!spot.has(w-1)||!spot.has(w+298))continue
 seen.add(w)
 let big=false
 for(let [i,t,s,p,q,c] of raw)if(i===w){
  let k=kind(q,p*q),pnl=(M.winner===s?q:0)-c
  wallet.push({w,t,s,k,pnl,p,q,c,part:k==='big'&&big})
  if(k==='big')big=true
 }
 let prior={big:[],small:[]},done=false
 for(let sec=10;sec<300;sec++){
  let t=w+sec,last=spot.get(t-1),ms=sec*1000+175,cl=Array.from({length:7},(_,i)=>({c:spot.get(t-7+i)})),used=[]
  for(let leg of ['big','small','late']){
   if(leg==='late'&&done)continue
   let a=leg==='late'?pick(sec,last,spot.get(t-6),spot.get(w-1)):signal(leg,sec,cl,prior[leg])
   if(!a)continue
   let s=a.side,stream=b[s],r=stream[lastIndex(stream,ms)]
   if(!r?.[3]?.length||ms-r[0]>2000||r[1]>=r[3][0][0])continue
   const pair=pairAfter(b,ms+lag,1500),later=pair?.[s][3],fillMs=pair&&observedAt(pair)
   function make(f,k){return {w,t:w+Math.floor(fillMs/1000),s,k,pnl:(M.winner===s?f.qty:0)-f.cost,p:f.price,c:f.cost,q:f.qty,lag:fillMs-ms}}
   if(leg==='late'){
    if(used.includes(s)||!lateFill(r[3],5,M.fee,M.minShares).fill)continue
    done=true
    for(let d of [5,6]){
     let fill=lateFill(r[3],d,M.fee,M.minShares).fill
     if(!fill)continue
     let g=features(oracle,{start:w,at:ms,side:s,0:{fill}},false)
     let f=lateFill(later,d,M.fee,M.minShares).fill
     logs.push([w,sec,s,d,a.move,a.gap,g.age,g.ev,g.edge,f?.price])
     if(f)late.push({...make(f,String(d)),gate:g.edge===true,move:a.move,gap:a.gap})
    }
   }else{
    if(r[3][0][0]>a.cap)continue
    prior[leg].push(sec);used.push(s)
    if(!later)continue
    let f=leg==='big'?take(later,M.fee):probe(later,{dollars:5,maxPrice:a.cap},M.fee,M.minShares).fill
    if(f)base.push(make(f,leg==='big'?'big':'5'))
   }
  }
 }
}
for(let r of read('late-base'))if(seen.has(r.start)&&r.trade?.fill){
 let f=r.trade.fill
 live.push({w:r.start,t:Math.floor((r.trade.takerQty===0?r.trade.prints[0].t:r.trade.at)/1000),k:r.leg==='big'?'big':'5',s:r.side,pnl:f.qty*r.payouts[r.side]/1e6-f.cost,p:f.price,q:f.qty,c:f.cost})
}
let csv=['period,model,window,execution,side,group,price,shares,cost,pnl,matched_ts']
function report(label,name,l){
 let by=new Map(),used=new Set(),hits=0
 for(let r of l.sort((a,b)=>a.t-b.t)){
  by.set(r.w,(by.get(r.w)||0)+r.pnl)
  let y=wallet.find(x=>!used.has(x)&&!x.part&&x.w===r.w&&x.s===r.s&&x.k===r.k&&Math.abs(x.t-r.t)<=3)
  if(y){used.add(y);hits++}
  csv.push([label,name,r.w,r.t,r.s?'Down':'Up',r.k,r.p,r.q,r.c,r.pnl,name==='zerbit'?'':y?.t])
 }
 let bal=4114,hi=bal,dd=0
 for(let v of by.values()){bal+=v;hi=Math.max(hi,bal);dd=Math.max(dd,hi-bal)}
 console.log(label,name,l.filter(x=>!x.part).length,(bal-4114).toFixed(2),dd.toFixed(2),hits)
}
console.log('markets',seen.size,oracle.size,'logs',logs.length,'missing',logs.filter(x=>x[8]==null).length)
console.log('LATE',late.filter(x=>x.k==='5').map(x=>[x.w,x.t-x.w,x.gate,x.pnl.toFixed(2)]))
for(let [n,B,lo] of [['archive',base,0],['ledger',live,1797053700]]){
 let A=late.filter(x=>x.w>=lo)
 report(n,'zerbit',wallet.filter(x=>x.w>=lo))
 report(n,'base',B)
 for(let k of ['5','6'])for(let g of [false,true])report(n,(g?'gravia':'plain')+k,[...B,...A.filter(x=>x.k===k&&(!g||x.gate))])
}
fs.writeFileSync('outputs/late-'+lag+'.csv',csv.map(x=>typeof x==='string'?x:x.join(',')).join('\r\n'))
fs.writeFileSync('outputs/late-signals-'+lag+'.csv','window,sec,side,dollars,move,gap,age,edge,pass,fill\n'+logs.map(x=>x.join(',')).join('\n'))
