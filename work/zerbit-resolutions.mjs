import fs from 'node:fs/promises';
import assert from 'node:assert/strict';

const root='work/zerbit-history';
const start=Date.parse('2026-11-02T00:00:00+03:00')/1000;
const all=JSON.parse(await fs.readFile(`${root}/normalized-5m.json`));
const trades=all.filter(t=>t.ts>=start);
assert(trades.every(t=>t.side==='BUY'));
const rows=JSON.parse(await fs.readFile('work/month-resolutions.json'));
const resolved=new Map(rows.map(r=>[r.condition_id,r]));
const ids=[...new Set(trades.map(t=>t.condition))];
const todo=ids.filter(id=>!resolved.has(id));
let next=0;
async function get(batch) {
  const url=`https://data-api.polymarket.com/v2/resolutions?condition=${batch.join(',')}`;
  for(let n=0;;n++) {
    try {
      const r=await fetch(url,{signal:AbortSignal.timeout(16000)});
      if(!r.ok) throw Error(`resolution ${r.status}: ${await r.text()}`);
      return (await r.json()).data;
    }catch(error){
      if(n===4) throw error;
      await new Promise(resolve=>setTimeout(resolve,500*2**n));
    }
  }
}
await Promise.all(Array.from({length:4},async()=>{
  while(next<todo.length){
    const batch=todo.slice(next,next+20);
    next+=20;
    for(const r of await get(batch)) resolved.set(r.condition_id,r);
  }
}));
assert(ids.every(id=>resolved.get(id)?.status==='resolved'&&resolved.get(id).payouts?.length===2));
await fs.writeFile(`${root}/resolutions-current-regime.json`,JSON.stringify(ids.map(id=>resolved.get(id))));
console.log({start:new Date(start*1000).toISOString(), fills:trades.length,markets:ids.length,downloaded:todo.length});
