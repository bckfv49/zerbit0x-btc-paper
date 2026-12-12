import fs from 'node:fs';
import assert from 'node:assert/strict';
const snapshot=JSON.parse(fs.readFileSync('work/zerbit-signal/gravia-snapshot.json'));
const start=1797089700,end=Math.floor(snapshot.now/300)*300;
const url='https://data-api.polymarket.com/v2/';
const params='user=0xfffac3b4d2db94d7c61a67bef8ac6542d48becfe&start='+start+'&end='+(end-1)+'&limit=500';
async function get(path){
 const r=await fetch(url+path);assert(r.ok,r.status+' '+path);const j=await r.json();assert(!j.pagination?.has_more);return j.data;
}
const fills=await get('activity?'+params+'&type=TRADE&sort_direction=ASC');
const takers=await get('trades?'+params+'&taker_only=true');
let wallet=fills.filter(x=>/^btc-updown-5m-\d+$/.test(x.slug)).map(x=>{
 assert.equal(x.side,'BUY');
 const maker=!takers.some(t=>t.transaction_hash===x.transaction_hash&&t.token_id===x.token_id&&Math.abs(t.size-x.size)<1e-5);
 const fee=x.usdc_size-x.price*x.size;
 const expected=maker?0:.05*x.price*x.size*(1-x.price);
 if(Math.abs(fee-expected)>.0001)console.log('fees',x.timestamp,fee,expected);
 return {start:+x.slug.split('-').at(-1),condition:x.condition_id,t:x.timestamp,side:x.outcome_index,qty:x.size,cost:x.usdc_size,price:x.price,maker,big:maker||Math.abs(x.size*x.price-5)>.01||x.size===50};
}).filter(x=>x.start>=start&&x.start<end).sort((a,b)=>a.t-b.t);
const bots={};
for(const name of ['replica','latency-v3','gravia-replica','gravia-v3']){
 bots[name]=snapshot[name].filter(x=>x.start>=start&&x.start<end&&x.trade?.fill).map(x=>({...x,t:Math.floor((x.trade.takerQty===0?x.trade.prints[0].t:x.trade.at)/1000),qty:x.trade.fill.qty,cost:x.trade.fill.cost}));
}
const ids=[...new Set([...wallet,...Object.values(bots).flat()].map(x=>x.condition))],pays=new Map();
for(let i=0;i<ids.length;i+=20){
 for(const r of await get('resolutions?condition='+ids.slice(i,i+20).reverse().join(',')))if(r.status==='resolved')pays.set(r.condition_id,r.payouts);
}
console.log(start,end,ids.length,pays.size,fills.length,wallet.length,takers.length,wallet.filter(x=>x.maker).length);
for(let w=start;w<end;w+=300){
 const [e]=await (await fetch('https://gamma-api.polymarket.com/events?slug=btc-updown-5m-'+w)).json();
 const a=e.markets[0];
 console.log(w,a.closed,a.outcomePrices);
 if(!a.closed){
const data=await get("resolutions?condition="+[a.conditionId,ids.find(y=>y!==a.conditionId&&bots.replica.some(z=>z.condition===y&&z.start===w-300))].join(','));
const r=data.find(x=>x.condition_id===a.conditionId);assert(r.payouts&&r.status==='resolved');pays.set(a.conditionId,r.payouts);continue;}
 const pay=JSON.parse(a.outcomePrices).map(p=>Number(p)*1e6);
 if(pays.get(a.conditionId))assert.deepEqual(pays.get(a.conditionId),pay);
 pays.set(a.conditionId,pay);
}
let entries=[];
for(const [w,a] of Object.entries(Object.groupBy(wallet.filter(x=>x.big),x=>x.start))){
 const qty=a.reduce((s,x)=>s+x.qty,0);
 if(new Set(a.map(x=>x.side)).size>1||qty>50.00001||a.at(-1).t-a[0].t>3||a.some(x=>x.price>.460001))console.log('odd',w,a.map(x=>[x.side,x.t-x.start,x.qty,x.price]));
 entries.push({...a[0],qty});
}
entries.push(...wallet.filter(x=>!x.big));
console.log('entries',entries.length,'big',entries.filter(x=>x.big).length);
const sums=a=>a.reduce((s,x)=>s+x.pnl,0);
function pnl(name,rows){
 const by=new Map();
 let fees=0;
 for(const x of rows){
   const p=pays.get(x.condition);assert(p);
   if(x.payouts)assert.deepEqual(p,x.payouts);
   x.pnl=x.qty*p[x.side]/1e6-x.cost;
   fees+=x.trade?.fill.fee??(x.cost-x.price*x.qty);
   by.set(x.start,(by.get(x.start)??0)+x.pnl);
 }
 let high=4114,bal=4114,dd=0,pct=0;
 for(const [w,v] of [...by].sort((a,b)=>a[0]-b[0])){
  bal+=v;high=Math.max(high,bal);dd=Math.max(dd,high-bal);pct=Math.max(pct,100*(high-bal)/high);
 }
 console.log(name,{n:rows.length,markets:by.size,bal,pnl:bal-4114,dd,pct,fees,big:sums(rows.filter(x=>x.big)),small:sums(rows.filter(x=>!x.big)),wins:rows.filter(x=>x.pnl>0).length});
}
pnl('wallet',wallet);
for(const [name,rows] of Object.entries(bots)){
 pnl(name,rows);
 const used=new Set();
 for(const x of rows.sort((a,b)=>a.t-b.t)){
  const y=entries.filter(y=>!used.has(y)&&x.start===y.start&&x.side===y.side&&x.big===y.big&&Math.abs(x.t-y.t)<=3).sort((a,b)=>Math.abs(a.t-x.t)-Math.abs(b.t-x.t))[0];
  if(y){used.add(y);x.match=y.t}
 }
 console.log('matched',used.size,'big',rows.filter(x=>x.big&&x.match).length,'sameExact',rows.filter(x=>x.match&&Math.abs(x.match-x.t)<=1).length,'matchedPnl',sums(rows.filter(x=>x.match)),'otherPnl',sums(rows.filter(x=>!x.match)),'unsettled',rows.filter(x=>!x.payouts).length);
}
const fmt=t=>new Date((t+10800)*1000).toISOString().slice(11,19);
let csv=['source,window_MSK,execution_MSK,side,group,shares,cost_with_fees,pnl,matched_zerbit_MSK'];
for(const [name,rows] of Object.entries({zerbit0x:wallet,...bots}))for(const x of rows)csv.push([name,fmt(x.start),fmt(x.t),x.side?'Down':'Up',x.big?'50_shares':'5_USD',x.qty,x.cost,x.pnl.toFixed(6),x.match?fmt(x.match):''].join(','));
fs.writeFileSync('outputs/gravia-audit-'+end+'.csv',csv.join('\r\n'));

const m=new Map(snapshot.twap);
for(const [name,rows] of Object.entries(bots)){
 for(const x of rows){
 const get=t=>m.get(t)<=x.at;
 let o=Math.floor(x.at/1000)*1000;
 while(o>=x.at-4000&&!get(o))o-=1000;
 const h=(x.start+300)*1000-o;
 let n=0;
 for(let e=o-15000;e-h>=o-7200000;e-=Math.max(60000,h))if(get(e)&&get(e-h))n++;
 console.log(name,fmt(x.t),x.side?'Down':'Up',x.big?'big':'small',x.pnl.toFixed(2),n,get(1000*x.start),snapshot.rejects.find(z=>z.start===x.start&&z.sec===x.sec)?.reason??'-')
 }
 console.log(name,'win/loss',sums(rows.filter(x=>x.pnl>0)),sums(rows.filter(x=>x.pnl<0)))
}
console.log('ticks',snapshot.twap.length, snapshot.twap.at(-1)[0]-snapshot.twap[0][0])
