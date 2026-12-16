import net from 'node:net'
import fs from 'node:fs'
import {routes,belongs} from './common.mjs'

// A private read-only channel. Replay uses committed row revisions, including
// corrections to previously seen partial fills, marks and market settlements.
export const socketPath=process.env.PAPER_CHANNEL||'/run/zerbit-competition/decisions.sock'
export function feed(rows,opening,path=socketPath,group='zerbit-books'){
  const clients=new Set()
  let latest=null
  const recent={fast:[],candle:[]}
  function send(s){
    if(!latest||s.destroyed||!s.model||s.waiting)return
    if(s.writableLength>1024*1024)return s.destroy()
    const {status,revision,clocks}=latest
    if(s.after>revision)return s.destroy()
    const pending=s.after===revision?[]:rows.page?rows.page(s.model,s.after,revision):rows.filter(r=>r.commonId&&r.rev>s.after&&r.rev<=revision&&belongs(s.model,r))
    pending.sort((a,b)=>a.rev-b.rev)
    const more=pending.length>100
    const page=pending.slice(0,100).map(row=>{
      const {queue,half,thin,slowHalf,depth,...r}=row
      return r
    })
    const after=more?page.at(-1).rev:revision
    const packet={start:opening.start,started:opening.started[s.service],paid:opening.paid,
      status,after,more,rows:page,clocks:more?[]:clocks[s.model.endsWith('Fast')?'fast':'candle'].filter(t=>t[0]>s.lastClock)}
    s.after=after
    if(packet.clocks.length)s.lastClock=packet.clocks.at(-1)[0]
    s.waiting=true
    s.write(JSON.stringify(packet)+'\n',()=>{
      s.waiting=false
      if(more||latest.revision>after)send(s)
    })
  }
  const server=net.createServer(s=>{
    if(clients.size>=16){s.destroy();return}
    clients.add(s)
    s.on('close',()=>clients.delete(s))
    s.on('error',()=>s.destroy())
    s.setTimeout(15000,()=>s.destroy())
    s.setEncoding('utf8')
    let buffer=''
    s.on('data',data=>{
      buffer+=data
      if(s.model||buffer.length>300)return s.destroy()
      if(!buffer.endsWith('\n'))return
      try{
        const {service,after,lastClock=0}=JSON.parse(buffer)
        if(!Object.hasOwn(routes,service)||!Number.isSafeInteger(after)||after<0)return s.destroy()
        s.service=service;s.model=routes[service];s.after=after;s.lastClock=lastClock
        send(s)
      }catch{s.destroy()}
    })
  })
  server.listen(path,()=>{
    if(group&&path==='/run/zerbit-competition/decisions.sock'){
      const line=fs.readFileSync('/etc/group','utf8').split('\n').find(x=>x.startsWith(group+':'))
      if(!line)throw Error('missing reader group')
      fs.chownSync(path,process.getuid(),Number(line.split(':')[2]))
    }
    if(process.platform!=='win32')fs.chmodSync(path,0o660)
  })
  return {server,broadcast(status,revision,clocks){
    for(const k of Object.keys(recent))recent[k]=recent[k].concat(clocks[k]).slice(-120)
    latest={status,revision,clocks:recent}
    for(const s of clients)send(s)
  },close(){for(const s of clients)s.destroy();server.close()}}
}
