import {gammaWinner,validTokens} from '../zerbit-competition/outcome.mjs'
import fs from 'node:fs'
import {applyCandle,applyTwap} from '../zerbit-competition/tape-versions.mjs'
import net from 'node:net'
import {routes} from './rules.mjs'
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
      applyTwap('pulse-five',this.tape,x,now,readMs)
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
    for(const row of a)if(row[6]+1===row[0]+1000&&row[6]<hi)applyCandle('pulse-five',tape,'rest',row[6]+1,+row[4],now)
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
    if(!applyCandle('pulse-five',tape,'ws',k.T+1,+k.c,at))return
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
export function subscribe(id,ledger,fault){
 let socket,stopped=false,timer,heartbeat=0,status={}
 function connect(){
  if(stopped)return
  const s=socket=net.createConnection('/run/zerbit-competition/decisions.sock')
  s.on('connect',()=>s.write(JSON.stringify({service:routes[id][0],after:ledger.after(id),lastClock:Date.now()})+'\n'))
  s.setTimeout(18000,()=>s.destroy())
  s.setEncoding('utf8')
  let buffer=''
  s.on('data',chunk=>{
   buffer+=chunk
   if(buffer.length>16000000)return s.destroy()
   const lines=buffer.split('\n');buffer=lines.pop()
   for(const line of lines){
    const packet=JSON.parse(line)
    ledger.mirror(id,packet)
    if(!packet.more){status=packet.status;heartbeat=status.time}
   }
  })
  s.on('error',()=>s.destroy())
  s.on('close',()=>{if(!stopped){fault(id+'_reconnect');timer=setTimeout(connect,1500)}})
 }
 connect()
 return {health:()=>({time:heartbeat,age:status.age??null,ready:!!status.ready}),close(){stopped=true;clearTimeout(timer);socket.destroy()}}
}
export async function market(start){
 const slug='btc-updown-5m-'+start
 const event=await get('https://gamma-api.polymarket.com/events/slug/'+slug)
 const m=event.markets.find(v=>v.slug===slug)
 const tokens=m.positionIds??JSON.parse(m.clobTokenIds)
 const {rate,takerOnly,exponent}=m.feeSchedule
 const min=+m.orderMinSize,tickSize=+m.orderPriceMinTickSize
 if(m.closed||!m.acceptingOrders||JSON.parse(m.outcomes).join(',')!=='Up,Down'||tokens.length!==2||
    !tokens.every(x=>typeof x==='string'&&/^\d+$/.test(x))||tokens[0]===tokens[1]||
    !/^0x[0-9a-f]{64}$/i.test(m.conditionId)||!m.description.includes('60-second')||
    takerOnly!==true||exponent!==1||!Number.isFinite(rate)||rate<0||rate>.1||
    !Number.isFinite(min)||min<=0||![.1,.01,.001,.0001].includes(tickSize))throw Error('invalid market')
 return {start,condition:m.conditionId,tokens,rate,min,tickSize,official:+event.eventMetadata?.priceToBeat||null}
}
export function result(m,t,cond,tokens){
 const winner=gammaWinner({slug:'btc-updown-5m-'+t,condition:cond,end:t+300,tokens},m)
 return winner===null?null:winner===0?[1e6,0]:[0,1e6]
}
export async function payouts(ledger,fault){
 for(const {start,cond,tokens} of ledger.outstanding(Date.now())){
  if(!validTokens(tokens)){fault('resolution_identity');continue}
  let p
  try{
   const slug='btc-updown-5m-'+start
   const a=await get('https://gamma-api.polymarket.com/markets?closed=true&slug='+slug)
   const matching=a.filter(m=>m?.slug===slug)
   if(matching.length===1)p=result(matching[0],start,cond,tokens)
  }catch{fault('resolution_fetch');continue}
  if(p)ledger.settle(cond,p,Date.now(),tokens)
  else fault('resolution_unverified')
 }
}
