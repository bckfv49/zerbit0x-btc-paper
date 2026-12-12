import {summarize} from './shadow-rules.mjs';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const {bots,rows,utc}=JSON.parse(fs.readFileSync('report-snapshot.json'));
const a=[['Срез UTC','Группа','Вход','мс','Вариант','Исполнения','Свободно USD','Открыто по затратам USD','Баланс по затратам USD','Реализовано USD','Макс. просадка USD']];
function emit(n,l,t,v,r){
 const pnl=r.realized??r.realizedPnl, cash=r.available??r.virtualCash;
 a.push([utc,n,l,t,v,r.fills??r.filled,cash,4114+pnl-cash,4114+pnl,pnl,r.dd??r.maxRealizedDrawdown]);
}
for(const [k,d] of Object.entries(bots))if(d.filled!=null)emit(k,'',k.includes('latency-')?k.split('-').at(-1):'','база',d);
for(const [k,d] of Object.entries(bots['zerbit-paired-v2']))if(d?.fills!=null)emit('V2','5 USD',k.endsWith('750')?750:0,k,d);
const ref=bots['zerbit-latency-v3'].summary;
for(const [n,list] of [['V3',rows],['V3 только входы после 08:07 МСК',rows.filter(r=>r.at>=Date.parse('2026-12-12T05:07:00Z'))]]){
 const z=summarize(list);
 for(const [leg,r] of Object.entries(z))for(const [t,b] of Object.entries(r)){
  if(n==='V3')assert.deepEqual(b,ref[leg][t]);
  for(const [k,name] of Object.entries({base:'Обычная',tight:'Спред до 2 центов',bidHeavy:'Объём bid больше ask',stop50:'Стоп 50 USD',first:'Одна покупка',guarded:'Снижение риска'})){
   const v=k==='base'?b:b[k];
   if(v)emit(n,leg==='early'?'50 долей':'5 USD',t,name,v);
  }
  if(t==='175')console.log(n,leg,b.fills,b.realized,b.dd,b.tight.fills,b.bidHeavy.fills);
 }
}
console.log(utc,a.length);
fs.writeFileSync('../../outputs/BTC-VPS-12dec.csv','\ufeff'+a.map(r=>r.map(x=>typeof x==='number'?String(+x.toFixed(2)).replace('.',','):x).join(';')).join('\r\n'));
