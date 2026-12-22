import {sweep} from './strategy.mjs';
import fs from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {ARCHIVE,inputMarket,loadSpot,pairAt,pairAfter,observedAt} from './market-input.mjs';
const read=n=>JSON.parse(fs.readFileSync(ARCHIVE+'/'+n));
const people=[...read('../zerbit-history/normalized-5m.json').filter(x=>x.window<1796860800),...read('wallet-dec12.json').rows];
const groups=Object.groupBy(people.filter(x=>x.side==='BUY'),x=>x.window);
const meta=read('markets.json').filter(m=>m.start>=1795392000&&m.start<1797053100);
const first=1795392000,{x}=loadSpot(first,1796947200);
const extra=new Map(read('spot/dec12-check.json').closes);
const price=t=>t>=1796947200?extra.get(t):x[t-first];
const parts=[[],[],[]];
for(const m of meta){
 const start=m.start,exact=start>=1796774400&&start<1796860800;
 const d=exact?JSON.parse(gunzipSync(fs.readFileSync(ARCHIVE+'/dec09/unthinned/'+start+'.gz'))):inputMarket(m);
 if(!d)continue;
 const observed=(groups[start]??[]).sort((a,b)=>a.ts-b.ts);
 const big=observed.filter(y=>y.sizeClass!=='5 USD'&&y.price<=.460001);
 const small=observed.filter(y=>y.sizeClass==='5 USD'&&y.role==='taker');
 const events=[];
 for(let s=10;s<=285;s++){
  const t=s*1000+200,book=pairAt(d.book,t,exact?500:3250);
  if(!book)continue;
  const p=price(start+s-1),moves=[1,2,3,4,5,6,8,10].map(n=>p-price(start+s-1-n));
  const q=pairAfter(d.book,t+175,exact?500:2500);
  events.push({s,moves,ask:book.map(r=>r[3][0][0]),execution:q&&{at:Math.floor(observedAt(q)/1000),
    big:q.map(r=>r[3][0][0]<=.46), // includes partial taker fills
    small:q.map(r=>sweep(r[3],{dollars:5,maxPrice:.90},m.fee)?.qty>=m.minShares)}});
 }
 parts[start<1796774400?0:exact?1:2].push({events,big:big.slice(0,1),small,start});
}
function score(set,kind,c){
 let tp=0,actual=0,generated=0,side=0,exact=0,empty=0;
 for(const m of set){
  const target=m[kind];actual+=target.length;
  const seen=new Set();let last=-99,posts=0,any=false;
  for(let i=0;i<m.events.length;i++){
   const e=m.events[i];
   if(e.s<c.lo||e.s>c.hi||posts>=9||e.s-last<c.cool)continue;
   const move=e.moves[c.index];
   if(!(Math.abs(move)>=c.usd))continue;
   const j=move>0?0:1;
   if(e.ask[j]>c.cap+1e-8)continue;
   last=e.s;posts++;
   // Do not infer queue fills from a later low ask.
   if(!e.execution?.[kind][j]){if(kind==='big')break;continue;}
   const fill=e.execution.at;
   generated++;any=true;
   const dir=j===0?'Up':'Down';
   if(target.some(r=>r.outcome===dir))side++;
   let best=4,id=-1;
   for(let z=0;z<target.length;z++){
     const dt=Math.abs(target[z].elapsed-fill);
     if(!seen.has(z)&&target[z].outcome===dir&&dt<best){best=dt;id=z}
   }
   if(id>=0){seen.add(id);tp++;if(best<=1)exact++}
   if(kind==='big'||posts>=9)break;
  }
  if(any&&!target.length)empty++;
 }
 return {windows:set.length,actual,generated,tp,within1:exact,sameSidePresent:side,empty,precision:tp/generated,recall:tp/actual,f1:2*tp/(generated+actual)};
}
const model={};
for(const kind of ['big','small']){
 const options=[];
 for(let index=0;index<8;index++)for(const usd of [4,6,8,10,12,15,18,20,22,25,30,35,40,50])for(const cap of kind==='big'?[.46,.48,.5,.52]:[.90])for(const cool of kind==='big'?[0]:[1,2,3,4,5,8,12]){
   const c={index,seconds:[1,2,3,4,5,6,8,10][index],usd,cap,cool,lo:kind==='big'?10:150,hi:kind==='big'?271:285};
   options.push({c,train:score(parts[0],kind,c)});
 }
 const matched=options.filter(v=>Math.abs(v.train.generated/v.train.actual-1)<=.1);if(matched.length)options.splice(0,options.length,...matched); options.sort((a,b)=>b.train.f1-a.train.f1);
 const {c,train}=options[0];
 model[kind]={c,train,dec9:score(parts[1],kind,c),dec10_11:score(parts[2],kind,c),runners:options.slice(1,4)};
 console.log(kind,c,train,model[kind].dec9,model[kind].dec10_11);
}
fs.writeFileSync(ARCHIVE+'/zerbit-fit-exploratory.json',JSON.stringify(model,null,2));

