import fs from 'node:fs';
import {ARCHIVE} from './market-input.mjs';
const read=f=>JSON.parse(fs.readFileSync(ARCHIVE+'/'+f));
const prev=read('../zerbit-history/normalized-5m.json').filter(x=>x.window>=Date.parse('2026-11-23T00:00Z')/1000&&x.window<Date.parse('2026-12-10T00:00Z')/1000);
const curr=read('wallet-audit.json').rows;
const spot=new Map(read('spot/audit-1s.json').closes);
const markets=new Map(read('markets.json').map(m=>[m.start,m]));
const small=x=>x.role==='taker'&&Math.abs(x.price*x.qty-5)<=.01&&Math.abs(x.qty-50)>1e-5;
const cap=x=>x.price<=.460001&&!small(x);
function summary(a){
 const windows=Object.values(Object.groupBy(a.filter(x=>x.side==='BUY'),x=>x.window));
 const p={fills:a.length,windows:windows.length,maker:0,taker50:0,bothFullMaker:0,partialsWithMaker:0,partialSame:0,near50:0,withinOneSecond:0,
 smallMarkets:0,afterBase:0,firstOpposite:0,firstSame:0,noPrior:0,smallFills:0};
 const added=[],examples=[];
 for(const arr of windows){
   const g=arr.toSorted((a,b)=>a.ts-b.ts);
   const mk=g.filter(x=>x.role==='maker'&&Math.abs(x.price-.46)<1e-6);
   const full=g.filter(x=>x.role==='taker'&&Math.abs(x.qty-50)<=1e-5&&cap(x));
   const part=g.filter(x=>x.role==='taker'&&x.qty<49.95&&cap(x));
   const smalls=g.filter(small);
   if(mk.length)p.maker++;
   if(full.length)p.taker50++;
   if(mk.length&&full.length)p.bothFullMaker++;
   if(mk.length&&part.length){
     p.partialsWithMaker++;
     const fill=[...mk,...part],same=new Set(fill.map(x=>x.outcome)).size===1;
     const qty=fill.reduce((s,x)=>s+x.qty,0);
     if(same)p.partialSame++;
     if(same&&Math.abs(qty-50)<=.051)p.near50++;
     if(same&&Math.abs(mk[0].ts-part[0].ts)<=1)p.withinOneSecond++;
     examples.push({start:g[0].window,qty,same,maker:mk.reduce((s,x)=>s+x.qty,0),taker:part.reduce((s,x)=>s+x.qty,0),delta:mk[0].ts-part[0].ts});
   }
   if(!smalls.length)continue;
   p.smallMarkets++;p.smallFills+=smalls.length;
   const base=g.filter(x=>cap(x)&&x.ts<smalls[0].ts);
   if(!base.length){p.noPrior++;continue}
   p.afterBase++;
   const same=base[0].outcome===smalls[0].outcome;
   if(same)p.firstSame++;else p.firstOpposite++;
   const m=markets.get(g[0].window);
   if(!m||![0,1].includes(m.winner)||!g.every(x=>Number.isFinite(x.net)))continue;
   const calc=xs=>{
     let q=[0,0],cost=0;
     for(const x of xs){q[x.outcome==='Up'?0:1]+=x.qty;cost+=x.net}
     return {risk:Math.max(0,cost-Math.min(...q)),pnl:q[m.winner]-cost};
   };
   const before=calc(base),after=calc([...base,smalls[0]]);
   added.push({same,start:g[0].window,risk:after.risk-before.risk,increment:after.pnl-before.pnl});
 }
 for(const v of [true,false]){
   const rows=added.filter(x=>x.same===v);
   p[v?'sameFirst':'oppositeFirst']={n:rows.length,reducedRisk:rows.filter(x=>x.risk<0).length,
     increasedRisk:rows.filter(x=>x.risk>0).length,increment:rows.reduce((s,x)=>s+x.increment,0)};
 }
 return {p,examples,added};
}
const result={nov23_dec09:summary(prev),dec11:summary(curr)};
for(const c of ['50 shares','5 USD']){
 const a=curr.filter(x=>x.role==='taker'&&x.sizeClass===c);
 result[c]=[0,1,2,5,10].map(shift=>{
   const moves=a.map(x=>1e4*(spot.get(x.ts-1-shift)/spot.get(x.ts-4-shift)-1)*(x.outcome==='Up'?1:-1));
   return {shift,n:moves.filter(Number.isFinite).length,same:moves.filter(x=>x>0).length,above2bp:moves.filter(x=>x>=2).length};
 });
}
fs.writeFileSync(ARCHIVE+'/paired-profile.json',JSON.stringify(result,null,2));
console.log(result.nov23_dec09.p,result.dec11.p,result['50 shares'],result['5 USD']);
