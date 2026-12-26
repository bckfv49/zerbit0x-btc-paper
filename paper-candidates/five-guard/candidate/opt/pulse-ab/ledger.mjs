import {unknownStatus} from '../zerbit-competition/unknown.mjs'
import {applyFrozen} from './execution.mjs'
import {telemetry} from '../zerbit-competition/write-batch.mjs'
import {DatabaseSync} from 'node:sqlite'
import assert from 'node:assert/strict'
import {all,name,exposure} from './rules.mjs'
// Second barrier: a new caller cannot make a diagnostic reason final by
// just setting a flag. Each path still has to validate its own evidence.
const finalReasons=new Set(['post_only','miss','depth_consumed','off_tick',
 'feed','adverse','probability','ttl','taken','filled'])
const round=n=>Math.round(n*1e8)/1e8
const empty=()=>({balance:4114,points:[],attempts:0,filled:0,maker:0,taker:0,fees:0,volume:0,miss:0})
export class Ledger{
 constructor(path,cfg){
  assert(cfg.paper===true&&cfg.start%300===0&&cfg.deposit===4114)
  const db=this.db=new DatabaseSync(path)
  db.exec(`PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL;PRAGMA busy_timeout=2000;
   CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY,data TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS orders(id INTEGER PRIMARY KEY,model TEXT,market INT,at INT,body TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS by_window ON orders(market);
   CREATE TABLE IF NOT EXISTS outcomes(market INTEGER PRIMARY KEY,ms INT,body TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS release_inbox(k INTEGER PRIMARY KEY,body TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS marks(id INTEGER,part INT,h INT,model TEXT,q REAL,mid REAL,price REAL,delta REAL,gap REAL,ms INT,PRIMARY KEY(id,part,h));
   CREATE TABLE IF NOT EXISTS regimes(start INTEGER PRIMARY KEY,gate TEXT NOT NULL)`)
  this.config=cfg
  const tag=JSON.stringify([cfg,all]),saved=db.prepare('select data from meta where k=?').get('profile')
  if(!saved){
   assert(!db.prepare('select id from orders limit 1').get())
   db.prepare('insert into meta values (?,?)').run('profile',tag)
  }else assert.equal(saved.data,tag)
  this.save=db.prepare('update orders set body=? where id=?')
  this.add=db.prepare('insert into orders(model,market,at,body) values(?,?,?,?)')
  this.note=db.prepare('insert or ignore into marks values(?,?,?,?,?,?,?,?,?,?)')
  this.updateMark=db.prepare('update marks set ms=?,delta=?-price,gap=?-mid where id=? and part=? and h=?')
  this.aggregateMarks=db.prepare(`select count(delta) n,count(*)-count(delta) miss,coalesce(sum(case when delta is not null then q end),0) vol,
    100*sum(q*delta)/sum(case when delta is not null then q end) mark,100*sum(q*gap)/sum(case when gap is not null then q end) move,
    100*sum(case when gap< -1e-8 then q else 0 end)/sum(case when gap is not null then q end) bad
    from marks where ms is not null and model=? and h=?`)
  this.report=Object.fromEntries(all.map(a=>[a.id,empty()]))
  this.markCache={}
  this.open=[];this.todo=[];this.disputed=[]
  const results=new Map(db.prepare('select * from outcomes').all().map(r=>[r.market,JSON.parse(r.body)]))
  for(const z of db.prepare('select * from orders order by id').all()){
   const o=JSON.parse(z.body);o.id=z.id
   assert.equal(o.model,z.model)
   this.report[o.model].attempts++
   if(!results.has(o.market))this.open.push(o)
   else this.count(o,results.get(o.market))
  }
  // Redo exactly the stored proof(s) before classifying any remaining interrupted order.
  for(const entry of db.prepare('select * from release_inbox order by k').all())
   this.applyBatch(entry.k,JSON.parse(entry.body))
  for(const o of this.open)if(o.waiting||o.live){
   o.uncertainReserve=this.reserve(o)
   o.unknown=true
   if(o.placedStep!=null)o.unknownAt=Date.now()
   this.end(o,o.placedStep!=null?'interrupted':'unknown')
  }
  // Rebuild pending marks once, including any that were just replayed.
  this.todo.length=0
  const orderById=db.prepare('select body from orders where id=?')
  for(const z of db.prepare('select id,part,h,model,ms from marks where ms is null').all()){
   const row=orderById.get(z.id)
   const o=JSON.parse(row.body)
   this.todo.push({...z,target:o.prints[z.part].ms+z.h*1000,side:o.side,start:o.market})
  }
 }
 releaseBatch(rows){
  if(this.halted)throw Error('paper ledger halted')
  try{
   // FULL synchronous WAL commits the entire input before any order can change.
   const body=JSON.stringify(rows)
   const {lastInsertRowid}=this.db.prepare('insert into release_inbox(body) values(?)').run(body)
   this.applyBatch(lastInsertRowid,JSON.parse(body))
  }catch(e){this.halted=true;throw e}
 }
 applyBatch(key,rows){
  const todoLength=this.todo.length
  const saved=this.open.filter(o=>rows.some(r=>r.id===o.id)).map(o=>[o,structuredClone(o)])
  const db=this.db
  db.exec('BEGIN IMMEDIATE')
  try{
   applyFrozen(this,rows)
   assert.equal(db.prepare('delete from release_inbox where k=?').run(key).changes,1)
   db.exec('COMMIT')
  }catch(e){
   if(db.isTransaction)db.exec('ROLLBACK')
   this.todo.length=todoLength
   for(const [o,old] of saved){
    for(const k of Object.keys(o))delete o[k]
    Object.assign(o,old)
   }
   throw e
  }
 }
 regime(start){
  const before=this.db.prepare('select gate from regimes where start=?').get(start)
  if(before)return JSON.parse(before.gate)
  let v=null,source
  try{
   source=new DatabaseSync('/run/ab-source/reaction-v1.sqlite',{readOnly:true})
   v=source.prepare('select market,decided,samples,edge from gates where market=? and decided>=? and decided<?').get(start,start-90,start)||null
  }catch{v=null}finally{source?.close()}
  // Freeze even when missing. A late write must never change this decision.
  this.db.prepare('insert into regimes values(?,?)').run(start,JSON.stringify(v))
  return v
 }
 active(id,start){return this.open.filter(o=>o.model===id&&o.market===start)}
 reserve(o){return o.unknown?o.uncertainReserve:o.waiting?o.reserve:(o.cost+(o.live?(o.order.shares-o.qty)*o.order.maxPrice:0))}
 available(id){
  const balance=this.disputed.reduce((v,o)=>o.model===id?v-o.held:v,this.report[id].balance)
  return this.open.reduce((a,o)=>o.model===id?a-this.reserve(o):a,balance)
 }
 post(a,m,at,sec,i){
  if(this.halted||this.disputed.some(o=>o.market===m.start&&o.model===a.id)||this.active(a.id,m.start).some(o=>o.unknown))return
  const reserve=exposure(i.order,m.rate)
  if(this.available(a.id)<reserve)return
  assert(m.start>=this.config.start&&sec>=0&&sec<300&&Math.floor(at/300000)*300===m.start)
  const o={...i,model:a.id,at,sec,market:m.start,rate:m.rate,condition:m.condition,tokens:m.tokens,min:m.min,
   release:at+a.delay,waiting:true,reserve,qty:0,cost:0,gross:0,fees:0,prints:[]}
  o.id=Number(this.add.run(a.id,m.start,at,JSON.stringify(o)).lastInsertRowid)
  this.report[a.id].attempts++;this.open.push(o)
  return o
 }
 put(o){assert.equal(this.save.run(JSON.stringify(o),o.id).changes,1)}
 end(o,reason,{confirmed=false,at=Date.now()}={}){
  if(this.halted)return
  // Includes Channel.clear, live makers and replay, not just taker proofs.
  // Never release already disputed exposure on a second end notification.
  if(o.unknown&&o.ended)return
  if(o.placedStep!=null&&!(confirmed===true&&finalReasons.has(reason))&&!o.unknown){
   const rest=o.live||o.qty>0&&o.partial
   o.uncertainReserve=rest?o.cost+Math.max(0,o.order.shares-o.qty)*o.order.maxPrice:o.reserve
   o.unknown=true
   o.unknownAt=at
  }
  o.live=o.waiting=false;o.ended=reason
  this.put(o)
 }
 hit(o,z){
  assert(z.qty>0&&z.gross>0&&z.fee>=0&&Math.abs(z.gross+z.fee-z.cost)<.00001)
  assert(z.gross/z.qty<=o.order.maxPrice+1e-8&&o.cost+z.cost<o.reserve+.00001)
  assert(o.order.shares?o.qty+z.qty<=o.order.shares+1e-8:o.gross+z.gross<=o.order.dollars+1e-8)
  o.qty+=z.qty;o.gross+=z.gross;o.cost+=z.cost;o.fees+=z.fee
 }
 maker(o,ms,n,mid,nested=false,received=ms){
  const part=o.prints.length,price=o.order.maxPrice,value=n*price
  assert(o.live&&ms>=o.release&&ms<o.until&&n>0)
  if(!nested)this.db.exec('begin immediate')
  try{
   this.hit(o,{qty:n,gross:value,fee:0,cost:value})
   o.prints.push({ms,n,price,mid})
   if(o.qty+.009999>=o.order.shares){
    if(o.placedStep!=null&&o.order.shares-o.qty>1e-8)this.end(o,'dust_remainder',{at:received})
    else this.end(o,'filled',{confirmed:true})
   }
   else this.put(o)
   for(const h of [5,15,30]){
    this.note.run(o.id,part,h,o.model,n,mid,price,null,null,null)
    this.todo.push({id:o.id,part,h,model:o.model,target:ms+h*1000,side:o.side,start:o.market})
   }
   if(!nested)this.db.exec('commit')
  }catch(e){if(!nested&&this.db.isTransaction)this.db.exec('rollback');throw e}
 }
 measure(now,quote){
  if(!this.todo.length)return
  if(!this.todo.some(t=>t.target<=now))return
  const done=[]
  this.todo=this.todo.filter(t=>{
   if(t.target>now)return true
   const m=now<=t.target+500?quote(t.start,t.side,t.target,now):null
   if(m==null&&now<=t.target+500)return true
   done.push([now,m,m,t.id,t.part,t.h])
   delete this.markCache[t.model]
   return false
  })
  if(done.length)telemetry(this.db,()=>{
   this.db.exec('BEGIN IMMEDIATE')
   try{
    for(const args of done)this.updateMark.run(...args)
    this.db.exec('COMMIT')
   }catch(error){if(this.db.isTransaction)this.db.exec('ROLLBACK');throw error}
  })
 }
 quality(id){
  if(this.markCache[id])return this.markCache[id]
  const marks={}
  for(const h of [5,15,30]){
   const z=this.aggregateMarks.get(id,h)
   marks[h]=z
  }
  return this.markCache[id]={from:this.config.start*1000,marks}
 }
 count(o,r){
  const a=this.report[o.model]
  // An official outcome settles only confirmed quantity. The unknown
  // remainder is reconstructed from the durable order even after payout.
  if(o.unknown){
   this.disputed.push({id:o.id,model:o.model,market:o.market,held:o.uncertainReserve-o.cost,at:o.at,since:o.unknownAt,reason:o.ended})
   if(!o.qty)return
  }
  if(!o.qty){a.miss++;return}
  assert(r.condition===o.condition&&[0,1].includes(r.side)&&r.ms>=(o.market+300)*1000)
  a.filled++;a.fees+=o.fees;a.volume+=o.gross
  if(o.prints.length)a.maker++
  if(o.taken)a.taker++
  const net=(o.side===r.side?o.qty:0)-o.cost
  const t=o.market+300
  let row=a.points.at(-1)
  if(row?.[0]!==t){
   row=a.points.find(v=>v[0]===t)
   if(!row){row=[t,0,0];a.points.push(row);if(a.points.at(-2)?.[0]>t)a.points.sort((x,y)=>x[0]-y[0])}
  }
  row[1]+=net;row[2]++;a.balance+=net
 }
 empty(market){
  const rows=this.open.filter(o=>o.market===market)
  if(!rows.length)return
  if(this.halted||rows.some(o=>o.unknown))return
  assert(rows.every(o=>!o.qty&&!o.waiting&&!o.live))
  this.db.prepare('insert into outcomes values (?,?,?)').run(market,Date.now(),JSON.stringify({empty:true}))
  for(const o of rows)this.count(o,null)
  this.open=this.open.filter(o=>o.market!==market)
 }
 settle(m,side,ms,source){
  const rows=this.open.filter(o=>o.market===m.start)
  if(!rows.length)return
  if(this.halted)return
  assert([0,1].includes(side)&&ms>=(m.start+300)*1000&&rows.every(o=>o.condition===m.condition&&!o.live&&!o.waiting))
  const r={condition:m.condition,ms,side,source}
  this.db.prepare('insert into outcomes values (?,?,?)').run(m.start,ms,JSON.stringify(r))
  for(const o of rows)this.count(o,r)
  this.open=this.open.filter(o=>o.market!==m.start)
 }
 state(a,now=Date.now()){
  const v=this.report[a.id],s={...v,open:0,held:0,pending:0,unknown:0}
  const unknowns=[]
  for(const o of this.disputed)if(o.model===a.id){s.unknown++;s.held+=o.held;unknowns.push(o)}
  for(const o of this.open)if(o.model===a.id){
   if(o.unknown){s.unknown++;unknowns.push({reason:o.ended,at:o.at,since:o.unknownAt,held:o.uncertainReserve-o.cost})}
   s.open+=o.cost;s.held+=this.reserve(o)-o.cost
   if(o.qty>0){s.pending++;s.filled++;s.fees+=o.fees;s.volume+=o.gross
    if(o.prints.length)s.maker++;if(o.taken)s.taker++}
   else if(!o.live&&!o.waiting&&!o.unknown)s.miss++
  }
  s.available=round(s.balance-s.open-s.held)
  assert(s.available>=-.00001)
  return {...s,...unknownStatus(unknowns,now,s.balance),started:this.config.start*1000,quality:this.quality(a.id),source:'direct',id:a.id,periods:[300]}
 }
}

