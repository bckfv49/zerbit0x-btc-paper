import fs from 'node:fs/promises';
import {takerRate,historicalMarket} from './fees.mjs';
import path from 'node:path';

const root=path.resolve('work/zerbit-signal');
const manifest=JSON.parse(await fs.readFile(path.join(root,'books-manifest.json'),'utf8'));
const starts=new Set(Object.values(manifest.days).flat().map(x=>x.start));
for(const name of (await fs.readdir(root)).filter(x=>/^books-manifest-\d{4}-\d{2}-\d{2}\.json$/.test(x))){
  const extra=JSON.parse(await fs.readFile(path.join(root,name),'utf8'));
  for(const entry of Object.values(extra.days).flat())starts.add(entry.start);
}
for(let s=Date.parse('2026-12-09T00:00Z')/1000;s<Date.parse('2026-12-10T00:00Z')/1000;s+=300) starts.add(s);
const ids=[...starts].sort((a,b)=>a-b);
const output=path.join(root,'markets.json');
const results=new Map();
try {for(const r of JSON.parse(await fs.readFile(output))) results.set(r.start,historicalMarket(r));}catch(e){if(e.code!=='ENOENT')throw e;}
const todo=ids.filter(s=>!results.has(s));
const batches=[];
for(let i=0;i<todo.length;i+=23) batches.push(todo.slice(i,i+23));
let index=0;
async function batch(starts) {
  const u=new URL('https://gamma-api.polymarket.com/events');
  u.searchParams.set('limit',String(starts.length));
  for(const s of starts)u.searchParams.append('slug',`btc-updown-5m-${s}`);
  for(let n=0;;n++) {
    try{
      const r=await fetch(u,{signal:AbortSignal.timeout(16000)});
      if(!r.ok)throw Error(`Gamma ${r.status}`);
      const j=await r.json();
      if(!Array.isArray(j))throw Error('Gamma returned an invalid response');
      return j;
    }catch(e){if(n===4)throw e;await new Promise(r=>setTimeout(r,500*2**n));}
  }
}
await Promise.all(Array.from({length:6},async()=>{
  while(index<batches.length){
    const b=batches[index++];
    for(const e of await batch(b)){
      const m=e.markets?.find(x=>x.slug===e.slug);
      const start=Number(e.slug?.split('-').at(-1));
      if(!m||!b.includes(start)||!m.closed)continue;
      const tokens=m.positionIds??JSON.parse(m.clobTokenIds);
      const labels=JSON.parse(m.outcomes),pays=JSON.parse(m.outcomePrices).map(Number);
      if(tokens.length!==2||labels.join(',')!=='Up,Down'||pays.length!==2||!pays.every(p=>p===0||p===1)||pays[0]+pays[1]!==1)continue;
      const close=Date.parse(m.closedTime?.replace(' ','T').replace('+00','+00:00'));
      if(!Number.isFinite(close)||close<start*1000+300000||!m.feeSchedule||m.feeSchedule.exponent!==1)continue;
      results.set(start,{start,condition:m.conditionId,tokens,winner:pays[0]===1?0:1,settledMs:close,fee:takerRate(start),
        feeExponent:m.feeSchedule.exponent,minShares:m.orderMinSize,tick:m.orderPriceMinTickSize,priceToBeat:e.eventMetadata?.priceToBeat??null});
    }
  }
}));
await fs.writeFile(output,JSON.stringify([...results.values()].sort((a,b)=>a.start-b.start)));
console.log({wanted:ids.length,stored:results.size,missing:ids.length-results.size,rates:[...results.values()].reduce((o,m)=>(o[m.fee]=(o[m.fee]??0)+1,o),{})});
