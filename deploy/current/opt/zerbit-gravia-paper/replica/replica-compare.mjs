// Run manually on the VPS. The wallet data never enters the decision loop.
import {DatabaseSync} from 'node:sqlite';
import {stats} from './paired-core.mjs';
function read(service,key){
 const db=new DatabaseSync('/var/lib/zerbit-'+service+'/paper.sqlite',{readOnly:true});
 const state=JSON.parse(db.prepare('SELECT data FROM meta WHERE id=1').get().data);
 const rows=db.prepare('SELECT data FROM samples').all().map(r=>JSON.parse(r.data)).filter(r=>r[key]?.fill).sort((a,b)=>a.at-b.at).map(r=>({...r,trade:r[key]}));
 db.close();return {state,rows};
}
const v=read('latency-v3',175),r=read('replica','trade');
const from=Math.ceil(Math.max(v.state.started,r.state.started)/300000)*300;
const end=Math.floor(Math.min(Date.now(),v.state.ends,r.state.ends)/300000)*300;
const targets=[],seen=new Set();
if(end<=from){console.log('Waiting for first full window',new Date(from*1000));process.exit(0)}
let cursor;
do{
 const q=new URLSearchParams({user:'0xfffac3b4d2db94d7c61a67bef8ac6542d48becfe',start:from,end:end-1,limit:500,type:'TRADE',sort_direction:'ASC'});
 if(cursor)q.set('cursor',cursor);
 const resp=await fetch('https://data-api.polymarket.com/v2/activity?'+q,{signal:AbortSignal.timeout(10000)});
 if(!resp.ok)throw Error('wallet HTTP '+resp.status);
 const a=await resp.json();
 for(const x of a.data){
   if(!/^btc-updown-5m-\d+$/.test(x.slug)||x.side!=='BUY')continue;
   const start=+x.slug.split('-').at(-1);
   if(start<from||start>=end)continue;
   const big=Math.abs(x.size-50)<=.00001||Math.abs(x.price*x.size-5)>.01;
   if(big&&(x.price>.460001||seen.has(start)))continue;
   if(big)seen.add(start);
   targets.push({start,side:x.outcome==='Up'?0:1,big,t:x.timestamp});
 }
 cursor=a.pagination.next_cursor;
}while(cursor);
function result({rows}){
 const subset=rows.filter(x=>x.start>=from&&x.start<end),used=new Set();
 for(const x of subset){
  const t=Math.floor((x.trade.takerQty===0&&x.trade.prints?.length?x.trade.prints[0].t:x.trade.at)/1000);
  const match=targets.filter(y=>!used.has(y)&&x.start===y.start&&x.side===y.side&&!!x.order.shares===y.big&&Math.abs(t-y.t)<=3).sort((a,b)=>Math.abs(a.t-t)-Math.abs(b.t-t))[0];
  if(match)used.add(match);
 }
 const s=stats(subset,'trade');
 return {...s,settledBalance:4114+s.realized,matches:used.size,precision:s.fills?used.size/s.fills:null,recall:targets.length?used.size/targets.length:null};
}
console.log(JSON.stringify({from,end,targets:targets.length,V3combined:result(v),Replica:result(r)},null,2));
