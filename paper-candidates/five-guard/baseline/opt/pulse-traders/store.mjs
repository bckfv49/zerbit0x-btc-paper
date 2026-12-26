import {unknownStatus} from '../zerbit-competition/unknown.mjs'
import {sameMarket,validTokens} from '../zerbit-competition/outcome.mjs'
import {trace,recordingEnabled} from '../zerbit-competition/recorder.mjs'
import {DatabaseSync} from 'node:sqlite'
import {ids,specs,deposit,delay,round} from './rules.mjs'
import {hold,initial,check,interrupt,risk,resolve,day} from './engine.mjs'
export class Store{
 constructor(file,config,now){
  if(config.paper!==true||config.version!==1||config.deposit!==deposit||config.delay!==delay||!Number.isInteger(config.start)||config.start%300)throw Error('paper config')
  this.config=config
  const db=this.db=new DatabaseSync(file)
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=2000; CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT NOT NULL); CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY, state TEXT NOT NULL); CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY, id TEXT, slug TEXT, ms INTEGER, kind TEXT, data TEXT); CREATE TABLE IF NOT EXISTS closed(id TEXT, slug TEXT, t INTEGER, net REAL, n INTEGER, PRIMARY KEY(id,slug)); CREATE INDEX IF NOT EXISTS by_end ON closed(id,t)')
  this.putmeta=db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)')
  this.save=db.prepare('INSERT OR REPLACE INTO accounts VALUES(?,?)')
  this.log=db.prepare('INSERT INTO events(id,slug,ms,kind,data) VALUES(?,?,?,?,?)')
  this.closeout=db.prepare('INSERT INTO closed VALUES(?,?,?,?,?)')
  const lock=JSON.stringify({config,specs})
  const get=k=>db.prepare('SELECT v FROM meta WHERE k=?').get(k)?.v
  const stored=get('config')
  if(stored&&stored!==lock)throw Error('refuse incompatible paper config')
  this.a={};this.events=[];this.dirty=new Set();this.finished=[];this.gaps=JSON.parse(get('gaps')||'[]')
  const last=Number(get('heartbeat'))
  if(last&&now>last+12000&&now>config.start*1000){
   this.gaps.push([Math.max(config.start,Math.floor(last/1000)),Math.ceil(now/1000),'пауза симуляции'])
   this.trace('gap',{reason:'heartbeat',last},now)
  }
  this.series={}
  for(const id of ids){
   const v=db.prepare('SELECT state FROM accounts WHERE id=?').get(id)
   if(Boolean(v)!==Boolean(stored))throw Error('incomplete paper ledger')
   const a=this.a[id]=v?JSON.parse(v.state):initial()
   const closed=db.prepare('SELECT t,sum(net) as net,sum(n) as n FROM closed WHERE id=? GROUP BY t ORDER BY t').all(id)
   this.series[id]=new Map(closed.map(r=>[r.t,[r.t,round(r.net),r.n]]))
   if(Math.abs(closed.reduce((s,r)=>s+r.net,0)-a.total)>1e-5)throw Error('balance mismatch')
   for(const p of Object.values(a.markets))this.interrupt(id,p,'interrupted',now)
   this.dirty.add(id)
  }
  this.lock=lock;this.flush(now)
 }
 trace(kind,data,now){return trace('pulse-traders',kind,data,now)}
 interrupt(id,p,why,now,filter){
  return interrupt(p,why,now,this.rec(id),filter)
 }
 rec(id){return (p,now,kind,v)=>{
  this.metrics?.observe(id,p,now,kind,v)
  this.events.push([id,p.slug,now,kind,JSON.stringify(v)]);this.dirty.add(id)
 }}
 flush(heartbeat=0){
  if(!this.dirty.size&&!heartbeat)return
  const db=this.db
  db.exec('BEGIN IMMEDIATE')
  try{
   if(heartbeat){
    this.putmeta.run('config',this.lock)
    this.putmeta.run('heartbeat',String(heartbeat))
    this.putmeta.run('gaps',JSON.stringify(this.gaps))
    for(const id of ids)this.dirty.add(id)
   }
   this.metrics?.persist()
   for(const id of this.dirty){
    check(this.a[id],id);this.save.run(id,JSON.stringify(this.a[id]))
   }
   for(const row of this.events)this.log.run(...row)
   for(const row of this.finished)this.closeout.run(...row)
   db.exec('COMMIT')
  }catch(e){db.exec('ROLLBACK');throw e}
  // Persisted events are the source of truth. A rolled-back write cannot
  // appear in the research stream as a fill, payout or placement.
  if(recordingEnabled)for(const [model,slug,ms,kind,json] of this.events)
   this.trace(kind,{model,slug,...JSON.parse(json)},ms)
  this.events=[];this.dirty.clear();this.finished=[]
 }
 finish(m,winner,now,keepSplit=false){
  for(const [id,a] of Object.entries(this.a)){
   if(keepSplit&&id==='split')continue
   const p=a.markets[m.slug]
   if(!p)continue
   if(!sameMarket(p,m)){
    this.trace('reject',{model:id,slug:m.slug,reason:'resolution_identity'},now)
    continue
   }
   this.interrupt(id,p,'unverified_close',now)
   if(p.unknownOrders?.length){
    this.trace('reject',{model:id,slug:m.slug,reason:'unresolved_reserve'},now)
    continue
   }
   const [t,net,n]=resolve(a,m.slug,winner,now,this.rec(id))
   if(!n)continue
   this.finished.push([id,p.slug,t,net,n])
   const [_,old,qty]=this.series[id].get(t)||[t,0,0]
   this.series[id].set(t,[t,round(old+net),qty+n])
  }
  this.flush()
 }
 release(slug,reason,now){
  for(const id of ids){
   const a=this.a[id],p=a.markets[slug]
   if(!p)continue
   this.interrupt(id,p,reason,now)
   if(p.unknownOrders?.length)continue
   if(!p.executions){delete a.markets[slug];this.dirty.add(id)}
  }
  this.flush()
 }
 pending(now){
  const found=new Map()
  for(const a of Object.values(this.a))for(const p of Object.values(a.markets)){
   if(p.end*1000>now||!p.executions||p.unknownOrders?.length||!validTokens(p.tokens))continue
   if(!found.has(p.slug))found.set(p.slug,{slug:p.slug,end:p.end,condition:p.condition,tokens:p.tokens})
   else if(!sameMarket(found.get(p.slug),p))found.set(p.slug,null)
  }
  return [...found.values()].filter(Boolean)
 }
 status(id,now){
  const a=this.a[id],s=risk(a),p=Object.values(a.markets)
  const points=[...this.series[id].values()].sort((a,b)=>a[0]-b[0])
  const balance=round(deposit+a.total),net=a.day===day(now)?a.dayNet:0
  return {quality:this.metrics?.report(id,now),started:this.config.start*1000,points,balance,available:round(s.free),open:round(s.debit),held:round(s.waiting),
   ...unknownStatus(p.flatMap(k=>(k.unknownOrders||[]).map(o=>({
    reason:o.unknownReason,at:o.placed,since:o.unknownAt,held:hold(o,k.rate),sellShares:o.sell?o.left:0
   }))),now,balance),
   unknown:p.reduce((n,k)=>n+(k.unknownOrders?.length||0),0),
   orders:p.reduce((n,k)=>n+k.orders.length,0),pending:p.reduce((n,k)=>n+k.executions,0),
   gaps:this.gaps,attempts:a.attempts,filled:a.filled,maker:a.maker,taker:a.taker,miss:a.miss,fees:a.fees,
   equivalent:a.equivalent,merged:a.merged,volume:a.volume,blocks:a.blocks,windows:a.windows,dayNet:net,
   reason:a.reason,counts:a.counts,exits:a.exit,periods:specs[id][1]}
 }
}
