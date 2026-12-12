import {Books,candle} from './paired-feed.mjs';
import {probe,intent,qualify} from './paired-core.mjs';
const a={},t0=Date.now(),add=(k,x)=>{if(Number.isFinite(x))(a[k]??=[]).push(x)};
let ws,b,meta,s,opening=false,err=0,quoteAt=0,early=false,prior=[],lastTicker=0;
const arr=[];
async function link(){
 const start=Math.floor(Date.now()/300000)*300;
 if(s!==start){s=start;ws?.close();ws=b=meta=null;early=false;prior=[]}
 if(ws||opening)return;
 opening=true;
 try{
 const slug='btc-updown-5m-'+start;
 const e=await (await fetch('https://gamma-api.polymarket.com/events/slug/'+slug,{signal:AbortSignal.timeout(4000)})).json();
 if(s!==start)return;
 const m=e.markets.find(x=>x.slug===slug);
 meta={tokens:m.positionIds??JSON.parse(m.clobTokenIds),condition:m.conditionId,rate:m.feeSchedule.rate,min:+m.orderMinSize};
 b=new Books(meta);
 const w=ws=new WebSocket('wss://ws-subscriptions-clob.polymarket.com/ws/market');
 w.onopen=()=>{if(ws===w)w.send(JSON.stringify({type:'market',assets_ids:meta.tokens,custom_feature_enabled:true}))};
 w.onmessage=e=>{if(ws!==w||e.data==='PONG')return;
  const now=Date.now();try{const data=JSON.parse(e.data);for(const r of Array.isArray(data)?data:[data]){
   b.read(r,now);
   if(r.event_type==='price_change'&&now>=quoteAt+50){add('polyEventAge',now-(+r.timestamp));quoteAt=now}
  }}catch{w.close();if(ws===w)b=ws=null;err++}};
 w.onerror=w.onclose=()=>{if(ws===w){ws=b=null;err++}};
 }catch{err++}finally{opening=false}
}
setInterval(link,900);link();
setInterval(()=>{if(ws?.readyState===1)ws.send('PING')},8000);
let busy=false;
async function getTime(){
 if(busy)return;busy=true;
 try{const before=performance.now();const r=await fetch('https://clob.polymarket.com/time',{signal:AbortSignal.timeout(3000)});await r.text();if(r.ok)add('readRTT',performance.now()-before);else err++}
 catch{err++}finally{busy=false}
}
setInterval(getTime,2000);getTime();
const spot=new WebSocket('wss://stream.binance.com:443/ws/btcusdt@kline_1s');
spot.onerror=()=>err++;
spot.onmessage=e=>{
 const start=performance.now(),at=Date.now(),z=JSON.parse(e.data),k=z.k;if(!k?.x)return;
 const t=+k.T+1;
 add('candleToVPS',at-t);add('publish',z.E-t);add('eventToVPS',at-z.E);
 const move=candle(arr,k,at);
 if(!move||!b?.ready(at)||s!==Math.floor(at/300000)*300)return;
 const side=move.move>0?0:1,levels=b.levels(side,at),sec=t/1000-s;
 const price5=probe(levels,{dollars:5},meta.rate,meta.min);
 const order=sec<150?{shares:50,maxPrice:.46}:intent(levels);
 const full=order&&probe(levels,order,meta.rate,meta.min);
 const cpu=performance.now()-start;
 if(price5.fill){add('cpu',cpu);add('candleToFreshQuote',at-t+cpu);add('bookAgeAtQuote',b.age(at))}
 if(Math.abs(move.move)>=2&&full?.fill&&((sec>=15&&sec<150&&!early)||qualify(sec,move.move,prior))){
   if(sec<150)early=true;else prior.push(sec);
   add('eligible',at-t+cpu);
 }
};
const trades=new WebSocket('wss://stream.binance.com:443/ws/btcusdt@trade');
trades.onmessage=e=>{const t=Date.now();if(t-lastTicker<100)return;lastTicker=t;const j=JSON.parse(e.data);add('spotTradeAge',t-j.T)};
trades.onerror=()=>err++;
function summary(){
 const out={start:t0,end:Date.now(),err};
 for(const [k,v] of Object.entries(a)){const x=[...v].sort((a,b)=>a-b),q=f=>+x[Math.ceil(f*x.length)-1].toFixed(4);
 out[k]={n:x.length,p05:q(.05),p50:q(.5),p95:q(.95),p99:q(.99),max:q(1),late:x.filter(t=>t>500).length}}
 return out
}
setTimeout(()=>{console.log(JSON.stringify(summary()));process.exit(0)},225000);
