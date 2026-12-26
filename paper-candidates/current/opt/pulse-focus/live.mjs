// Public market decisions via the local read-only socket. No Internet or order API.
import fs from 'node:fs'
import net from 'node:net'
import {Ledger} from './ledger.mjs'
import {configs} from './rules.mjs'
import {Oracle} from './oracle.mjs'
const dir=process.env.STATE_DIRECTORY
if(!dir||process.env.PAPER_ONLY!=='1'||!dir.endsWith('/pulse-focus'))throw Error('paper service only')
const config=JSON.parse(fs.readFileSync('start.json','utf8'))
const {start}=config
const path=dir+'/paper.sqlite'
if(!fs.existsSync(path)&&fs.existsSync(dir+'/status.json'))throw Error('refuse missing paper ledger')
const oracle=new Oracle('twap60.jsonl')
const db=new Ledger(path,config,oracle.reports)
const gaps=db.get('gaps')||[],last=db.get('heartbeat')
if(last&&Date.now()-last>15000&&Date.now()>start*1000){
 gaps.push([Math.max(start,Math.floor(last/1000)),Math.ceil(Date.now()/1000),'пауза обработки, сверка с журналом'])
 db.set('gaps',gaps)
}
const streams=new Map(),faults={}
let stopping=false
for(const [id,[,service]] of Object.entries(configs)){
 if(!streams.has(service))streams.set(service,{ids:[],pulse:null,socket:null,ok:false})
 streams.get(service).ids.push(id)
}
function connect(service,stream){
 if(stopping)return
 const s=stream.socket=net.createConnection('/run/zerbit-competition/decisions.sock')
 const ids=stream.ids
 s.on('connect',()=>{
  const after=Math.min(...ids.map(id=>db.after(id)))
  s.write(JSON.stringify({service,after,lastClock:Date.now()})+'\n')
 })
 s.setTimeout(18000,()=>s.destroy())
 s.setEncoding('utf8')
 let buffer=''
 s.on('data',chunk=>{
  buffer+=chunk
  if(buffer.length>16000000)return s.destroy()
  const lines=buffer.split('\n');buffer=lines.pop()
  for(const line of lines){
   const packet=JSON.parse(line)
   if(ids.includes('repG')&&packet.rows.length){
    try{oracle.poll(Date.now())}catch{faults.oracle=(faults.oracle||0)+1;oracle.invalidate()}
   }
   for(const id of ids)if(db.after(id)<packet.after)db.mirror(id,packet)
   if(!packet.more){stream.pulse=packet.status;stream.ok=true}
  }
 })
 s.on('error',()=>s.destroy())
 s.on('close',()=>{
  stream.ok=false
  if(!stopping){
   faults[service]=(faults[service]||0)+1
   setTimeout(()=>connect(service,stream),2000)
  }
 })
}
for(const [name,v]of streams)connect(name,v)
function report(){
 const now=Date.now(),accounts={}
 for(const [id,[label,service]]of Object.entries(configs)){
  const {pulse,ok}=streams.get(service)
  const time=pulse?.time||0
  accounts['focus|'+label]={...db.state(id),time,gaps,source:'shared',connected:ok&&now-time<15000,
   ready:ok&&now-time<15000&&!!pulse?.ready,age:pulse?.age??null}
 }
 const status={version:1,paper:true,accounts,now,start,faults}
 const temp=dir+'/status.tmp'
 fs.writeFileSync(temp,JSON.stringify(status)+'\n',{mode:0o600})
 fs.renameSync(temp,dir+'/status.json')
 db.set('heartbeat',now)
}
const heartbeat=setInterval(report,4000)
function shutdown(){
 stopping=true;clearInterval(heartbeat)
 for(const x of streams.values())x.socket.destroy()
 report();db.close();process.exit(0)
}
process.on('SIGINT',shutdown);process.on('SIGTERM',shutdown)
report()

