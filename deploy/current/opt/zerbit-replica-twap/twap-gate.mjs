import fs from 'node:fs';

const path='/opt/zerbit-gravia-paper/feed/twap60.jsonl';
const reports=new Map();
let offset=0,partial='',inode;
let newest = 0, lastPrune = 0;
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
     if(Number.isInteger(t)&&Number.isInteger(rx)&&p>0&&Number.isFinite(p)&&rx>=t&&!reports.has(t)){reports.set(t,{p,rx,raw:String(x.price)});newest=Math.max(newest,t)}
    }
   }finally{fs.closeSync(fd)}
  }

 } catch { return false; }
 if (at - lastPrune >= 60000) {
   for (const t of reports.keys()) {
     if (t < at - 7300000) reports.delete(t);
   }
   lastPrune = at;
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


export function checkDirection(row, prices) {
  if (row.side !== 0 && row.side !== 1) return 'wrong_direction';
  const base = row.start * 1000;
  if (row.at < base || row.at >= base + 300000) return 'wrong_window';
  const anchor = prices.get(base);
  if (!anchor || anchor.rx > row.at) return 'oracle_missing_anchor';
  // Use only reports received by the VPS before this decision.
  for (let t = Math.floor(row.at / 1000) * 1000; t >= row.at - 4000 && t > base; t -= 1000) {
    const current = prices.get(t);
    if (!current || current.rx > row.at) continue;
    if (![current.raw, anchor.raw].every(x => /^[0-9]+([.][0-9]{1,18})?$/.test(x))) return 'bad_price';
    const units = x => {
      const [whole, fraction = ''] = x.split('.');
      return BigInt(whole + fraction.padEnd(18, '0'));
    };
    row.twap = {anchor: anchor.raw, current: current.raw, observedAt: t,
      receivedAt: current.rx, anchorReceivedAt: anchor.rx, ageMs: row.at - t};
    const change = units(current.raw) - units(anchor.raw);
    if (row.side === 0 ? change <= 0n : change >= 0n) return 'twap_disagrees';
    return 'pass';
  }
  return 'oracle_stale';
}

export function oracleDecision(row) {
  if (!refresh(row.at)) return 'oracle_unavailable';
  return checkDirection(row, reports);
}

export const retryAfterSeconds = 60;

// Only a price-qualified signal rejected by an actual TWAP disagreement
// can defer large orders. Missing data does not become a direction signal.
export function largeEntryDecision(retryEnabled, deferred, row, oracle) {
  const waiting = retryEnabled && deferred?.start === row.start;
  if (waiting && (row.sec < retryAfterSeconds || row.at <= deferred.at)) return {reason:'waiting_for_retry'};
  if (oracle === 'pass') return {reason:null, retry:Boolean(waiting)};
  const defer = retryEnabled && !waiting && row.sec < retryAfterSeconds && oracle === 'twap_disagrees';
  return {reason:oracle, defer};
}
