import fs from 'node:fs';
import {gunzipSync} from 'node:zlib';
import assert from 'node:assert/strict';
import {ARCHIVE,loadSpot,pairAt,lastIndex,inputMarket} from './market-input.mjs';
import {probe,intent,qualify,stats,firstOnly,guarded,cash} from './paired-core.mjs';
const lags=[0,50,100,150,160,165,170,175,180,190,200,225,250,500,750],markets=JSON.parse(fs.readFileSync(ARCHIVE+'/markets.json'));
const day=s=>new Date(s*1000).toISOString().slice(5,10);
const read=file=>JSON.parse(gunzipSync(fs.readFileSync(ARCHIVE+'/dec09/'+file)));
const dataFile=ARCHIVE+'/latency-grid.json';
const out={cash,lags,sets:{}};
const tested=[];
function levels(d,ms,side,raw){
 const pair=pairAt(d.book,ms,500);
 if(!pair)return null;
 if(raw){
  for(const [i,row] of pair.entries()){
   if(!(row[1]>0)||Math.abs(row[1]+pair[1-i][3][0][0]-1)>1e-7)return null;
   if(!d.tops)continue;
   if(ms-row[4]>500)return null;
   const q=d.tops[i],top=q[lastIndex(q,ms)];
   if(top&&top[0]>row[0]&&top[3]>=row[4]&&(row[1]!==top[1]||row[3][0][0]!==top[2]))return null;
  }
 }
 return {levels:pair[side][3],ts:pair[side][0]};
}
function rowAt(m,d,base,sec,side,order,move,raw){
 const at=sec*1000+base;
 const row={start:m.start,sec,side,order,move,at,rate:.05,payouts:m.winner?[0,1e6]:[1e6,0],settledMs:m.settledMs??(m.start+300)*1000};
 for(const ms of lags){
  const quote=levels(d,at+ms,side,raw);
  const x=probe(quote?.levels,order,.05,m.minShares);
  row[ms]={...x,ts:quote?.ts};
 }
 return row;
}
function oldReplay(){
 const originals=JSON.parse(fs.readFileSync(ARCHIVE+'/paired-trades.json'));
 const grouped=Object.groupBy(originals,x=>x.start),ans=[];
 for(const m of markets){
   const rows=grouped[m.start];if(!rows)continue;
   const d=day(m.start)==='12-09'?read('compact/'+m.start+'.json.gz'):inputMarket(m);
   for(const g of rows){
     const x=rowAt(m,d,0,g.sec,g.side,g.order,g.move,false);
     assert.deepEqual(x[0].fill,g.instant.fill);assert.deepEqual(x[750].fill,g.lag750.fill);
     ans.push(x);
   }
 }
 assert.equal(ans.length,originals.length);return ans;
}
const fullBooks=new Map();
function rawReplay(base,lo='12-09',hi=lo){
 const list=markets.filter(m=>day(m.start)>=lo&&day(m.start)<=hi);
 const first=list[0].start,{x}=loadSpot(first,list.at(-1).start+300),ans=[];
 for(const m of list){
  if(lo==='12-09'&&!fullBooks.has(m.start))fullBooks.set(m.start,read('unthinned/'+m.start+'.gz'));
  const d=lo==='12-09'?fullBooks.get(m.start):inputMarket(m);
  if(!d)continue;
  if(d.m)assert.equal(d.m.condition,m.condition);
  let did=false;const prior=[];
  for(let sec=15;sec<=255;sec++){
    const i=m.start-first+sec-1,move=1e4*(x[i]/x[i-3]-1),early=sec<150;
    if(!Number.isFinite(move)||Math.abs(move)<2||(early?did:!qualify(sec,move,prior)))continue;
    const side=move>0?0:1,offset=typeof base==='function'?base():base,book=levels(d,sec*1000+offset,side,true);
    if(!book)continue;
    const order=early?{shares:50,maxPrice:.46}:intent(book.levels);
    if(!order||!probe(book.levels,order,.05,m.minShares).fill)continue;
    const row=rowAt(m,d,offset,sec,side,order,move,true);
    if(early)did=true;else prior.push(sec);
    ans.push(row);
  }
 }
 return ans;
}
export function measures(rows,ms){
 const r=stats(rows,ms);
 assert(r.dd<cash-100);
 const missing=rows.filter(x=>x[ms].reason==='no_fresh_book').length;
 return {signals:rows.length,n:r.fills,missing,miss:rows.length-missing-r.fills,same:rows.filter(x=>x[ms].ts===x[0].ts).length,
  pnl:r.realized,balance:r.available,dd:r.dd,fees:r.fees,wins:r.wins};
}
function grid(rows){
 const common=rows.filter(x=>[50,100,150,250,500,750].every(t=>x[t].fill));
 const consistent=rows.filter(x=>[150,175,200,250].every(t=>x[t].reason!=='no_fresh_book'));
 return Object.fromEntries(lags.map(t=>[t,{...measures(rows,t),common:measures(common,t),consistent:measures(consistent,t),pairedAt0:measures(rows.filter(x=>x[t].fill),0)}]));
}
function record(name,rows){
 const big=rows.filter(x=>x.order.shares),small=rows.filter(x=>x.order.dollars);
 const result={big:grid(big),small:grid(small)};
 for(const t of lags){
  result.small[t].first=measures(firstOnly(small,t),t);
  result.small[t].guarded=measures(guarded(small,t),t);
 }
 out.sets[name]=result;
 console.log(name,big.length,small.length,JSON.stringify(lags.map(t=>[t,...[big,small].map(v=>Math.round(stats(v,t).realized))])));
}
export {rawReplay};
if(process.argv[1]?.endsWith('latency-grid.mjs')){
const legacy=oldReplay();
record('original09',legacy.filter(x=>day(x.start)==='12-09'));record('originalAll',legacy);
const raw=rawReplay(200);record('full09',raw);
for(const [name,lo,hi] of [['nov213','11-17','11-19'],['aug213','08-15','08-21']]){
 const b=rawReplay(213,lo,hi);record(name,b);
 fs.writeFileSync(ARCHIVE+'/latency-'+name+'-trades.json',JSON.stringify(b));
}
for(const ms of [190,210,213,250]){
 const extra=rawReplay(ms);record('full09_'+ms,extra);
 fs.writeFileSync(ARCHIVE+'/latency-full'+ms+'-trades.json',JSON.stringify(extra));
}
for(const [name,rows] of [['original',legacy],['full',raw]]){
 fs.writeFileSync(ARCHIVE+'/latency-'+name+'-trades.json',JSON.stringify(rows));
}
fs.writeFileSync(dataFile,JSON.stringify(out,(k,v)=>typeof v==='number'?+v.toFixed(5):v,2));
}

