import fs from 'node:fs/promises';
import path from 'node:path';
import {gunzipSync,gzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';

const root=path.resolve('work/zerbit-signal');
const selected=process.argv[2];
if(selected&&!/^\d{4}-\d{2}-\d{2}$/.test(selected))throw Error('Use YYYY-MM-DD');
const sha=selected
  ?(await get('https://api.github.com/repos/Szarbon/mogbot-clob-data/git/ref/heads/main')).object.sha
  :JSON.parse(await fs.readFile(path.join(root,'meta-0.json'))).object.sha;
const out=path.join(root,'books');
await fs.mkdir(out,{recursive:true});
const start=Date.parse(`${selected??'2026-11-23'}T00:00Z`);
const end=Date.parse(`${selected??'2026-12-09'}T00:00Z`);
const dayList=[];
for(let d=start;d<=end;d+=86400000) dayList.push(new Date(d).toISOString().slice(0,10));

async function get(url,bytes=false) {
  for(let n=0;;n++) {
    let r;
    try {
      r=await fetch(url,{headers:{'user-agent':'Codex public data research'},signal:AbortSignal.timeout(22000)});
      if(!r.ok) throw Error(`${r.status} ${url}`);
      return bytes?Buffer.from(await r.arrayBuffer()):await r.json();
    }catch(error){
      if(n===4||r?.status===404) throw error;
      const delay=Number(r?.headers.get('retry-after'));
      await new Promise(resolve=>setTimeout(resolve,delay>0?Math.min(delay*1000,60000):400*2**n));
    }
  }
}
const tree=async ref=>(await get(`https://api.github.com/repos/Szarbon/mogbot-clob-data/git/trees/${ref}`)).tree;
const top=await tree(sha);
const recordings=await tree(top.find(f=>f.path==='recordings').sha);
const manifests={commit:sha,start:'2026-11-23',split:'2026-12-03',end:'2026-12-09',days:{}};
const jobs=[];
for(const day of dayList) {
  const d=recordings.find(r=>r.path===day);
  if(!d){manifests.days[day]=[];continue;}
  const files=(await tree(d.sha)).flatMap(e=>{
    const m=/^btc_(\d+)\.jsonl\.gz$/.exec(e.path);
    return m?[{start:Number(m[1]),size:e.size,gitSha:e.sha}]:[];
  });
  manifests.days[day]=files;
  jobs.push(...files.map(f=>({...f,day})));
}
await fs.writeFile(path.join(root,selected?`books-manifest-${selected}.json`:'books-manifest.json'),JSON.stringify(manifests));
console.log('Pinned MogBot',sha,jobs.length,'windows',Object.fromEntries(dayList.map(d=>[d,manifests.days[d].length])));

function levels(v,descending) {
  return v.map(l=>[Number(l.price),Number(l.size)]).filter(([p,q])=>p>0&&p<1&&q>0).sort((a,b)=>descending?b[0]-a[0]:a[0]-b[0]);
}
let index=0,done=0;
const errors=[];
await Promise.all(Array.from({length:16},async()=>{
  while(index<jobs.length) {
    const f=jobs[index++];
    const file=path.join(out,`${f.start}.json.gz`);
    try{await fs.access(file);continue;}catch{}
    const url=`https://raw.githubusercontent.com/Szarbon/mogbot-clob-data/${sha}/recordings/${f.day}/btc_${f.start}.jsonl.gz`;
    try{
      const compressed=await get(url,true);
      const hash=createHash('sha1').update(`blob ${compressed.length}\0`).update(compressed).digest('hex');
      if(hash!==f.gitSha) throw Error('Git blob hash mismatch');
      const result={start:f.start,streams:{},other:{}};
      for(const line of gunzipSync(compressed).toString('utf8').split('\n')) {
        if(!line)continue;
        const {event_type,received_at_ms,payload}=JSON.parse(line);
        if(event_type!=='book'||!payload?.asset_id){result.other[event_type]=(result.other[event_type]??0)+1;continue;}
        const t=Math.max(received_at_ms,+payload.timestamp);
        if(!Number.isFinite(t)||t<f.start*1000-30000||t>f.start*1000+330000) continue;
        const market=payload.market;
        if(result.condition&&result.condition!==market) throw Error('Mixed markets');
        result.condition=market;
        const a=levels(payload.asks,false);
        const b=levels(payload.bids,true);
        // Keep enough ask levels to sweep either 50 shares or $5, including deep cheap prices.
        let qty=0,usd=0,keep=0;
        for(const [p,q] of a){keep++;qty+=q;usd+=p*q;if(qty>=50&&usd>=5)break;}
        const record=[t-f.start*1000,b[0]?.[0]??null,b[0]?.[1]??0,a.slice(0,keep),b.slice(0,3),a.slice(0,3)];
        (result.streams[payload.asset_id]??=[]).push(record);
      }
      if(!result.condition) throw Error('Missing book data');
      for(const stream of Object.values(result.streams)) stream.sort((a,b)=>a[0]-b[0]);
      await fs.writeFile(file,gzipSync(JSON.stringify(result)));
      done++;
      if(done%200===0) console.log('Parsed',done,'/',jobs.length);
    }catch(e){errors.push([f.start,e.message]); if(errors.length<=8)console.log(f.start,e.message);}
  }
}));
await fs.writeFile(path.join(root,selected?`books-errors-${selected}.json`:'books-errors.json'),JSON.stringify(errors));
console.log('Parsed new',done,'errors',errors.length,'of',jobs.length);

