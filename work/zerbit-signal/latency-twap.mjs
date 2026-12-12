import fs from 'node:fs';
import {homedir} from 'node:os';
import {gunzipSync} from 'node:zlib';
import {ARCHIVE} from './market-input.mjs';
import {stats,firstOnly,guarded} from './paired-core.mjs';
import {normcdf} from './strategy.mjs';
import assert from 'node:assert/strict';
const {lags}=JSON.parse(fs.readFileSync(ARCHIVE+'/latency-grid.json'));
const read=name=>JSON.parse(fs.readFileSync(ARCHIVE+'/'+name+'.json'));
const legacy=read('latency-original-trades'),full=read('latency-full-trades'),markets=read('markets');
const date=s=>new Date(s*1000).toISOString().slice(5,10);
function load(days){
 const records=new Map(),delays=[];
 function put(t,p,r){
  if(!(t>0&&p>0&&r>0))return;
  const rx=Math.max(t,r);
  if(records.has(t)&&records.get(t).rx<=rx)return;
  records.set(t,{p,rx});delays.push(rx-t);
 }
 for(const d of days){
  if(d==='12-09'){
   for(const line of gunzipSync(fs.readFileSync(ARCHIVE+'/dec09/BTCUSD-twap60s-prices-2026-12-09.csv.gz')).toString().trim().split(/\r?\n/).slice(1)){
    const [ts,p,,,recv]=line.split(',');put(+ts,+p,+recv);
   }
  }else if(d.startsWith('11')){
   const file=homedir()+'/Downloads/btc-twap60-2026-'+d+'.jsonl.gz';
   for(const line of gunzipSync(fs.readFileSync(file)).toString().trim().split(/\r?\n/)){
    const v=JSON.parse(line);put(v.feed_ts_ms,Number(v.p),v.recv_ms);
   }
  }else{
   for(const line of fs.readFileSync(ARCHIVE+'/aug/2026-'+d+'-BTCUSD.csv','utf8').trim().split(/\r?\n/)){
    const [t,r,p]=line.split(',');put(+t,Number(p)/1e18,+r);
   }
  }
 }
 delays.sort((a,b)=>a-b);
 let matched=0,checked=0;
 for(const m of markets.filter(m=>days.includes(date(m.start)))){
  const a=records.get(m.start*1000),z=records.get((m.start+300)*1000);
  if(!a||!z)continue;
  checked++;if((z.p>=a.p?0:1)===m.winner)matched++;
 }
 return {records,coverage:{data:records.size,lag50:delays[Math.floor(delays.length/2)],lag95:delays[Math.floor(delays.length*.95)],matched,checked}};
}
import {features} from './shadow-oracle.mjs';
const fmt=(rows,t)=>{
 const s=stats(rows,t);
 return {signals:rows.length,n:s.fills,pnl:s.realized,balance:s.available,dd:s.dd,missing:rows.filter(r=>r[t].reason==='no_fresh_book').length};
};
export {load,features};
if(process.argv[1]?.endsWith('latency-twap.mjs')){
const result={};
for(const [period,dates] of Object.entries({nov:['11-17','11-18','11-19'],aug:Array.from({length:7},(_,i)=>'08-'+(15+i)),dec:['12-09']})){
 const {records,coverage}=load(dates);
 console.log(period,coverage);
 for(const [name,source] of Object.entries(period==='dec'?{original09:legacy,full09:full,...Object.fromEntries([190,210,213,250].map(ms=>['full09_'+ms,read('latency-full'+ms+'-trades')]))}:{[period]:legacy,[period+'213']:read('latency-'+period+'213-trades')})){
  const a=result[name]={coverage};
  for(const [leg,rows] of Object.entries({big:source.filter(x=>x.order.shares&&dates.includes(date(x.start))),small:source.filter(x=>x.order.dollars&&dates.includes(date(x.start)))})){
   const r=a[leg]={};
   for(const x of rows){x.observed=features(records,x,false);x.fast=features(records,x,true)}
   for(const t of lags){
    const v=r[t]={base:fmt(rows,t)};
    for(const mode of ['observed','fast'])for(const kind of ['agree','edge']){
      const subset=rows.filter(x=>x[mode][kind]);
      v[mode+kind]=fmt(subset,t);
      v[mode+kind].unknown=rows.filter(x=>x[mode][kind]===undefined).length;
      v[mode+kind].baseKnown=fmt(rows.filter(x=>x[mode][kind]!==undefined),t);
      if(leg==='small'){
        v[mode+kind].guarded=fmt(guarded(subset,t),t);
        v[mode+kind].single=fmt(firstOnly(subset,t),t);
      }
    }
   }
  }
 }
}
fs.writeFileSync(ARCHIVE+'/latency-twap.json',JSON.stringify(result,(k,v)=>typeof v==='number'?+v.toFixed(5):v,2));
}

