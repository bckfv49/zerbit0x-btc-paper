import assert from 'node:assert/strict';
import {Books} from './paired-feed.mjs';
import {Books as Baseline} from './feed-before.mjs';
import {marketFilters,summarize} from './shadow-rules.mjs';
import {features} from './shadow-oracle.mjs';
const m={tokens:['a','b'],condition:'c'},a=new Baseline(m),b=new Books(m);
let t=1000,seed=105;
const rnd=n=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%n};
function send(event){
 const msg={market:m.condition,timestamp:++t,...event};
 a.read(msg,t);b.read(msg,t);
 for(let i=0;i<2;i++){
  assert.equal(a.books[i]?.ask,b.books[i]?.ask);
  assert.equal(a.books[i]?.bid,b.books[i]?.bid);
 }
 assert.equal(a.ready(t),b.ready(t));
}
for(const asset_id of m.tokens)send({event_type:'book',asset_id,bids:[],asks:[]});
for(let i=0;i<5000;i++){
 const arr=[];
 for(let j=0;j<3;j++){
  const p=rnd(99)+1,q=rnd(3)?rnd(50)+1:0;
  arr.push({asset_id:'a',price:p/100,size:q,side:p<50?'BUY':'SELL'},
    {asset_id:'b',price:(100-p)/100,size:q,side:p<50?'SELL':'BUY'});
 }
 send({event_type:'price_change',price_changes:arr});
}
assert.deepEqual(a.books,b.books);
assert.deepEqual(marketFilters({bid:[[.44,8]],ask:[[.46,7]]}),{tight:true,bidHeavy:true});
assert.deepEqual(marketFilters({bid:[[.42,4]],ask:[[.46,7]]}),{tight:false,bidHeavy:false});
const row={start:9000,at:40000,side:0,0:{fill:{cost:5,qty:10}}};
const tape=new Map([[9000000,{p:45000,rx:9001000}],[9040000,{p:45001,rx:9040001}]]);
assert.deepEqual(features(tape,row,false),{});
row.at++;assert.equal(features(tape,row,false).agree,true);
console.log('PASS 30000 book deltas, spread and imbalance, no future TWAP');
