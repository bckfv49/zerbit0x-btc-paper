import fs from 'node:fs';
import {inflateRawSync,gunzipSync} from 'node:zlib';
import path from 'node:path';
import {historicalMarket} from './fees.mjs';

export const START=Date.parse('2026-11-23T00:00Z')/1000;
export const SPLIT=Date.parse('2026-12-03T00:00Z')/1000;
export const END=Date.parse('2026-12-10T00:00Z')/1000;
export const ARCHIVE=path.resolve('work/zerbit-signal');

export function readMarkets(){
  if(process.argv.includes('--rate05'))throw Error('Historical BTC fees are fixed by date. Remove --rate05.');
  return JSON.parse(fs.readFileSync(path.join(ARCHIVE,'markets.json'))).map(historicalMarket);
}

export function zipText(zip){
  const end=zip.lastIndexOf(Buffer.from([0x50,0x4b,0x05,0x06]));
  if(end<0||zip.readUInt16LE(end+10)!==1)throw Error('Unexpected public ZIP format');
  const central=zip.readUInt32LE(end+16),local=zip.readUInt32LE(central+42);
  const size=zip.readUInt32LE(central+20);
  if(zip.readUInt32LE(local)!==0x04034b50||zip.readUInt16LE(local+8)!==8)throw Error('Unexpected public ZIP member');
  const start=local+30+zip.readUInt16LE(local+26)+zip.readUInt16LE(local+28);
  return inflateRawSync(zip.subarray(start,start+size),{maxOutputLength:30000000}).toString('utf8');
}

export function loadSpot(first=START-86400,last=END){
  const x=new Float64Array(last-first).fill(NaN),rx=new Float64Array(last-first).fill(Infinity);
  let count=0;
  for(let d=Math.floor(first/86400)*86400;d<last;d+=86400){
    const date=new Date(d*1000).toISOString().slice(0,10);
    const data=zipText(fs.readFileSync(path.join(ARCHIVE,'spot',`BTCUSDT-1s-${date}.zip`)));
    for(const line of data.split('\n')){
      if(!line)continue;
      const cols=line.split(',');
      const timestamp=+cols[0];
      const t=Math.floor(timestamp/(timestamp>1e14?1e6:1000));
      if(t>=first&&t<last){x[t-first]=+cols[4];rx[t-first]=(t+1)*1000;count++;}
    }
  }
  return {first,x,rx,count,name:'Binance BTCUSDT 1s closes'};
}

export function loadOracle(){
  const first=Date.parse('2026-12-09T00:00Z')/1000;
  const x=new Float64Array(86400).fill(NaN),rx=new Float64Array(86400).fill(Infinity);
  const anchor=new Map();
  for(const [name,twap] of [['prices',false],['twap60s-prices',true]]){
    const file=path.join(ARCHIVE,'dec09',`BTCUSD-${name}-2026-12-09.csv.gz`);
    for(const line of gunzipSync(fs.readFileSync(file)).toString().split('\n').slice(1)){
      const [ts,value,,,recv]=line.split(',');
      const t=+ts/1000;
      if(!recv||!Number.isInteger(t)||t<first||t>=first+86400)continue;
      if(twap){if(t%300===0)anchor.set(t,{value:+value,recv:+recv});}
      else {x[t-first]=+value;rx[t-first]=Math.max(+recv,+ts);}
    }
  }
  return {first,x,rx,anchor,name:'Chainlink BTC/USD spot and official TWAP60 start'};
}

export function lastIndex(array,time,key=x=>x[0]){
  let lo=0,hi=array.length;
  while(lo<hi){const mid=(lo+hi)>>1;if(key(array[mid])<=time)lo=mid+1;else hi=mid;}
  return lo-1;
}

export function pairAt(book,t,stale=3250){
  const both=book.map(q=>q[lastIndex(q,t)]);
  return both.every(r=>r&&t-r[0]<=stale&&r[3].length&&((r[1]??0)<r[3][0][0]))?both:null;
}

// The decision sees pairAt only. Execution uses the first observation on
// each side at/after arrival. Never search for a *better* later ladder.
export function pairAfter(book,t,wait=2500){
  if(!Number.isFinite(t)||t<0||t>=300000||!Number.isFinite(wait)||wait<0||
     !Array.isArray(book)||book.length!==2||!book.every(Array.isArray))return null;
  const both=book.map(rows=>{
    let lo=0,hi=rows.length;
    while(lo<hi){const mid=(lo+hi)>>1;if(rows[mid][0]<t)lo=mid+1;else hi=mid;}
    // Event streams also record exchange time in field 4. A message
    // delayed in transit can still describe a pre-arrival order book.
    while(lo<rows.length&&Number.isFinite(rows[lo][4])&&rows[lo][4]<t)lo++;
    return rows[lo];
  });
  return both.every(r=>r&&r[0]>=t&&r[0]<300000&&r[0]-t<=wait&&
    (r[4]==null||Array.isArray(r[4])||r[4]>=t&&r[4]<=r[0])&&r[3]?.length&&(r[1]??0)<r[3][0][0]&&
    r[3].every(([p,n],i,a)=>p>0&&p<1&&Number.isFinite(n)&&n>0&&(!i||a[i-1][0]<p)))?both:null;
}

export function observedAt(pair){return Math.max(pair[0][0],pair[1][0]);}

export function inputMarket(meta){
  const file=path.join(ARCHIVE,'books',`${meta.start}.json.gz`);
  if(!fs.existsSync(file))return null;
  const data=JSON.parse(gunzipSync(fs.readFileSync(file)));
  if(data.condition!==meta.condition||meta.tokens.some(t=>!data.streams[t]?.length))return null;
  return {book:meta.tokens.map(id=>data.streams[id]),other:data.other};
}
