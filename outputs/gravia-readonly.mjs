import fs from 'node:fs/promises';
import {pathToFileURL} from 'node:url';

const origin='https://data.gravia.trade';
const validSymbol=/^btc-updown-5m-\d+$/;
const csvHeader='time,open,high,low,close,trade_count,volume,data_source,received_at';

export function marketWindow(response,observedSecond=Math.floor(Date.now()/1000)){
  const m=response?.current_market;
  const tokens=m?.token_ids;
  if(m?.crypto!=='BTC'||m.interval!=='5m'||!m.active||!validSymbol.test(m.slug)||
     !Number.isInteger(m.start_time)||m.end_time!==m.start_time+300||observedSecond<m.start_time||observedSecond>=m.end_time||
     m.slug!==`btc-updown-5m-${m.start_time}`||!/^0x[0-9a-f]{64}$/i.test(m.condition_id)||
     m.outcomes?.join(',')!=='Up,Down'||tokens?.length!==2||!tokens.every(t=>typeof t==='string'&&/^\d+$/.test(t)))return null;
  return {slug:m.slug,start:m.start_time,end:m.end_time,condition:m.condition_id,tokens,
    upcoming:validSymbol.test(response.upcoming_market_slug??'')?response.upcoming_market_slug:null};
}

export function verifiedTwapStrike(response,slug){
  if(response?.slug!==slug||response.status!=='available'||response.fallback!==false||response.retryable!==false||
     response.twap_window!=='60s'||response.currency!=='USD'||response.price_source!=='chainlink'||
     response.resolution_source!=='https://data.chain.link/streams/btc-usd-twap-60s-streams'||
     !Number.isFinite(response.price_to_beat)||response.price_to_beat<=0)return null;
  return response.price_to_beat;
}

export function readOracleCsv(raw,from,to){
  const [header,...lines]=raw.replace(/^\uFEFF/,'').trimEnd().split(/\r?\n/);
  if(header!==csvHeader)throw Error('Unexpected Gravia oracle CSV header');
  let prev=-1,noReceiveTimestamp=0;
  const rows=[];
  for(const line of lines){
    if(!line)continue;
    const cells=line.split(',');
    if(cells.length!==9)throw Error('Unexpected Gravia oracle CSV row');
    const time=Number(cells[0]),decimalPrice=cells[4],source=cells[7],received=cells[8]?Number(cells[8]):null;
    if(!Number.isSafeInteger(time)||time<from||time>=to||time<prev||!['chainlink_direct','rtds_relay'].includes(source)&&!/^[-_a-zA-Z0-9]+$/.test(source)||
       !/^\d+(?:\.\d+)?$/.test(decimalPrice)||Number(decimalPrice)<=0||received!=null&&!Number.isSafeInteger(received))throw Error('Invalid timestamp or decimal in oracle CSV');
    prev=time;
    if(received==null)noReceiveTimestamp++;
    rows.push({time,decimalPrice,source,availableNoEarlierThan:received==null?null:Math.max(time,received)});
  }
  return {rows,noReceiveTimestamp};
}

const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function request(endpoint,params={},withKey=true){
  const key=process.env.GRAVIA_API_KEY;
  if(withKey&&!key)throw Error('GRAVIA_API_KEY is required for this read-only route');
  const url=new URL(endpoint,origin);url.search=new URLSearchParams(params);
  for(let turn=0;;turn++){
    const response=await fetch(url,{headers:withKey?{Authorization:key}:{},redirect:'error',signal:AbortSignal.timeout(60000)});
    if(response.ok)return response;
    if(response.status===401)throw Error('Gravia rejected the read-only API key');
    if(response.status!==429||turn>=1)throw Error(`Gravia ${endpoint} returned HTTP ${response.status}`);
    const retry=Number(response.headers.get('retry-after'));
    if(!Number.isFinite(retry)||retry<=0||retry>75)throw Error('Gravia rate limit, retry later');
    await response.body?.cancel();
    await sleep((retry+1)*1000);
  }
}

async function main(){
  const [command='health',arg1,arg2,arg3]=process.argv.slice(2);
  if(command==='health')console.log(await (await request('/health',{},false)).text());
  else if(command==='current'){
    const response=await (await request('/api/v1/markets/crypto/current',{crypto:'BTC',interval:'5m'})).json();
    const market=marketWindow(response);
    console.log(JSON.stringify({market,notes:market?'Verify token IDs against Polymarket before using this metadata':'No active matching 5-minute market confirmed'}));
  }else if(command==='strike'){
    if(!validSymbol.test(arg1??''))throw Error('Usage: strike btc-updown-5m-UNIX');
    const response=await (await request('/api/v1/markets/crypto/price-to-beat',{id:arg1})).json();
    console.log(JSON.stringify({slug:arg1,status:response.status,verifiedTwap60:verifiedTwapStrike(response,arg1),retryAfterSeconds:response.retry_after_seconds??null}));
  }else if(command==='export'){
    const date=arg1??'';
    const from=Date.parse(date+'T00:00:00Z')/1000,to=from+86400;
    const variant=arg2??'twap_60s';
    if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isSafeInteger(from)||new Date(from*1000).toISOString().slice(0,10)!==date||!['twap_60s','spot'].includes(variant)||!arg3)throw Error('Usage: export YYYY-MM-DD [spot|twap_60s] output.ndjson');
    const response=await request('/api/v1/markets/crypto/ohlc',{crypto:'BTC',variant,from,to});
    const x=readOracleCsv(await response.text(),from,to);
    await fs.writeFile(arg3,x.rows.map(r=>JSON.stringify(r)).join('\n')+(x.rows.length?'\n':''),{flag:'wx'});
    console.log(JSON.stringify({variant,date,rows:x.rows.length,noReceiveTimestamp:x.noReceiveTimestamp,output:arg3}));
  }else throw Error('Usage: node gravia-readonly.mjs [health|current|strike|export]');
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)main().catch(e=>{console.error(e.message);process.exitCode=1;});
