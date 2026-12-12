import fs from 'node:fs'
import {inputMarket,lastIndex} from './zerbit-signal/market-input.mjs'
let z=JSON.parse(fs.readFileSync('work/controls.json')),m=JSON.parse(fs.readFileSync('work/moves.json'))
let meta=new Map(JSON.parse(fs.readFileSync('work/zerbit-signal/markets.json')).map(x=>[x.start,x]))
let books=new Map()
let valid=m.filter(x=>x[0]>=1794873600&&x[0]<1796947200)
console.log('period',valid.length,'pos',valid.filter(x=>x[12]>0).length)
for(let lag of [175,750,1500])for(let gap of [-20])for(let cap of [30]){
 let seen=new Set(),a=[],hits=0
 for(let r of z){
 let [w,t,s]=r
 if(r[17]<gap||seen.has(w)||r[12]<cap||r[18]*r[19]<5)continue
 seen.add(w)
 let match=valid.some(x=>x[0]===w&&x[2]===s&&Math.abs(t-x[1])<=3);hits+=match
 let M=meta.get(w)
 if(!books.has(w))books.set(w,inputMarket(M).book)
 let q=books.get(w)[s],at=(t-w)*1000+lag,u=q[lastIndex(q,at-1)+1]
 if(!u||u[0]>=300000||u[0]-at>1500||!u[3].length)continue
 let [p,n]=u[3][0]
 if(p<.01||p>.05||p*n<5)continue
 let pnl=(M.winner===s?5/p:0)-5-5*(M.fee===.01?.07:.05)*(1-p)
 a.push({w,t,s,p,pnl,match,lag:u[0]-(t-w)*1000})
 }
 let hi=0,dd=0,b=0
 for(let {pnl} of a){b+=pnl;hi=Math.max(hi,b);dd=Math.max(dd,hi-b)}
 console.log(gap,cap,seen.size,hits,a.length,a.filter(x=>x.match).length,a.filter(x=>x.pnl>0).length,b,dd,a.map(x=>x.lag).sort((a,b)=>a-b)[a.length>>1])
 console.log(lag,[a.filter(x=>x.w<1796256000),a.filter(x=>x.w>=1796256000)].map(l=>[l.length,l.filter(x=>x.pnl>0).length,l.reduce((s,x)=>s+x.pnl,0)]));fs.writeFileSync('work/stress-'+lag+'-'+cap+'-'+gap+'.json',JSON.stringify(a))
}
