// Paper ledger only. No market connections and no independent decision timer.
import {DatabaseSync} from 'node:sqlite'
import fs from 'node:fs'
import net from 'node:net'
import {routes,variants,isV3,ledgerId,project,walletTrade} from './common.mjs'
import {socketPath} from './decision-feed.mjs'
import {stats} from './paired-core.mjs'
import {summarize,lags} from './shadow-rules.mjs'

const dir=process.env.STATE_DIRECTORY,service=process.argv[2]
if(!dir||!Object.hasOwn(routes,service))throw Error('missing paper ledger or route')
const model=routes[service],fast=model.endsWith('Fast')
if(!fs.existsSync(dir+'/paper.sqlite'))throw Error('missing original paper account')
const db=new DatabaseSync(dir+'/paper.sqlite')
db.exec('PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL')
const meta=JSON.parse(db.prepare('SELECT data FROM meta WHERE id=1').get().data)
if(!meta.paper||meta.version!==(isV3(model)?3:4))throw Error('wrong paper account')
const save=db.prepare('UPDATE meta SET data=? WHERE id=1')
const put=db.prepare('INSERT INTO samples(id,data) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data')
// The original evidence is retained only in SQLite. Avoid carrying every
// print, level, mark, oracle report and message through each refresh.
const get=db.prepare('SELECT data FROM samples WHERE id=?')
const original=id=>{
  const record=get.get(id)
  return record?JSON.parse(record.data):undefined
}
function compact(r){
  const keep={at:r.at,start:r.start,side:r.side,leg:r.leg,payouts:r.payouts,settledMs:r.settledMs}
  if(isV3(model)){
    Object.assign(keep,{ask:r.ask?.slice(0,1),bid:r.bid?.slice(0,1),rate:r.rate,order:r.order})
    for(const k of lags){
      const tr=r[k]
      if(tr)keep[k]={fill:tr.fill,ms:tr.ms,reason:tr.reason}
    }
  }else{
    keep.cashSkips=r.cashSkips
    for(const key of (model==='late'?['trade',...Object.values(variants)]:['trade'])){
      if(r[key])keep[key]={fill:r[key].fill}
    }
  }
  return keep
}
const rows=new Map(),previous=[]
for(const {id,data} of db.prepare('SELECT id,data FROM samples').iterate()){
  const r=JSON.parse(data)
  if(!r.commonId&&!r.payouts)previous.push([id,r])
  rows.set(id,compact(r))
}
let summary,lastClock=0
const timing=dir+'/timing.csv'
if(fs.existsSync(timing)){
  const fd=fs.openSync(timing,'r')
  try{
    const size=fs.fstatSync(fd).size
    const buf=Buffer.alloc(Math.min(size,512))
    fs.readSync(fd,buf,0,buf.length,size-buf.length)
    lastClock=Number(buf.toString().trim().split('\n').at(-1).split(',')[0])||0
  }finally{fs.closeSync(fd)}
}
function totals(){
  const list=[...rows.values()].sort((a,b)=>a.at-b.at)
  if(isV3(model))return {...summarize(list),combined175:stats(list,175)}
  if(model!=='late')return stats(list,'trade')
  return Object.fromEntries(Object.entries(variants).map(([name,k])=>[k,stats(list.filter(r=>r.leg!=='late'||r[k])
    .map(r=>r.leg==='late'?{...r,trade:r[k]}:{...r,trade:walletTrade(r,name,r.trade)}),'trade')]))
}
function apply({start,started,paid,status,after,more,rows:changes,clocks}){
  if(started!==meta.started||!Number.isSafeInteger(start)||start%300||
     (meta.common&&meta.common.start!==start)||after<(meta.common?.after??0))
    throw Error('mismatched paper history')
  let revision=meta.common?.after??0
  const updates=new Map()
  for(const [id,r] of previous){
    if(!rows.get(id).payouts&&paid[r.condition])updates.set(id,{...r,...paid[r.condition]})
  }
  for(const r of changes){
    if(r.start<start||!Number.isSafeInteger(r.rev)||r.rev<=revision||r.rev>after)throw Error('invalid revision')
    revision=r.rev
    const id=ledgerId(model,r)
    updates.set(id,project(model,r,updates.get(id)??original(id)))
  }
  if(!meta.common||after!==meta.common.after||updates.size){
    db.exec('BEGIN IMMEDIATE')
    try{
      for(const [id,r] of updates)put.run(id,JSON.stringify(r))
      meta.common={start,after,model}
      save.run(JSON.stringify(meta))
      db.exec('COMMIT')
    }catch(error){db.exec('ROLLBACK');throw error}
    for(const [id,r] of updates)rows.set(id,compact(r))
    if(updates.size)summary=null
  }
  if(more)return
  let log=''
  for(const tick of clocks)if(tick[0]>lastClock){lastClock=tick[0];log+=tick.join(',')+'\n'}
  if(log)fs.appendFileSync(dir+'/timing.csv',log)
  summary??=totals()
  const next={...status,started:meta.started,transport:'shared',source:fast?'btcusdt@trade':'btcusdt@kline_1s',
    rows:rows.size,summary,common:meta.common,sourceSkips:status.skips,sourceFaults:status.faults,
    skips:meta.skips,faults:meta.faults}
  if(fast){next.spotRx=status.fastRx;next.spotLag=status.fastLag}
  if(model.endsWith('Gravia'))next.twap=status.oracle
  if(model==='late')next.lateCount=[...rows.values()].filter(r=>r.leg==='late').length
  fs.writeFileSync(dir+'/status.tmp',JSON.stringify(next)+'\n',{mode:0o600,flush:true})
  fs.renameSync(dir+'/status.tmp',dir+'/status.json')
}
let stopping=false,client
function connect(){
  const s=client=net.createConnection(socketPath)
  s.on('connect',()=>s.write(JSON.stringify({service,lastClock,after:meta.common?.after??0})+'\n'))
  s.setTimeout(20000,()=>s.destroy())
  s.setEncoding('utf8')
  let buffer=''
  s.on('data',chunk=>{
    buffer+=chunk
    if(buffer.length>16000000)throw Error('oversize paper frame')
    const messages=buffer.split('\n')
    buffer=messages.pop()
    for(const line of messages)apply(JSON.parse(line))
  })
  s.on('error',()=>s.destroy())
  s.on('close',()=>{if(!stopping)setTimeout(connect,1000)})
}
process.on('SIGTERM',()=>{stopping=true;client?.destroy();db.close();process.exit(0)})
connect()
