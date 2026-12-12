import fs from 'node:fs';
import {createGunzip,gzipSync} from 'node:zlib';
import {createInterface} from 'node:readline';
import {ARCHIVE} from './market-input.mjs';
const date='2026-12-09', root=ARCHIVE+'/dec09', dest=root+'/unthinned';
fs.mkdirSync(dest,{recursive:true});
const all=new Map(JSON.parse(fs.readFileSync(ARCHIVE+'/markets.json')).filter(m=>new Date(m.start*1000).toISOString().startsWith(date)).map(m=>[m.start,{m,book:[[],[]],tops:[[],[]]}]));
for(const key of ['book','best_bid_ask']){
 const lines=createInterface({input:fs.createReadStream(root+'/BTC-5m-'+key+'-'+date+'.jsonl.gz').pipe(createGunzip()),crlfDelay:Infinity});
 let n=0;
 for await(const line of lines){
  if(!line)continue;
  const j=JSON.parse(line),s=Number(j.slug.split('-').at(-1)),a=all.get(s);if(!a)continue;
  const side=a.m.tokens.indexOf(j.asset_id),p=j.payload;
  if(side<0||p.market!==a.m.condition)continue;
  const t=Math.max(j.event_ts_ms,j.recv_ms)-s*1000,te=j.event_ts_ms-s*1000;
  if(!Number.isFinite(t)||t<0||t>=300000)continue;
  n++;
  if(key!=='book'){a.tops[side].push([t,+p.best_bid,+p.best_ask,te]);continue}
  const levels=p.asks.map(r=>[+r.price,+r.size]).filter(([pr,q])=>pr>0&&pr<1&&q>0).sort((a,b)=>a[0]-b[0]);
  let qty=0,gross=0,keep=0;
  for(const [pr,q] of levels){qty+=q;gross+=pr*q;keep++;if(qty>=50&&gross>=5)break}
  const bid=Math.max(0,...p.bids.filter(r=>+r.size>0).map(r=>+r.price));
  a.book[side].push([t,bid,0,levels.slice(0,keep),te]);
 }
 console.log(key,n);
}
for(const [s,a] of all){
 for(const q of [...a.book,...a.tops])q.sort((x,y)=>x[0]-y[0]);
 fs.writeFileSync(dest+'/'+s+'.gz',gzipSync(JSON.stringify(a)));
}
console.log(all.size);
