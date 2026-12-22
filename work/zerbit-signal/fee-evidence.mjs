// Offline check against matched public BUY takers and debited USDC.
// Report aggregates only. Discard ambiguous transaction matches.
import fs from 'node:fs';
import {takerRate} from './fees.mjs';

const root='work/zerbit-history/';
const get=name=>JSON.parse(fs.readFileSync(root+name));
const evidence=[];
const key=r=>[r.transaction_hash,r.token_id,r.side].join('/');
for(const name of fs.readdirSync(root).filter(n=>/^taker-\d+-\d+\.json$/.test(n))){
 const activity=Object.groupBy(get(name.replace('taker-','activity-')),key);
 for(const rows of Object.values(Object.groupBy(get(name),key))){
  const [r]=rows,matched=activity[key(r)];
  const window=Number(r.slug?.split('-').at(-1));
  if(rows.length!==1||matched?.length!==1||!r.slug.startsWith('btc-updown-5m-')||
    r.side!=='BUY'||window<1785542400||window>=1796947200)continue;
  const [a]=matched,p=Number(r.price),q=Number(r.size);
  if(a.type!=='TRADE'||Math.abs(a.size-q)>1e-6||!(p>=.05&&p<=.95&&q>=5))continue;
  const rate=+((a.usdc_size-p*q)/(q*p*(1-p))).toFixed(4);
  evidence.push({window,ts:r.timestamp,rate,expected:takerRate(window)});
 }
}
for(const [group,rows] of Object.entries(Object.groupBy(evidence,r=>r.window<1795219200?'before':r.window===1795219200?'transition':'after'))){
 console.log(group,rows.length,'rates',Object.fromEntries(Object.entries(Object.groupBy(rows,r=>r.rate)).map(([r,v])=>[r,v.length])),
             'mismatches',rows.filter(r=>r.rate!==r.expected).length);
 if(group==='transition')console.log(rows.sort((a,b)=>a.ts-b.ts).map(x=>[new Date(x.ts*1000).toISOString(),x.rate]));
}
