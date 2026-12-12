import fs from 'node:fs/promises';
import assert from 'node:assert/strict';

const root='work/zerbit-signal';
const wallet='0xfffac3b4d2db94d7c61a67bef8ac6542d48becfe';
const begin=Date.parse('2026-12-12T05:25Z')/1000;
const stop=Date.parse('2026-12-12T20:45Z')/1000;
const priorEnd=begin-1;
const fetchJson=async url=>{
  for(let i=0;;i++){
    try{
      const response=await fetch(url,{signal:AbortSignal.timeout(15000),headers:{'user-agent':'Codex public data research'}});
      if(!response.ok)throw Error(`${response.status} ${url}`);
      return await response.json();
    }catch(error){if(i===3)throw error;await new Promise(r=>setTimeout(r,500*(i+1)));}
  }
};

async function getWallet(kind){
  const rows=[];
  let cursor;
  do{
    const url=new URL(`https://data-api.polymarket.com/v2/${kind==='activity'?'activity':'trades'}`);
    url.search=new URLSearchParams({user:wallet,start:priorEnd+1,end:stop-1,limit:500,
      ...(kind==='activity'?{type:'TRADE',sort_direction:'ASC'}:{taker_only:'true'})});
    if(cursor)url.searchParams.set('cursor',cursor);
    const j=await fetchJson(url);
    assert(Array.isArray(j.data)&&j.pagination);
    rows.push(...j.data);cursor=j.pagination.next_cursor;
  }while(cursor);
  return rows.filter(x=>/^btc-updown-5m-\d+$/.test(x.slug));
}

async function downloadWallet(){
  const [activity,takers]=await Promise.all([getWallet('activity'),getWallet('taker')]);
  const key=(t,exact)=>[t.transaction_hash,t.token_id,t.side,t.timestamp,...(exact?[t.size,t.price]:[])].join('|');
  const groups=new Map(),exact=new Map();
  for(const t of activity){
    (groups.get(key(t,false))??groups.set(key(t,false),[]).get(key(t,false))).push(t);
    (exact.get(key(t,true))??exact.set(key(t,true),[]).get(key(t,true))).push(t);
  }
  const missed=[],used=new Set();
  for(const t of takers){
    const row=exact.get(key(t,true))?.pop();
    if(row)used.add(row);else missed.push(t);
  }
  for(const t of missed){
    const candidates=(groups.get(key(t,false))??[]).filter(f=>!used.has(f)&&Math.abs(f.price-t.price)<1e-8);
    assert.equal(candidates.length,1);
    used.add(candidates[0]);
  }
  const rows=activity.map(t=>{
    const window=Number(t.slug.split('-').at(-1)),gross=t.price*t.size;
    return {window,ts:t.timestamp,elapsed:t.timestamp-window,tx:t.transaction_hash,outcome:t.outcome,side:t.side,
      role:used.has(t)?'taker':t.size<.01?'unknown':'maker',price:t.price,qty:t.size,net:t.usdc_size,
      sizeClass:Math.abs(t.size-50)<=.00001?'50 shares':Math.abs(gross-5)<=.01?'5 USD':'other'};
  });
  await fs.writeFile(`${root}/wallet-dec12.json`,JSON.stringify({from:priorEnd+1,to:stop,rows}));
  console.log({freshWalletFills:rows.length,taker:used.size,from:priorEnd+1,to:stop});
}

async function downloadSpot(){
  const chunks=[];
  for(let t=begin;t<stop;t+=1000)chunks.push(t);
  let n=0;
  const closes=[];
  await Promise.all(Array.from({length:6},async()=>{
    while(n<chunks.length){
      const t=chunks[n++];
      const u=new URL('https://data-api.binance.vision/api/v3/klines');
      u.search=new URLSearchParams({symbol:'BTCUSDT',interval:'1s',limit:1000,startTime:t*1000,
        endTime:(Math.min(stop,t+1000)*1000)-1});
      for(const row of await fetchJson(u)){
        assert(row[0]/1000>=t&&row[0]/1000<Math.min(stop,t+1000));
        closes.push([row[0]/1000,Number(row[4])]);
      }
    }
  }));
  assert.equal(new Set(closes.map(x=>x[0])).size,stop-begin);
  await fs.writeFile(`${root}/spot/late-extra.json`,JSON.stringify({begin,stop,closes}));
  console.log({spotSeconds:closes.length,from:begin,to:stop});
}

const tasks=process.argv[2]==='wallet'?[downloadWallet()]:process.argv[2]==='spot'?[downloadSpot()]:[downloadWallet(),downloadSpot()];
const settled=await Promise.allSettled(tasks);
for(const p of settled)if(p.status==='rejected'){console.error(p.reason);process.exitCode=1;}




