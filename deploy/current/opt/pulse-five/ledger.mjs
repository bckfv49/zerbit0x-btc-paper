import {DatabaseSync} from 'node:sqlite'
import {names,routes,exclude,initial,takers,delay} from './rules.mjs'
const finite=Number.isFinite
const clean=x=>Math.round(x*1e7)/1e7
const valid=c=>/^0x[0-9a-f]{64}$/i.test(c)
function safe(ok){if(!ok)throw Error('paper ledger consistency check failed')}
export class Ledger{
 constructor(path,config){
  const {start,after}=config
  safe(config.paper===true&&config.version===1&&Number.isSafeInteger(start)&&start%300===0&&Number.isSafeInteger(after)&&after>=0)
  const db=this.db=new DatabaseSync(path)
  db.exec('PRAGMA busy_timeout=3000;PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL;'+
    'CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY,v TEXT NOT NULL);'+
    'CREATE TABLE IF NOT EXISTS trades(model TEXT,uid TEXT,start INTEGER,at INTEGER,cond TEXT,state TEXT,reason TEXT,hold REAL,spent REAL,pnl REAL,detail TEXT,PRIMARY KEY(model,uid));'+
    'CREATE INDEX IF NOT EXISTS windows ON trades(model,start);CREATE INDEX IF NOT EXISTS active ON trades(state,cond);')
  this.query=db.prepare('SELECT v FROM meta WHERE k=?')
  this.write=db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)')
  this.start=start
  if(!this.get('config')){
   safe(db.prepare('SELECT count(*) n FROM trades').get().n===0)
   this.tx(()=>{
    this.set('config',config)
    for(const id in names)this.set(id,{name:names[id],balance:initial,after})
   })
  }
  safe(JSON.stringify(config)===JSON.stringify(this.get('config')))
  for(const id in names){
   const meta=this.get(id)
   safe(meta.name===names[id]&&meta.balance===initial)
  }
  this.row=db.prepare('SELECT * FROM trades WHERE model=? AND uid=?')
  this.put=db.prepare('INSERT OR REPLACE INTO trades VALUES (?,?,?,?,?,?,?,?,?,?,?)')
  this.cache={}
  this.tx(()=>{
   for(const row of db.prepare("SELECT * FROM trades WHERE state='sending'").all()){
    const r=JSON.parse(row.detail)
    this.save(row.model,row.uid,{...r,tr:{reason:'interrupted'}})
   }
  })
 }
 tx(fn){
  this.db.exec('BEGIN IMMEDIATE')
  try{const x=fn();this.db.exec('COMMIT');return x}
  catch(e){this.db.exec('ROLLBACK');this.cache={};throw e}
 }
 get(k){const x=this.query.get(k);return x?JSON.parse(x.v):null}
 set(k,v){this.write.run(k,JSON.stringify(v))}
 after(id){return this.get(id).after}
 state(id){
  if(this.cache[id])return this.cache[id]
  const points=this.db.prepare("SELECT start,sum(pnl) AS p,count(*) AS n FROM trades WHERE model=? AND state='paid' GROUP BY start ORDER BY start").all(id).map(v=>[v.start+300,clean(v.p),v.n])
  const stats=this.db.prepare("SELECT coalesce(sum(hold),0) AS reserved,coalesce(sum(pnl),0) AS result,count(*) AS total,sum(state='excluded') AS blocked,sum(state='open' OR (state='partial' AND spent>0)) AS pending,coalesce(sum(CASE WHEN state IN ('open','partial') THEN json_extract(detail,'$.tr.fill.cost') ELSE 0 END),0) AS risk FROM trades WHERE model=?").get(id)
  const {reserved,result,total,blocked,pending,risk}=stats
  const balance=clean(initial+result),available=clean(balance-reserved)
  safe(finite(available)&&available>=-.000001)
  return this.cache[id]={started:this.start*1000,balance,available,open:clean(risk),pending:pending||0,attempts:total-(blocked||0),blocked:blocked||0,points}
 }
 use(id,start){
  return this.db.prepare("SELECT coalesce(max(at),0) AS last,coalesce(sum(spent),0) AS spent,coalesce(sum(spent>0),0) AS count,coalesce(sum(state='sending'),0) AS waiting FROM trades WHERE model=? AND start=? AND state!='excluded'").get(id,start)
 }
 save(id,uid,r){
  const {start,at,condition,side,order,reserve,skip,tr,payouts}=r
  safe(Object.hasOwn(names,id)&&uid&&valid(condition)&&Number.isSafeInteger(start)&&start>=this.start&&start%300===0&&
   Number.isSafeInteger(at)&&Math.floor(at/300000)*300===start&&(side===0||side===1)&&finite(reserve)&&reserve>0)
  let state,hold=0,pnl=0,spent=0
  if(skip)state='excluded'
  else if(!tr){state=routes[id]?'source':'sending';hold=reserve}
  else{
   const f=tr.fill
   if(f){
    safe([f.qty,f.cost,f.gross,f.fee].every(finite)&&f.qty>0&&f.fee>=0&&f.cost>0&&
      f.cost<=reserve+.00001&&Math.abs(f.gross+f.fee-f.cost)<.00001&&
      f.gross/f.qty<=order.maxPrice+1e-7&&(!order.dollars||f.gross<=order.dollars+.000001))
    spent=clean(f.gross);hold=f.cost;state='open'
   }else state='miss'
   if(tr.resting){hold=reserve;state='partial'}
   if(payouts&&f){
    safe(!tr.resting&&payouts.length===2&&payouts.every(p=>Number.isSafeInteger(p)&&p>=0)&&payouts[0]+payouts[1]===1e6)
    pnl=f.qty*payouts[side]/1e6-f.cost;hold=0;state='paid'
   }
  }
  this.put.run(id,uid,start,at,condition,state,skip||tr?.reason||'',hold,spent,pnl,JSON.stringify(r))
  delete this.cache[id]
 }
 mirror(id,packet){
  const meta=this.get(id)
  safe(routes[id]&&Number.isSafeInteger(packet.after)&&packet.after>=meta.after&&packet.start<=this.start)
  if(packet.after===meta.after)return
  this.tx(()=>{
   let rev=meta.after
   for(const r of packet.rows){
    safe(Number.isSafeInteger(r.rev)&&r.rev>rev&&r.rev<=packet.after&&r.model===routes[id][1]);rev=r.rev
    if(r.start<this.start)continue
    const uid=r.commonId,old=this.row.get(id,uid)
    if(old){
     safe(old.cond===r.condition&&old.at===r.at&&old.start===r.start&&JSON.parse(old.detail).side===r.side)
     if(old.state==='excluded'||old.state==='paid')continue
    }
    const {at,start,sec,side,condition,leg,order,reserve,rate,control,initial,payouts,settledMs}=r
    const skip=exclude(id,r)||(!old&&this.state(id).available<reserve?'cash':null)
    this.save(id,uid,{at,start,sec,side,condition,leg,order,reserve,rate,ask:initial?.[0]?.[0],tr:control,skip,payouts,settledMs,rev})
   }
   this.set(id,{...meta,after:packet.after})
  })
 }
 submit(id,r){
  safe(takers.includes(id))
  const uid=String(r.at)
  safe(!this.row.get(id,uid))
  const reserve=r.order.dollars*(1+r.rate)+.0001
  if(this.state(id).available<reserve)return false
  this.save(id,uid,{...r,reserve})
  return true
 }
 depthHistory(model,start){
  this.depthRows??=this.db.prepare("SELECT detail FROM trades WHERE model=? AND start=? ORDER BY at")
  return this.depthRows.all(model,start).map(({detail})=>{
   const {tr,side}=JSON.parse(detail)
   return {model,start,side,ownDepth:tr?.ownDepth}
  })
 }
 complete(id,at,tr){
  const v=this.row.get(id,String(at))
  safe(v?.state==='sending'&&tr&&tr.at===at+delay&&(!tr.fill||tr.observedAt>=tr.at))
  this.save(id,v.uid,{...JSON.parse(v.detail),tr})
 }
 outstanding(now){
  return this.db.prepare("SELECT DISTINCT start,cond FROM trades WHERE state='open' AND model IN ('fav','late','adaptive') AND start+300<=? ORDER BY start").all(now/1000)
 }
 settle(cond,payouts,settledMs){
  this.tx(()=>{
   const rows=this.db.prepare("SELECT * FROM trades WHERE cond=? AND state='open' AND model IN ('fav','late','adaptive')").all(cond)
   for(const v of rows){
    safe(settledMs>=(v.start+300)*1000)
    this.save(v.model,v.uid,{...JSON.parse(v.detail),payouts,settledMs})
   }
  })
 }
 close(){this.db.close()}
}

