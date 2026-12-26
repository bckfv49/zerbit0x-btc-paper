import {depthReason,checkedDepthRejection} from './depth-proof.mjs'
import {checkedTickRejection} from '../zerbit-competition/execution-clock.mjs'
import {unknownStatus} from '../zerbit-competition/unknown.mjs'
import {sameTokens,validPayout} from '../zerbit-competition/outcome.mjs'
import {realpathSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {names,routes,exclude,initial,takers,delay,windowHold} from './rules.mjs'
const finite=Number.isFinite
const clean=x=>Math.round(x*1e7)/1e7
const valid=c=>/^0x[0-9a-f]{64}$/i.test(c)
function safe(ok){if(!ok)throw Error('paper ledger consistency check failed')}
function equalSide(a,b){
 if(!Array.isArray(b)||a.length!==b.length)return false
 const levels=new Map(a)
 return b.every(row=>Array.isArray(row)&&levels.get(row[0])===row[1]&&levels.delete(row[0]))
}
export class Ledger{
 constructor(path,config){
  const {start,after}=config
  safe(config.paper===true&&config.version===1&&Number.isSafeInteger(start)&&start%300===0&&Number.isSafeInteger(after)&&after>=0)
  this.db=new DatabaseSync(path)
  try{
   // A separate SQLite writer lock leaves WAL readers of the paper ledger
   // alone. The OS releases it on crash. Never unlink the shared lock file.
   if(path!==':memory:'){
    this.owner=new DatabaseSync(realpathSync(path)+'.owner')
    try{this.owner.exec('PRAGMA busy_timeout=0;BEGIN IMMEDIATE')}
    catch(e){
     if(e.errcode===5)throw new Error('five_ledger_in_use',{cause:e})
     throw e
    }
   }
   this.initialize(config)
  }catch(e){this.close();throw e}
 }
 initialize(config){
  const {start,after}=config,db=this.db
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
   // An interrupted send is neither a rejection nor an execution.
   // Preserve the original intent and hold; only independent reconciliation can release it.
   db.prepare("UPDATE trades SET state='unknown',reason='interrupted',detail=json_set(detail,'$.unknownAt',?) WHERE state='sending'").run(Date.now())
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
 state(id,now){
  // Trading reads the cached balance. Only report generation needs ages.
  if(now!=null){
   const s=this.state(id)
   this.unknownRows??=this.db.prepare("SELECT reason,at,hold AS held,coalesce(json_extract(detail,'$.unknownAt'),json_extract(detail,'$.tr.observedAt')) AS since FROM trades WHERE model=? AND state='unknown'")
   return {...s,...unknownStatus(s.unknown?this.unknownRows.iterate(id):[],now,s.balance)}
  }
  if(this.cache[id])return this.cache[id]
  const points=this.db.prepare("SELECT start,sum(pnl) AS p,count(*) AS n FROM trades WHERE model=? AND state='paid' GROUP BY start ORDER BY start").all(id).map(v=>[v.start+300,clean(v.p),v.n])
  const stats=this.db.prepare("SELECT coalesce(sum(hold),0) AS reserved,coalesce(sum(pnl),0) AS result,count(*) AS total,sum(state='excluded') AS blocked,sum(state='unknown') AS unknown,sum(state='open' OR (state='partial' AND spent>0)) AS pending,coalesce(sum(CASE WHEN state IN ('open','partial') THEN json_extract(detail,'$.tr.fill.cost') ELSE 0 END),0) AS risk FROM trades WHERE model=?").get(id)
  const {reserved,result,total,blocked,pending,risk}=stats
  const balance=clean(initial+result),available=clean(balance-reserved)
  safe(finite(available))
  if(available<-.000001){
   // A late contradiction can arrive after a subsequent order already
   // spent the released reserve. Expose the shortfall and block new orders.
   safe(this.db.prepare("SELECT 1 FROM trades WHERE model=? AND state='unknown' AND reason='evidence_conflict'").get(id))
  }
  return this.cache[id]={started:this.start*1000,balance,available,...(available<0&&{shortfall:-available}),open:clean(risk),held:clean(reserved-risk),unknown:stats.unknown||0,pending:pending||0,attempts:total-(blocked||0),blocked:blocked||0,points}
 }
 use(id,start){
  return this.db.prepare("SELECT coalesce(max(at),0) AS last,coalesce(sum(spent),0) AS spent,coalesce(sum(spent>0),0) AS count,coalesce(sum(state IN ('sending','unknown')),0) AS waiting FROM trades WHERE model=? AND start=? AND state!='excluded'").get(id,start)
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
    safe(!tr.resting&&validPayout(payouts))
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
    if(!old&&process.env.PULSE_KEEP_FIVE==='1')continue
    if(old){
     safe(old.cond===r.condition&&old.at===r.at&&old.start===r.start&&JSON.parse(old.detail).side===r.side)
     if(old.state==='excluded'||old.state==='paid'||old.state==='unknown')continue
    }
    const {at,start,sec,side,condition,leg,order,reserve,rate,control,initial,payouts,settledMs}=r
    const disputed=control?.reason==='off_tick'||depthReason(control?.reason)
    if(disputed&&old&&old.state!=='source')continue
    const skip=disputed&&old?null:exclude(id,r)||(!old&&this.state(id).available<reserve?'cash':null)
    const incoming={at,start,sec,side,condition,leg,order,reserve,rate,ask:initial?.[0]?.[0],tr:control,skip,payouts,settledMs,rev}
    if(!skip&&disputed){
     // A mirror update has no independent local book proof. Preserve an earlier
     // fill or terminal row, and never take a smaller reserve from a revision.
     const original=old?JSON.parse(old.detail):incoming
     safe(Number.isFinite(original.reserve)&&original.reserve>0)
     this.put.run(id,uid,start,at,condition,'unknown',control.reason,old?.hold??reserve,0,0,
      JSON.stringify({...original,tr:control,rev,unknownAt:Date.now()}))
     delete this.cache[id]
     continue
    }
    this.save(id,uid,incoming)
   }
   this.set(id,{...meta,after:packet.after})
  })
 }
 submit(id,r){
  safe(takers.includes(id))
  return this.tx(()=>{
   delete this.cache[id]
   if(windowHold(id,r.start,r.at,this.use(id,r.start)))return false
   const uid=String(r.at)
   safe(!this.row.get(id,uid))
   const reserve=r.order.dollars*(1+r.rate)+.0001
   if(this.state(id).available<reserve)return false
   this.save(id,uid,{...r,reserve})
   return true
  })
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
  const intent=JSON.parse(v.detail)
  const order={...intent,release:v.at+delay}
  const market={model:id,condition:v.cond,end:v.start+300}
  const proven=tr.reason==='off_tick'?checkedTickRejection(order,tr,market):
   depthReason(tr.reason)?checkedDepthRejection(order,tr,market,this.depthHistory(id,v.start)):
   !!tr.fill&&!tr.reason
  if(!proven){
   // A lost feed cannot prove a rejection. Keep the existing reservation.
   const detail=JSON.stringify({...intent,tr})
   const row=this.db.prepare("UPDATE trades SET state='unknown',reason=?,detail=? WHERE model=? AND uid=? AND state='sending'")
   safe(row.run(tr.reason||'unverified',detail,id,v.uid).changes===1)
   delete this.cache[id]
   return
  }
  this.save(id,v.uid,{...intent,tr})
 }
 // Only new local, unfinalized rows carrying a paired witness are eligible.
 // Save the old result and the exact claim in the same commit as the reserve.
 dispute(notice){
  const {market,start,at,claims}=notice
  if(!valid(market)||!Number.isSafeInteger(start)||!Number.isSafeInteger(at)||
     !Array.isArray(claims)||!claims.length||claims.length>64)return []
  return this.tx(()=>{
   const changed=new Set()
   const rows=this.db.prepare("SELECT * FROM trades WHERE start=? AND cond=? AND state IN ('miss','open')").all(start,market)
   for(const v of rows){
    if(!takers.includes(v.model))continue
    const d=JSON.parse(v.detail),tr=d.tr,w=tr?.witness
    if(w?.version!==1||at<v.at||!Number.isSafeInteger(w.end)||!Array.isArray(w.rows))continue
    const claim=claims.find(row=>{
     if(!Array.isArray(row))return false
     const [epoch,seq,token,t,side,price,size]=row
     if(epoch!==d.placedEpoch||!Number.isSafeInteger(seq)||seq<d.placedSeq||seq>w.end||
        (token!==0&&token!==1))return false
     const prev=w.rows.find(a=>a[0]===seq&&a[1]===token)
     const initial=seq===d.placedSeq?w.initial?.[token]:null
     if(initial){
      if(initial[0]!==t)return true
      if(side==='book')return !equalSide(initial[1],price)||!equalSide(initial[2],size)
      const levels=initial[side==='BUY'?1:2]
      return (levels.find(a=>a[0]===price)?.[1]??0)!==size
     }
     if(!prev||prev[2]!==t)return true
     if(side==='book'){
      const levels=prev[3]==='BUY'?price:size
      if(!Array.isArray(levels))return true
      return (levels.find(a=>a[0]===prev[4])?.[1]??0)!==prev[5]
     }
     return prev[3]!==side||prev[4]!==price||prev[5]!==size
    })
    if(!claim)continue
    safe(Number.isFinite(d.reserve)&&d.reserve>0&&d.reserve>=v.hold-.00001)
    const previous={state:v.state,hold:v.hold,spent:v.spent,reason:v.reason,tr}
    const detail={...d,unknownAt:at,dispute:{claim,previous},
      tr:{at:tr.at,observedAt:at,reason:'evidence_conflict'}}
    const update=this.db.prepare("UPDATE trades SET state='unknown',reason='evidence_conflict',hold=?,spent=0,pnl=0,detail=? WHERE model=? AND uid=? AND state=?")
    safe(update.run(d.reserve,JSON.stringify(detail),v.model,v.uid,v.state).changes===1)
    delete this.cache[v.model]
    changed.add(v.model)
   }
   return [...changed]
  })
 }
 outstanding(now){
  const byCondition=new Map()
  const rows=this.db.prepare("SELECT start,cond,detail FROM trades WHERE state='open' AND model IN ('fav','late','adaptive') AND start+300<=? ORDER BY start")
  for(const {start,cond,detail} of rows.iterate(now/1000)){
   const tokens=JSON.parse(detail).tokens,old=byCondition.get(cond)
   if(!old)byCondition.set(cond,{start,cond,tokens})
   else if(old.start!==start||!sameTokens(old.tokens,tokens))old.tokens=null
  }
  return [...byCondition.values()]
 }
 settle(cond,payouts,settledMs,tokens){
  safe(validPayout(payouts))
  this.tx(()=>{
   const rows=this.db.prepare("SELECT * FROM trades WHERE cond=? AND state='open' AND model IN ('fav','late','adaptive')").all(cond)
   for(const v of rows){
    safe(sameTokens(JSON.parse(v.detail).tokens,tokens)&&settledMs>=(v.start+300)*1000)
    this.save(v.model,v.uid,{...JSON.parse(v.detail),payouts,settledMs})
   }
  })
 }
 close(){
  try{this.db.close()}finally{this.owner?.close()}
 }
}

