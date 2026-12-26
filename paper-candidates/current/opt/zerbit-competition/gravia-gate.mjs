import fs from 'node:fs';
import {Tape} from '../pulse-ab/tape.mjs'
import {applyCandle,applyTwap} from './tape-versions.mjs'
const tape=new Tape()
export function closeForGravia(end,price,at){
 if(applyCandle('zerbit-competition',tape,'ws',end,price,at)&&end%60000===0)tape.trim(at)
}
// Only backfill completed candles older than the live decision. Never use
// historical downloads to trigger an entry or overwrite live closes.
let loading=false,retry=0
export async function warmGravia(now){
 if(loading||now<retry)return
 const end=Math.floor(now/1000)*1000
 if(tape.newest>0&&tape.volatility(tape.newest))return
 loading=true;retry=now+30000
 try{
  const url='https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=1s&limit=480&endTime='+(end-1)
  const response=await fetch(url,{signal:AbortSignal.timeout(4500)})
  if(!response.ok)return
  const rows=await response.json(),at=Date.now()
  if(!Array.isArray(rows)||rows.length>480)return
  for(const z of rows){
   if(Array.isArray(z)&&z[6]+1===z[0]+1000&&z[6]<end&&z[6]>=end-480000)
    applyCandle('zerbit-competition',tape,'rest',z[6]+1,+z[4],at)
  }
 }catch{/* No signal is inferred when backfill fails. */}
 finally{loading=false}
}
const path='/opt/zerbit-competition/twap60.jsonl';
const reports=new Map();
let offset=0,partial='',inode;
let newest = 0;
let lastPrune=0;
function refresh(at) {
 try{
  const stat=fs.statSync(path);
  if(inode!==stat.ino||offset>stat.size){inode=stat.ino;offset=0;partial='';reports.clear();tape.resetOracle();newest=0}
  if(stat.size>offset){
   const fd=fs.openSync(path,'r');
   try{
    if(stat.size-offset>4000000){offset=stat.size-4000000;partial=''}
    const buffer=Buffer.alloc(stat.size-offset);
    offset+=fs.readSync(fd,buffer,0,buffer.length,offset);
    const readMs=Date.now()
    const lines=(partial+buffer.toString()).split('\n');partial=lines.pop();
    for(const line of lines){
     let x;try{x=JSON.parse(line)}catch{continue}
     if(x.event!=='price'||x.feed_id!=='0x0002ee6757e8822c00d273bc340fc24c9cafe123a4ff2ea1dbdb31944bc7d95f')continue;
     if(applyTwap('zerbit-competition',tape,x,at,readMs)){
      const t=x.observed_at_ms
      reports.set(t,{rx:x.vpsMs,at:tape.reports.get(t).at})
      newest=Math.max(newest,t)
     }
    }
   }finally{fs.closeSync(fd)}
  }

 } catch { return false; }
 if(at-lastPrune<60000)return true;
 lastPrune=at;
 for (const t of reports.keys()) {
   if (t < at - 7300000) reports.delete(t);
 }
 return true;
}

export function health(at) {
 const readable = refresh(at);
 const anchor = Math.floor(at / 300000) * 300000;
 const latest = reports.get(newest);
 return {
   readable,
   samples: reports.size,
   forecastReady: !!tape.volatility(tape.newest),
   spotAgeMs: tape.newest ? at-tape.newest : null,
   latest: newest || null,
   ageMs: latest ? at - newest : null,
   lagMs: latest ? latest.rx - newest : null,
   anchorReady: reports.has(anchor) && reports.get(anchor).at <= at
 };
}

export function oracleDecision(row, fill) {
 if (!refresh(row.at)) return 'oracle_unavailable';
 const anchor = reports.get(row.start * 1000);
 if (!anchor || anchor.at > row.at) return 'oracle_missing_anchor';
 return forecast(tape,row,fill)
}

export function forecast(source,row,fill){
 if(!(fill?.qty>0&&Number.isFinite(fill.cost)&&fill.cost>0&&[0,1].includes(row.side)))return 'oracle_invalid'
 const f=source.frame(row.start,row.at)
 if(f.hold)return 'oracle_'+f.hold
 if(!f.exact)return 'oracle_missing_anchor'
 const edge=(row.side===0?f.p:1-f.p)-fill.cost/fill.qty
 if(!Number.isFinite(edge))return 'oracle_invalid'
 row.twap={version:'projected-60s',ageMs:row.at-f.u,observations:300,edge,p:f.p,
   spot:f.spot,anchor:f.K,avg:f.avg,basis:f.basis,left:f.left}
 return edge>=.03?'pass':'below_edge'
}
