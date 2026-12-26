import fs from 'node:fs'
import {applyCandle,applyTwap} from '../zerbit-competition/tape-versions.mjs'
import net from 'node:net'
const feedId='0x0002ee6757e8822c00d273bc340fc24c9cafe123a4ff2ea1dbdb31944bc7d95f'
export async function get(url){
 const r=await fetch(url,{signal:AbortSignal.timeout(6000),redirect:'error'})
 if(!r.ok)throw Error('http '+r.status)
 return await r.json()
}
export class Oracle{
 offset=0
 partial=''
 constructor(path,tape){this.path=path;this.tape=tape}
 poll(now){
  const s=fs.statSync(this.path)
  if(s.ino!==this.ino||this.offset>s.size){this.partial='';this.offset=0;this.ino=s.ino}
  if(s.size===this.offset)return
  if(s.size-this.offset>512000){this.offset=s.size-512000;this.partial=''}
  const fd=fs.openSync(this.path,'r')
  try{
   const b=Buffer.alloc(s.size-this.offset)
   const n=fs.readSync(fd,b,0,b.length,this.offset)
   const readMs=Date.now()
   this.offset+=n
   const lines=(this.partial+b.toString('utf8',0,n)).split('\n')
   this.partial=lines.pop()
   for(const line of lines){
    let x
    try{x=JSON.parse(line)}catch{continue}
    if(x.event==='price'&&x.feed_id===feedId&&x.observed_at_ms>=now-750000&&x.vpsMs<=now+1000)
      applyTwap('pulse-traders',this.tape,x,now,readMs)
   }
  }finally{fs.closeSync(fd)}
 }
}
export function candles(tape,fault){
 let stopped=false,socket,next=0,busy=false,connected=0,last=0,refresh=0
 async function backfill(){
  busy=true
  // Exclude the running candle. Backfill is only visible after reception.
  const end=Math.floor(Date.now()/1000)*1000
  try{
   for(let j=0;j<4;j++){
    const hi=end-j*1000000
    let need=false
    for(let t=hi;t>hi-1000000;t-=1000)if(!tape.candles.has(t)){need=true;break}
    if(!need||stopped)continue
    const a=await get('https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=1s&limit=1000&endTime='+(hi-1))
    const now=Date.now()
    for(const row of a)if(row[6]+1===row[0]+1000&&row[6]<hi)applyCandle('pulse-traders',tape,'rest',row[6]+1,+row[4],now)
   }
  }catch{fault('backfill')}
  finally{busy=false;refresh=Date.now()+15000}
 }
 function connect(){
  const s=socket=new WebSocket('wss://stream.binance.com:443/ws/btcusdt@kline_1s')
  connected=Date.now();last=0
  s.onmessage=e=>{
   if(socket!==s)return
   const at=Date.now()
   try{
    const k=JSON.parse(e.data).k
    if(k?.x!==true||k.s!=='BTCUSDT'||k.i!=='1s'||k.T+1!==k.t+1000)return
    if(k.T+1-tape.newest>1000)refresh=Math.min(refresh,at+500)
    if(!applyCandle('pulse-traders',tape,'ws',k.T+1,+k.c,at))return
    if(tape.newest===k.T+1)last=at
   }catch{fault('candle_parse')}
  }
  s.onerror=s.onclose=()=>{if(s===socket){socket=null;next=Date.now()+2000;fault('spot_reconnect');s.close()}}
 }
 return {
  tick(now){
   if(!socket&&now>=next)connect()
   if(socket&&now-(last||connected)>10000){const s=socket;socket=null;s.close();next=now+1000;fault('spot_timeout')}
   if(!busy&&now>=refresh)void backfill()
  },
  live:now=>!!last&&!!socket&&now-last<=2300,
  close(){stopped=true;const s=socket;socket=null;s?.close()}
 }
}
