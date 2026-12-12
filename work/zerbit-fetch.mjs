import fs from 'node:fs/promises';

const user='0xfffac3b4d2db94d7c61a67bef8ac6542d48becfe';
const end=1796923843;
const host='https://data-api.polymarket.com';
const output='work/zerbit-history';
await fs.mkdir(output,{recursive:true});

async function get(route, params, timeout=16000) {
  for(let n=0;;n++) {
    let response;
    try {
      const url=new URL(`/v2/${route}`,host);
      url.search=new URLSearchParams({user,...params});
      response=await fetch(url,{signal:AbortSignal.timeout(timeout)});
      if(!response.ok) {
        const error=new Error(`${route}: ${response.status} ${await response.text()}`);
        if(response.status<500&&response.status!==429) error.permanent=true;
        throw error;
      }
      return await response.json();
    }catch(error){
      if(error.permanent||n===4) throw error;
      const retry=Number(response?.headers.get('retry-after'));
      const delay=retry>0?Math.min(retry*1000,30000):500*2**n;
      await new Promise(resolve=>setTimeout(resolve,delay));
    }
  }
}

const [oldest, recent, stats]=await Promise.all([
  get('activity',{start:1,type:'TRADE',sort_direction:'ASC',limit:5}),
  get('activity',{type:'TRADE',limit:3}),
  get('user-stats',{})
]);
for(const [title, rows] of [['oldest',oldest.data],['latest',recent.data]]) {
  console.log(title,rows.map(r=>[new Date(r.timestamp*1000).toISOString(),r.slug,r.side,r.size,r.price,r.proxy_wallet===user]));
}
console.log('Public wallet stats fields:',Object.keys(stats.data??{}));
await fs.writeFile(`${output}/bounds.json`,JSON.stringify({oldest:oldest.data,latest:recent.data}));
if(!process.argv.includes('--full')) process.exit(0);

const first=oldest.data[0]?.timestamp;
if(!Number.isInteger(first)||first>end) throw Error('Invalid public history start');
const chunkSeconds=14*86400;
const jobs=[];
for(let start=first;start<=end;start+=chunkSeconds) {
  const stop=Math.min(end,start+chunkSeconds-1);
  jobs.push({tag:'activity',start,stop,options:{type:'TRADE',sort_direction:'ASC'}});
  jobs.push({tag:'taker',start,stop,options:{taker_only:'true'}});
}
let index=0;
await Promise.all(Array.from({length:3},async()=>{
  while(index<jobs.length) {
    const {tag,start,stop,options}=jobs[index++];
    const filename=`${output}/${tag}-${start}-${stop}.json`;
    try {await fs.access(filename); continue;}catch{}
    let cursor, records=[], pages=0;
    do {
      const params={start,end:stop,limit:1000,...options};
      if(cursor) params.cursor=cursor;
      const res=await get(tag==='taker'?'trades':'activity',params);
      if(!Array.isArray(res.data)||!res.pagination) throw Error('Invalid paginated response');
      records.push(...res.data);
      cursor=res.pagination.next_cursor;
      pages++;
      if(pages>100) throw Error('Chunk exceeds page bound');
    }while(cursor);
    await fs.writeFile(filename,JSON.stringify(records));
    console.log(tag,new Date(start*1000).toISOString().slice(0,10),records.length,pages);
  }
}));
await fs.writeFile(`${output}/coverage.json`,JSON.stringify({host,user,first,end,jobs}));
