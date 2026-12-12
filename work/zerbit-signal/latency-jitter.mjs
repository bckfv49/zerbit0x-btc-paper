import fs from 'node:fs';
import {ARCHIVE} from './market-input.mjs';
import {rawReplay,measures} from './latency-grid.mjs';
import {load,features} from './latency-twap.mjs';
import {budget} from './shadow-rules.mjs';
import {stats} from './paired-core.mjs';
const a=JSON.parse(fs.readFileSync(ARCHIVE+'/latency-v2-sample.json'));
const {records}=load(['12-09']);
let seed=20261212;
function lag(){
 seed=(Math.imul(seed,1664525)+1013904223)>>>0;
 return a[Math.floor(seed*a.length/4294967296)].spotLag;
}
const unique=new Map();
const result=[];
for(let i=0;i<200;i++){
 const rows=rawReplay(lag);
 for(const row of rows){
   row.at+=row.start*1000;
   const key=row.at;
   if(!unique.has(key)){
    const rel={...row,at:row.at-row.start*1000};
    unique.set(key,[features(records,rel,false),features(records,rel,true)]);
   }
   [row.oracle,row.fast]=unique.get(key);
 }
 for(const leg of ['big','small']){
  const g=rows.filter(x=>!!x.order.shares===(leg==='big'));
  for(const ms of [150,175,250,750]){
   const variants={base:g,known:g.filter(x=>x.oracle.edge!==undefined),twap:g.filter(x=>x.oracle.edge),agree:g.filter(x=>x.oracle.agree),fast:g.filter(x=>x.fast.edge),stop:budget(g,ms)};
   const r={i,leg,ms};
   for(const [k,v] of Object.entries(variants)){
     const f=stats(v,ms);
     r[k]={pnl:f.realized,dd:f.dd,fills:f.fills};
   }
   result.push(r);
  }
 }
}
const summary=[];
for(const leg of ['big','small'])for(const ms of [150,175,250,750]){
 const g=result.filter(x=>x.leg===leg&&x.ms===ms);
 const pct=fn=>{const x=g.map(fn).sort((a,b)=>a-b);return [.1,.5,.9].map(p=>+x[Math.ceil(p*x.length)-1].toFixed(2))};
 const v={leg,ms};
 for(const k of ['base','known','twap','agree','fast','stop'])v[k]={pnl:pct(x=>x[k].pnl),dd:pct(x=>x[k].dd),n:pct(x=>x[k].fills)};
 v.delta=pct(x=>x.twap.pnl-x.known.pnl);v.faster=pct(x=>x.fast.pnl-x.twap.pnl);
 if(ms===175)console.log(JSON.stringify(v));
 summary.push(v);
}
fs.writeFileSync(ARCHIVE+'/latency-jitter.json',JSON.stringify({seed:20261212,summary,result}));
