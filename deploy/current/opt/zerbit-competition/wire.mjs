// Read-only WSS transport. One helper per process. No wallet access or order API.
import {spawn} from 'node:child_process'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
const bin=fileURLToPath(new URL('../pulse-wire/pulse-wire',import.meta.url))
const bytes=process.env.PULSE_WIRE_BYTES!=='off'
const enabled=process.env.PULSE_WIRE!=='js'&&existsSync(bin)
const dublin=process.env.PULSE_DUBLIN_LINK==='1'
export const marketUrl=dublin?'wss://nex-gateway.prod.defi.euw2.polymarket.sh/ws/market':'wss://ws-subscriptions-clob.polymarket.com/ws/market'
const head=17,max=2*1024*1024
export class Decoder{
  constructor(onFrame,invalid,bytes=false){this.onFrame=onFrame;this.invalid=invalid;this.bytes=bytes}
  // Fast path borrows directly from a complete pipe chunk. Split frames
  // receive one bounded allocation after validating the entire header.
  emit(b,pos,end){
    const id=b.readUInt32LE(pos+4),kind=b[pos+16]
    const received=b.readUInt32LE(pos+8)+4294967296*b.readUInt32LE(pos+12)
    const raw=this.bytes&&kind===2?b.subarray(pos+head,end):b.toString('utf8',pos+head,end)
    this.onFrame(id,kind,raw,received)
  }
  read(chunk){
    let pos=0
    while(pos<chunk.length){
      if(this.partial){
        const dst=this.partial
        const n=Math.min(dst.length-this.used,chunk.length-pos)
        chunk.copy(dst,this.used,pos,pos+n)
        this.used+=n;pos+=n
        if(this.used<dst.length)return
        if(dst.length===head){
          const size=dst.readUInt32LE(0)
          if(size>max||dst[16]<1||dst[16]>3)return this.invalid()
          if(size){
            this.partial=Buffer.allocUnsafe(head+size)
            dst.copy(this.partial)
            continue
          }
        }
        this.partial=null
        this.emit(dst,0,dst.length)
        continue
      }
      const left=chunk.length-pos
      let length=head
      if(left>=head){
        const size=chunk.readUInt32LE(pos),kind=chunk[pos+16]
        if(size>max||kind<1||kind>3)return this.invalid()
        length+=size
        if(left>=length){
          this.emit(chunk,pos,pos+length)
          pos+=length
          continue
        }
      }
      this.partial=Buffer.allocUnsafe(length)
      this.used=chunk.copy(this.partial,0,pos)
      return
    }
  }
}
const totals={starts:0,losses:0,opens:0,errors:0,frames:0,within1ms:0,over20ms:0,worstMs:0,jsFallback:0}
// Rust reports a bounded category, never expose a payload, token or URL.
const errorsByReason={},errorsBySource={}
const reasons=new Set(['closed','normal','resolved','retry_1013','read','capacity','timeout','connect','standby','ping','pong','subscribe'])
const sessions=new Map()
let current,seq=0,retry=0
export function wireInfo(){
 return {...totals,errorsByReason:{...errorsByReason},errorsBySource:{...errorsBySource},route:dublin?'dublin':'public',enabled,bytes,connected:sessions.size,helper:!!current,retry}
}
function end(s,reason){
 if(!sessions.delete(s.id))return
 s.readyState=3
 s.onclose?.({wireReason:reason})
}
function incoming(id,kind,data,received){
 const s=sessions.get(id)
 if(!s)return
 if(kind===1){
   totals.opens++
   s.readyState=1
   s.onopen?.()
 }else if(kind===3){
   const reason=reasons.has(data)?data:'other'
   const source=s.source
   if(reason==='resolved'&&source==='market'){
     totals.resolved=(totals.resolved??0)+1
     return end(s,reason)
   }
   errorsByReason[reason]=(errorsByReason[reason]??0)+1
   errorsBySource[source]=(errorsBySource[source]??0)+1
   totals.lastError={source,reason,at:received,opened:s.readyState===1,lifeMs:received-s.created}
   totals.errors++;end(s,reason)
 }else if(s.readyState===1){
   const lag=Date.now()-received
   totals.frames++
   if(lag<=1)totals.within1ms++
   if(lag>20)totals.over20ms++
   if(lag>totals.worstMs)totals.worstMs=lag
   // Preserve the actual application observation time. No backdating signals.
   s.onmessage?.({data,received})
 }
}
function helper(){
 if(current)return current
 const child=current=spawn(bin,[],{stdio:['pipe','pipe','ignore'],env:dublin?{PULSE_DUBLIN_LINK:'1'}:{},windowsHide:true})
 totals.starts++
 const fail=()=>{
   if(child!==current)return
   current=null;totals.losses++;retry=Date.now()+30000
   child.kill()
   for(const s of [...sessions.values()])end(s)
 }
 const decoder=new Decoder(incoming,fail,bytes)
 child.stdout.on('data',chunk=>{if(child===current)decoder.read(chunk)})
 for(const stream of [child,child.stdin,child.stdout])stream.on('error',fail)
 child.on('exit',(code,signal)=>{totals.exitCode=code??signal;fail()})
 child.stdout.on('end',fail)
 return child
}
export function transport(url,kind,mode='js'){
 if(mode!=='rust'||!enabled||Date.now()<retry){
   if(mode==='rust')totals.jsFallback++
   return new WebSocket(url)
 }
 const c=helper()
 const id=++seq
 const source=/^(market|park|trade|candle)(?: |$)/.exec(kind)?.[1]??'other'
 const socket={id,source,created:Date.now(),rust:true,readyState:0,send(){/* subscriptions and keepalives are native */},
  wake(){
    if(!sessions.has(id)||current!==c||this.readyState!==1)return false
    c.stdin.write(id+' wake\n')
    return true
  },
  close(){
    if(!sessions.delete(id))return
    this.readyState=3
    if(current===c)c.stdin.write(id+' close\n')
  }}
 sessions.set(id,socket)
 c.stdin.write(id+' '+kind+'\n')
 return socket
}
