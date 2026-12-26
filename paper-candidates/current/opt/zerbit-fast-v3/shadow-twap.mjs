// Offline TWAP join. Uses receive times, never changes the live sample DB.
import {DatabaseSync} from 'node:sqlite';
import {gunzipSync} from 'node:zlib';
import fs from 'node:fs';
import {features} from './shadow-oracle.mjs';
import {summarize} from './shadow-rules.mjs';
import assert from 'node:assert/strict';
const [dbfile,...files]=process.argv.slice(2);
assert(dbfile&&files.length,'Expected paper.sqlite and timestamped BTC/USD TWAP-60 JSONL files');
const db=new DatabaseSync(dbfile,{readOnly:true});
const rows=db.prepare('SELECT data FROM samples').all().map(r=>JSON.parse(r.data)).sort((a,b)=>a.at-b.at);
db.close();
const oracle=new Map();
for(const f of files){
 const bytes=fs.readFileSync(f),lines=(f.endsWith('.gz')?gunzipSync(bytes):bytes).toString().trim().split(/\r?\n/);
 for(const l of lines){
  if(!l)continue;
  const r=JSON.parse(l);
  if(r.event&&r.event!=='price')continue;
  const t=r.feed_ts_ms??r.observed_at_ms,p=Number(r.p??r.price),rx=r.vpsMs??r.recv_ms;
  if(!Number.isSafeInteger(t)||!Number.isSafeInteger(rx)||t%1000!==0||!(p>0)||!Number.isFinite(p))continue;
  if(!oracle.has(t)||rx<oracle.get(t).rx)oracle.set(t,{p,rx:Math.max(t,rx)});
 }
}
for(const row of rows)row.model=features(oracle,{...row,at:row.at-row.start*1000},false);
const ready=rows.filter(r=>r.model.edge!==undefined);
if(!ready.length)throw Error('No matching TWAP with sufficient history. No performance inferred.');
console.log(JSON.stringify({reports:oracle.size,signals:rows.length,known:ready.length,
  sameCoverage:summarize(ready),edge:summarize(ready.filter(r=>r.model.edge)),
  direction:summarize(rows.filter(r=>r.model.agree))},null,2));
