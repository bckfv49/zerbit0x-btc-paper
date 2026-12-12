import fs from 'node:fs';
import {inflateRawSync,gunzipSync} from 'node:zlib';
import path from 'node:path';

export const START=Date.parse('2026-11-23T00:00Z')/1000;
export const SPLIT=Date.parse('2026-12-03T00:00Z')/1000;
export const END=Date.parse('2026-12-10T00:00Z')/1000;
export const ARCHIVE=path.resolve('work/zerbit-signal');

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

export function inputMarket(meta){
  const file=path.join(ARCHIVE,'books',`${meta.start}.json.gz`);
  if(!fs.existsSync(file))return null;
  const data=JSON.parse(gunzipSync(fs.readFileSync(file)));
  if(data.condition!==meta.condition||meta.tokens.some(t=>!data.streams[t]?.length))return null;
  return {book:meta.tokens.map(id=>data.streams[id]),other:data.other};
}
