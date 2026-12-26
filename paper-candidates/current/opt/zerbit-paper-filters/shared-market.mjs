// Public data only. The cancellation experiment retains its own real WS ping.
// Each follower builds both books independently and keeps its own order clock.
import {publish,follow} from '../zerbit-competition/public-feed.mjs'
const dir='/run/zerbit-article-shadow'
const path=dir+'/market.sock'
export function publicSource(){
 return process.env.RUNTIME_DIRECTORY===dir?publish(path):null
}
export function marketReader(meta,url,endpoint){
 if(!endpoint&&process.env.PULSE_LEGACY_SHARED!=='1')return new WebSocket(url)
 const ws=follow(meta,url,endpoint??path,true)
 // follow.close() is normally silent. These legacy loops rely on a close
 // event to clear timers, invalidate active limits and start a fresh snapshot.
 const reader={
  get readyState(){return ws.readyState},
  get source(){return ws.source},
  send(msg){ws.send(msg)},
  close(){
   if(ws.readyState===3)return
   ws.close()
   queueMicrotask(()=>reader.onclose?.())
  }
 }
 ws.onopen=()=>reader.onopen?.()
 ws.onmessage=e=>reader.onmessage?.(e)
 ws.onclose=()=>reader.onclose?.()
 return reader
}
