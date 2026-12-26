import fs from 'node:fs';
import path from 'node:path';

const key=fs.readFileSync(path.join(process.env.CREDENTIALS_DIRECTORY,'gravia-key'),'utf8').trim();
if(!key||/[\r\n]/.test(key))throw new Error('Invalid Gravia credential');
const journal=path.join(process.env.STATE_DIRECTORY,'twap60.jsonl');
const url='wss://data.gravia.trade/api/v1/streams/crypto-prices?symbols=btc&variants=twap_60s';
const log=(event,fields={})=>fs.appendFileSync(journal,JSON.stringify({event,vpsMs:Date.now(),...fields})+'\n');
let retry=1000, connection=0, stopping=false, socket;
function connect(){
  if(stopping)return;
  const session=++connection;
  const ws=socket=new WebSocket(url,{headers:{Authorization:key}});
  let lastPrice=Date.now();
  // A socket may keep receiving heartbeats without usable BTC quotes.
  const watchdog=setInterval(()=>{
    if(stopping||socket!==ws||Date.now()-lastPrice<=45000)return;
    clearInterval(watchdog);
    log('price_timeout',{session});
    ws.close();
    // Bound a stalled close handshake. systemd restarts the single writer.
    setTimeout(()=>{
      if(!stopping&&socket===ws)process.exit(1);
    },10000).unref();
  },5000);
  ws.onopen=()=>log('connected',{session});
  ws.onmessage=e=>{
    const vpsMs=Date.now();
    let row;
    try{row=JSON.parse(e.data);}catch{log('invalid_frame',{session});return;}
    if(row.type!=='price'){
      if(['welcome','heartbeat','error','snapshot'].includes(row.type))log(row.type,{session,code:row.code});
      return;
    }
    const {feed_id,sequence,price,observed_at_ms,received_at_ms,valid_from_ms}=row;
    if(row.symbol!=='btc/usd_twap_60s'||typeof price!=='string'||
      !Number.isSafeInteger(observed_at_ms)||!Number.isSafeInteger(received_at_ms)){
      log('unexpected_price_frame',{session,symbol:row.symbol,variant:row.variant});return;
    }
    if(observed_at_ms>=vpsMs-45000&&observed_at_ms<=vpsMs+1000){
      lastPrice=vpsMs;retry=1000;
    }
    log('price',{session,vpsMs,feed_id,sequence,price,observed_at_ms,received_at_ms,valid_from_ms});
  };
  ws.onerror=()=>log('socket_error',{session});
  ws.onclose=e=>{
    clearInterval(watchdog);
    if(socket!==ws)return;
    socket=null;
    log('disconnected',{session,code:e.code});
    if(!stopping){setTimeout(connect,retry);retry=Math.min(retry*2,60000);}
  };
}
process.on('SIGTERM',()=>{stopping=true;socket?.close();process.exit(0);});
connect();
