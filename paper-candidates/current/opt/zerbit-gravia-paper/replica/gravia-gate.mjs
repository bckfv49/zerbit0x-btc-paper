import fs from 'node:fs';
import {features} from './shadow-oracle.mjs';
const path='/opt/zerbit-gravia-paper/feed/twap60.jsonl';
const reports=new Map();
let offset=0,partial='',inode;
let newest = 0;
let lastPrune=0;
function refresh(at) {
 try{
  const stat=fs.statSync(path);
  if(inode!==stat.ino||offset>stat.size){inode=stat.ino;offset=0;partial='';reports.clear();newest=0}
  if(stat.size>offset){
   const fd=fs.openSync(path,'r');
   try{
    if(stat.size-offset>4000000){offset=stat.size-4000000;partial=''}
    const buffer=Buffer.alloc(stat.size-offset);
    offset+=fs.readSync(fd,buffer,0,buffer.length,offset);
    const lines=(partial+buffer.toString()).split('\n');partial=lines.pop();
    for(const line of lines){
     let x;try{x=JSON.parse(line)}catch{continue}
     if(x.event!=='price'||x.feed_id!=='0x0002ee6757e8822c00d273bc340fc24c9cafe123a4ff2ea1dbdb31944bc7d95f')continue;
     const t=x.observed_at_ms,p=Number(x.price),rx=x.vpsMs;
     if(Number.isInteger(t)&&Number.isInteger(rx)&&p>0&&Number.isFinite(p)&&rx>=t&&!reports.has(t)){reports.set(t,{p,rx});newest=Math.max(newest,t)}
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
   latest: newest || null,
   ageMs: latest ? at - newest : null,
   lagMs: latest ? latest.rx - newest : null,
   anchorReady: reports.has(anchor) && reports.get(anchor).rx <= at
 };
}

export function oracleDecision(row, fill) {
 if (!refresh(row.at)) return 'oracle_unavailable';
 const anchor = reports.get(row.start * 1000);
 if (!anchor || anchor.rx > row.at) return 'oracle_missing_anchor';
 const result = features(reports, {...row, at: row.at - row.start * 1000, 0: {fill}}, false);
 if (result.age === undefined) return 'oracle_stale';
 row.twap = {ageMs:result.age, observations:result.observations, edge:result.ev};
 if (result.edge === undefined) return 'oracle_warmup';
 return result.edge ? 'pass' : 'below_edge';
}
