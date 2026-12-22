// BTC Up/Down 5m, archived 2026 study only. Unix seconds, UTC.
import fs from 'node:fs';
import {resolve} from 'node:path';

export function takerRate(start){
  if(!Number.isSafeInteger(start)||start<Date.UTC(2026,4,7)/1000||start>=Date.UTC(2027,0,1)/1000)
    throw new RangeError('Check the archived BTC 5m fee schedule and Unix seconds');
  // The change occurred inside the midnight window. See RESULTS-after-audit.md.
  return start<1795219200 ? .07:.05;
}
export function historicalMarket(m){
  if(m.feeExponent!==1)throw Error('Unsupported archived fee exponent');
  return {...m,fee:takerRate(m.start)};
}
if(import.meta.main){
  const [, ,input,output]=process.argv;
  if(!input||output&&resolve(output)===resolve(input))throw Error('fees.mjs markets.json [new-file.json]');
  const rows=JSON.parse(fs.readFileSync(input)),fixed=rows.map(historicalMarket);
  console.log({markets:rows.length,corrected:fixed.filter((m,i)=>m.fee!==rows[i].fee).length});
  if(output)fs.writeFileSync(output,JSON.stringify(fixed),{flag:'wx'});
}
