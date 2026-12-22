import {inflateRawSync} from 'node:zlib'
import {resolve} from 'node:path'
if (!process.env.PULSE_WORK) throw Error('Set PULSE_WORK to the archive workspace')
export const ARCHIVE=resolve(process.env.PULSE_WORK, 'zerbit-signal')

export function zipText(zip){
  const end=zip.lastIndexOf(Buffer.from([0x50,0x4b,0x05,0x06]));
  if(end<0||zip.readUInt16LE(end+10)!==1)throw Error('Unexpected public ZIP format');
  const central=zip.readUInt32LE(end+16),local=zip.readUInt32LE(central+42);
  const size=zip.readUInt32LE(central+20);
  if(zip.readUInt32LE(local)!==0x04034b50||zip.readUInt16LE(local+8)!==8)throw Error('Unexpected public ZIP member');
  const start=local+30+zip.readUInt16LE(local+26)+zip.readUInt16LE(local+28);
  return inflateRawSync(zip.subarray(start,start+size),{maxOutputLength:30000000}).toString('utf8');
}

export function lastIndex(array,time,key=x=>x[0]){
  let lo=0,hi=array.length;
  while(lo<hi){const mid=(lo+hi)>>1;if(key(array[mid])<=time)lo=mid+1;else hi=mid;}
  return lo-1;
}


// This replay is pinned to August and December 2026 BTC 5m.
export function takerRate(start){
  if(!Number.isSafeInteger(start)||start<1786147200||start>=1798761600)throw Error('Check BTC 5m fee schedule')
  return start<1795219200 ? .07 : .05
}
export function firstAfter(rows,t){
  const i=lastIndex(rows,t-1)+1
  const row=rows[i]
  return row&&row[0]>=t&&row[0]<300000&&row[2]<=t+500&&row[2]>=row[0]?row:null
}
