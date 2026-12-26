import {Books as Old} from './feed-before.mjs';
import {Books as New} from './paired-feed.mjs';
import assert from 'node:assert/strict';
const slug='btc-updown-5m-'+Math.floor(Date.now()/300000)*300;
const m=(await (await fetch('https://gamma-api.polymarket.com/events/slug/'+slug)).json()).markets[0];
const meta={condition:m.conditionId,tokens:m.positionIds??JSON.parse(m.clobTokenIds)},a=[];
const ws=new WebSocket('wss://ws-subscriptions-clob.polymarket.com/ws/market');
ws.onopen=()=>ws.send(JSON.stringify({type:'market',assets_ids:meta.tokens,custom_feature_enabled:true}));
ws.onmessage=e=>{if(e.data==='PONG')return; const x=JSON.parse(e.data);for(const r of Array.isArray(x)?x:[x])if(['price_change','book'].includes(r.event_type))a.push([r,Date.now()])};
const ping=setInterval(()=>ws.send('PING'),8000);
await new Promise(r=>setTimeout(r,14000));ws.close();clearInterval(ping);
const x=new Old(meta),y=new New(meta);
for(const [r,t] of a){
 x.read(r,t);y.read(r,t);
 assert.equal(x.ready(t),y.ready(t));
 for(const i of [0,1])for(const k of ['bid','ask'])assert.equal(x.books[i]?.[k],y.books[i]?.[k]);
}
assert(a.length>50);assert.deepEqual(x.books,y.books);
function bench(C){const b=new C(meta),t0=performance.now();for(const [r,t] of a)b.read(r,t);return performance.now()-t0}
const o=[],n=[];
for(let i=0;i<15;i++){if(i%2){o.push(bench(Old));n.push(bench(New))}else{n.push(bench(New));o.push(bench(Old))}}
const median=a=>a.sort((x,y)=>x-y)[7];
console.log(JSON.stringify({frames:a.length,oldMs:median(o),newMs:median(n),speed:median(o)/median(n)}));
