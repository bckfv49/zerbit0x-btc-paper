import fs from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {marketFilters} from './shadow-rules.mjs';
import {stats} from './paired-core.mjs';
import {lastIndex} from './market-input.mjs';
const result={};
for(const feed of [190,200,210,213,250]){
 const rows=JSON.parse(fs.readFileSync('latency-full'+(feed===200?'':feed)+'-trades.json'));
 let last,d;
 for(const r of rows){
   if(last!==r.start){d=JSON.parse(gunzipSync(fs.readFileSync('dec09/unthinned/'+r.start+'.gz')));last=r.start}
   const levels=d.book.map(q=>q[lastIndex(q,r.at)]);
   const peer=levels[1-r.side][3][0];
   r.ask=levels[r.side][3];r.bid=[[1-peer[0],peer[1]]];
 }
 const output=result[feed]={};
 for(const leg of ['early','late']){
   const g=rows.filter(x=>!!x.order.shares===(leg==='early'));
   output[leg]={};
   for(const k of ['base','tight','bidHeavy']){
     const sub=g.filter(x=>k==='base'||marketFilters(x)[k]);
     output[leg][k]=Object.fromEntries([150,175,250,750].map(t=>[t,stats(sub,t)]));
   }
   console.log(feed,leg,...Object.values(output[leg]).map(x=>[x[175].fills,x[175].realized.toFixed(2),x[175].dd.toFixed(2)]));
 }
}
fs.writeFileSync('review-results.json',JSON.stringify(result,null,2));
