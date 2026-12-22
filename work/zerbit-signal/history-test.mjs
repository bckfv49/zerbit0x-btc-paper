import assert from 'node:assert/strict';
import fs from 'node:fs';
import {takerRate,historicalMarket} from './fees.mjs';
import {pairAfter,pairAt,observedAt,ARCHIVE,readMarkets} from './market-input.mjs';
import {probe} from './paired-core.mjs';

assert.equal(takerRate(1795219199),.07);
assert.equal(takerRate(1795219200),.05);
assert.throws(()=>takerRate(1795219200000));
const raw=Object.freeze({start:1795218900,fee:.01,feeExponent:1});
assert.equal(historicalMarket(raw).fee,.07);assert.equal(raw.fee,.01);
const row=(t,p=.45,n=20)=>[t,.4,5,[[p,n]]];
const book=[[row(900),row(1175,.48),row(1250)],[row(950),row(1180),row(1250)]];
assert.equal(pairAt(book,1000)[0][0],900);
assert.equal(pairAfter(book,1175)[0][0],1175);
assert.equal(observedAt(pairAfter(book,1175)),1180);
assert.equal(pairAfter(book,1176)[0][0],1250);
assert.equal(pairAfter(book,1251),null);
assert.equal(pairAfter([[],book[1]],1175),null);
for(const invalid of [row(1180,.39),row(1180,.45,0),[1180,.44,0,[]],row(3676)]){
 assert.equal(pairAfter([[invalid,row(3800)],book[1]],1175),null);
}
assert.equal(pairAfter([[row(3675)],book[1]],1175)[0][0],3675);
assert.equal(pairAfter([[row(300000)],[row(299999)]],299999),null);
assert.equal(pairAfter([[[...row(1200),1100]],book[1]],1175),null);
const order={shares:20,maxPrice:.46};
assert.equal(probe(pairAfter(book,1175)[0][3],order,.07,5).reason,'cap_or_depth');
assert.equal(probe([[.45,19]],order,.07,5).reason,'cap_or_depth');
assert.equal(probe([[.45,20]],order,.07,5).fill.fee,.3465);
assert.equal(probe([[.45,10],[.46,10]],order,.07,5).fill.fee,.34713);
if(process.argv.includes('--archive')){
 const markets=readMarkets();
 const old=JSON.parse(fs.readFileSync(ARCHIVE+'/markets.json'));
 assert.equal(markets.length,old.length);
 console.log('metadata',markets.length,'corrected',markets.filter((r,i)=>r.fee!==old[i].fee).length);
 const {rawReplay,measures}=await import('./latency-grid.mjs');
 for(const [name,lo,hi] of [['nov213','11-17','11-19'],['aug213','08-15','08-21'],['full213','12-09','12-09']]){
  const rows=rawReplay(213,lo,hi);
  for(const row of rows){
   assert.equal(row.rate,takerRate(row.start));
   if(row[175].fill)assert(row[175].ts>=row.at+175&&row[175].ts>row[0].ts);
  }
  for(const key of ['shares','dollars'])console.log(name,key,measures(rows.filter(r=>r.order[key]),175));
 }
}
console.log('BTC historical fees, execution, depth and rejected fills verified');
