import fs from 'node:fs/promises';
import path from 'node:path';

const root=path.resolve('work/zerbit-signal/spot');
await fs.mkdir(root,{recursive:true});
const start=Date.parse('2026-11-01T00:00:00Z');
const end=Date.parse('2026-12-10T00:00:00Z');
let next=start;
await Promise.all(Array.from({length:6},async()=>{
  while(next<=end){
    const ts=next;next+=86400000;
    const date=new Date(ts).toISOString().slice(0,10);
    const name=`BTCUSDT-1s-${date}.zip`;
    const file=path.join(root,name);
    try {if((await fs.stat(file)).size>50000) continue;}catch{}
    const url=`https://data.binance.vision/data/spot/daily/klines/BTCUSDT/1s/${name}`;
    for(let n=0;;n++){
      try {
        const r=await fetch(url,{signal:AbortSignal.timeout(25000)});
        if(r.status===404){console.log(date,'missing');break;}
        if(!r.ok) throw Error(`${date} ${r.status}`);
        const b=Buffer.from(await r.arrayBuffer());
        if(b.toString('hex',0,4)!=='504b0304') throw Error(`${date} invalid response`);
        await fs.writeFile(file,b);
        console.log(date,b.length);
        break;
      }catch(e){if(n===3)throw e;await new Promise(r=>setTimeout(r,700*2**n));}
    }
  }
}));
