// One public BTC market feed. No trading state or keys pass through this socket.
import net from 'node:net'
import fs from 'node:fs'
import {isTick} from './tick-rules.mjs'
const socketPath='/run/zerbit-competition/public-feed.sock'
const levels=m=>Array.from(m,([price,size])=>({price:String(price),size:String(size)}))
// Network chunks can be shared by multiple incoming frames. Copy only the
// exact frame into the outbound queue, including its single line delimiter.
export function relayLine(raw){
 if(Buffer.isBuffer(raw)&&!raw.includes(10)){
  const line=Buffer.allocUnsafe(raw.length+1)
  raw.copy(line)
  line[raw.length]=10
  return line
 }
 const text=String(raw)
 return Buffer.from((text.includes('\n')?text.replaceAll('\n',''):text)+'\n')
}
export function publish(path=socketPath){
 const primary=publishOne(path)
 // Five opts in on a separate socket. Slow or disputed data here must never
 // delay or disconnect existing single-stream subscribers.
 const paired=publishOne(path+'.paired')
 return {...primary,paired,close(){paired.close();primary.close()}}
}
function publishOne(path){
 const peers=new Set()
 const server=net.createServer(s=>{
  if(peers.size>=12){s.destroy();return}
  peers.add(s)
  s.on('data',()=>s.destroy())
  s.on('error',()=>s.destroy())
  s.on('close',()=>peers.delete(s))
 })
 server.on('error',e=>console.warn('feed relay offline',e.code))
 server.listen(path,()=>{
  try{
   const group=fs.readFileSync('/etc/group','utf8').split('\n').find(x=>x.startsWith('zerbit-books:'))
   if(group){fs.chownSync(path,process.getuid(),Number(group.split(':')[2]));fs.chmodSync(path,0o660)}
  }catch(e){console.warn('feed relay permissions',e.code)}
 })
 function reset(){for(const s of peers)s.destroy();peers.clear()}
 return {reset,close(){reset();server.close()},count:()=>peers.size,
  tick(meta,asset_id){
   if(!meta.tickAt||!isTick(meta.tickSize))return
   const line=JSON.stringify({event_type:'tick_size_change',market:meta.condition,asset_id,
     timestamp:String(meta.tickAt),new_tick_size:String(meta.tickSize)})+'\n'
   for(const s of peers)if(s.started&&!s.destroyed){
    if(s.writableLength>262144)s.destroy()
    else s.write(line)
   }
  },
  push(book,raw,at){
   if(!peers.size)return
   if(book.failed||book.blocked){reset();return}
   let snapshot,frame
   for(const s of peers){
    if(s.destroyed)continue
    if(s.writableLength>262144){s.destroy();continue}
    if(s.started){
     // Encode once per event. Sockets keep independent queues and limits.
     frame??=relayLine(raw)
     s.write(frame);continue
    }
    if(!book.synced(at)||!book.cursors[0])continue
    // A Gamma-only default is not a confirmed tick. Keep the original
    // book time and sequence even after a later tick update.
    const tick=book.meta.tickVersion>0&&isTick(book.meta.tickSize)?String(book.meta.tickSize):undefined
    snapshot??=JSON.stringify(book.books.map((b,i)=>({
     event_type:'book',lane:book.lane,market:book.meta.condition,asset_id:book.meta.tokens[i],
     timestamp:String(b.t),tick_size:tick,...book.cursors[i],bids:levels(b.BUY),asks:levels(b.SELL)
    })))+'\n'
    s.write(snapshot);s.started=true
   }
  }}
}
// Followers re-use their existing snapshot, sequence, freshness and disconnect checks.
// If no initial matching snapshot arrives, use the regular exchange socket.
export function follow(meta,url,path=socketPath,retryInitial=false){
 let direct,buffer='',closed=false,started=false
 let peer,reconnect,tries=0
 const api={readyState:0,source:'waiting',
  close(){closed=true;api.readyState=3;clearTimeout(timer);clearTimeout(reconnect);peer?.destroy();direct?.close()},
  send(msg){if(direct?.readyState===1)direct.send(msg)}
 }
 function end(){
  if(closed)return
  api.close();api.onclose?.()
 }
 function fallback(){
  if(closed||direct)return
  if(started)return end()
  clearTimeout(timer);clearTimeout(reconnect);peer?.destroy()
  api.source='direct'
  direct=new WebSocket(url)
  direct.onopen=()=>{if(!closed){api.readyState=1;api.onopen?.()}}
  direct.onmessage=e=>{if(!closed)api.onmessage?.(e)}
  direct.onerror=direct.onclose=end
 }
 const timer=setTimeout(fallback,1700)
 // A legacy reader can cross the boundary before the publisher. Only retry
 // BEFORE accepting the first snapshot. The overall 1700 ms limit is fixed.
 function attach(){
  const sock=peer=net.createConnection(path)
  sock.on('error',()=>sock.destroy())
  sock.on('close',()=>{
   if(closed||direct||sock!==peer)return
   if(started||!retryInitial||tries>=4)return fallback()
   buffer=''
   reconnect=setTimeout(attach,50*(2**tries++))
  })
  sock.setEncoding('utf8')
  sock.on('data',chunk=>{
   if(closed||direct||sock.destroyed||sock!==peer)return
   const lines=(buffer+chunk).split('\n')
   buffer=lines.pop()
   if(buffer.length>1048576)return end()
   for(const data of lines){
    if(closed||direct)return
    if(!started){
     let pair
     try{pair=JSON.parse(data)}catch{return fallback()}
     if(!Array.isArray(pair)||pair.length!==2||pair.some((x,i)=>x?.event_type!=='book'||x.market!==meta.condition||x.asset_id!==meta.tokens[i])){
      if(retryInitial)return sock.destroy()
      return fallback()
     }
     api.lane=pair[0].lane;started=true;clearTimeout(timer);api.readyState=1;api.source='shared';api.onopen?.()
    }
    api.onmessage?.({data})
   }
  })
 }
 attach()
 return api
}
