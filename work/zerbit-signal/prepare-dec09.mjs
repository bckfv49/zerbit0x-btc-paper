import fs from 'node:fs';
import path from 'node:path';
import {createGunzip,gzipSync} from 'node:zlib';
import {createInterface} from 'node:readline';
import {ARCHIVE} from './market-input.mjs';
const root=path.join(ARCHIVE,'dec09');
const out=path.join(root,'compact');
fs.mkdirSync(out,{recursive:true});
const first=Date.parse('2026-12-09T00:00Z')/1000;
const all=new Map();
const rows=JSON.parse(fs.readFileSync(path.join(ARCHIVE,'markets.json'))).filter(m=>m.start>=first&&m.start<first+86400);
for(const m of rows)all.set(m.start,{meta:m,book:[[],[]],prints:[[],[]],walletTimes:{}});
const wallet=JSON.parse(fs.readFileSync('work/zerbit-history/normalized-5m.json')).filter(r=>r.window>=first&&r.window<first+86400);
const hashes=new Set(wallet.map(t=>t.tx));
const read=async (name,fn)=>{
  const lines=createInterface({input:fs.createReadStream(path.join(root,name)).pipe(createGunzip()),crlfDelay:Infinity});
  let total=0;
  for await(const line of lines){if(!line)continue;fn(JSON.parse(line));total++;}
  return total;
};
const books=await read('BTC-5m-book-2026-12-09.jsonl.gz',j=>{
  const s=Number(j.slug.split('-').at(-1));
  const market=all.get(s);
  if(!market)return;
  const side=market.meta.tokens.indexOf(j.asset_id);
  if(side<0)return;
  const t=Math.max(j.event_ts_ms,j.recv_ms)-s*1000;
  if(t<0||t>=300000)return;
  const levels=j.payload.asks.map(a=>[+a.price,+a.size]).filter(a=>a[0]>0&&a[0]<1&&a[1]>0).sort((a,b)=>a[0]-b[0]);
  let qty=0,gross=0,keep=0;
  for(const [p,q] of levels){qty+=q;gross+=q*p;keep++;if(qty>=50&&gross>=5)break;}
  let bid=null,quantity=0;
  for(const a of j.payload.bids) if(+a.price>(bid??0)&&+a.size>0){bid=+a.price;quantity=+a.size;}
  const stream=market.book[side],row=[t,bid,quantity,levels.slice(0,keep)];
  // Keep the last snapshot in each 250 ms bucket, with its causal receive timestamp unchanged.
  if(stream.length&&Math.floor(stream.at(-1)[0]/250)===Math.floor(t/250))stream[stream.length-1]=row;
  else stream.push(row);
});
const prints=await read('BTC-5m-last_trade_price-2026-12-09.jsonl.gz',j=>{
  const s=Number(j.slug.split('-').at(-1));
  const market=all.get(s);
  if(!market)return;
  const side=market.meta.tokens.indexOf(j.asset_id);
  if(side<0)return;
  const p=j.payload,tx=p.transaction_hash;
  const t=Math.max(j.event_ts_ms,j.recv_ms)-s*1000;
  if(t<0||t>=300000)return;
  if(hashes.has(tx))market.walletTimes[tx]=Math.min(market.walletTimes[tx]??Infinity,t);
  // Only direct aggressive SELL prints below the resting BUY price can fill our virtual maker order.
  if(p.side==='SELL'&&+p.price<.46&&+p.price>0&&+p.size>0)market.prints[side].push([t,+p.price,+p.size]);
});
for(const [start,m] of all){
  for(const a of [...m.book,...m.prints])a.sort((x,y)=>x[0]-y[0]);
  fs.writeFileSync(path.join(out,`${start}.json.gz`),gzipSync(JSON.stringify(m)));
}
console.log({officialMarkets:all.size,books,prints,matchedWalletKeys:[...all.values()].reduce((s,m)=>s+Object.keys(m.walletTimes).length,0)});
