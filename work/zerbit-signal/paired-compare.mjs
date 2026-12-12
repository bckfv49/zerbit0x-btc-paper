import fs from 'node:fs';
import {guarded,stats,firstOnly} from './paired-core.mjs';
import {ARCHIVE} from './market-input.mjs';
const date=r=>new Date(1000*r.start).toISOString().slice(5,10);
const results=[];
for(const lag of [0,200]){
 const suffix=lag?'-200-500':'';
 const journal=JSON.parse(fs.readFileSync(ARCHIVE+'/paired-trades'+suffix+'.json')).filter(x=>x.order.dollars);
 const groups=Object.groupBy(journal,date);
 for(const [d,rows] of Object.entries({...groups,all:journal})){
  for(const key of ['instant','lag750']){
    const first=firstOnly(rows,key);
    const g=guarded(rows,key);
    const base=stats(rows,key),limited=stats(g,key),single=stats(first,key);
    const rejected=rows.filter(r=>r[key].fill&&!g.includes(r));
    results.push({lag,d,key,n:rows.length,missing:rows.filter(x=>x[key].reason==='no_fresh_book').length,
      base,limited,single,avoided:rejected.length,wouldWin:rejected.filter(r=>r.payouts[r.side]>0).length,
      improvement:limited.realized-base.realized});
  }
 }
}
fs.writeFileSync(ARCHIVE+'/paired-daily.json',JSON.stringify(results,(k,v)=>typeof v==='number'?+v.toFixed(5):v,2));
for(const r of results.filter(r=>r.d==='12-09'||r.d==='all'))console.log(r.d,r.lag,r.key,r.avoided,r.wouldWin,...[r.base,r.limited,r.single].map(x=>[x.fills,x.realized.toFixed(2),x.dd.toFixed(2)]));
