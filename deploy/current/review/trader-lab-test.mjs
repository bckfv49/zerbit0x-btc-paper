import assert from 'node:assert/strict'
import {Store} from '../opt/pulse-traders-lab/store.mjs'
import {issue,printFill,initial,tick,resolve,risk,check,cancel} from '../opt/pulse-traders-lab/engine.mjs'
import {targets} from '../opt/pulse-traders-lab/markets.mjs'
const t=1797789600,t0=t*1000
const m={slug:'btc-updown-5m-'+t,period:300,start:t,end:t+300,tokens:['up','down'],rate:.05,tickSize:.01,min:5,condition:'yes'}
function book(b=.46,a=.47){
 const p=[[b,a],[+(1-a).toFixed(3),+(1-b).toFixed(3)]]
 return {cursors:[{seq:5},{seq:5}],books:p.map(([bid,ask])=>({bid,ask,BUY:new Map([[bid,21]]),SELL:new Map([[ask,21]])}))}
}
const rec=()=>{},fire=(a,id,sec,b=book())=>tick(a,id,m,{sec,up:.64},b,t0+Math.round(sec*1000),rec)
assert(targets(t0-410000,t-900).has(m.slug))
for(const [n,w,earn] of [[0,0,0],[1,0,-2.65],[1,1,2.35],[2,0,.05],[2,1,.05]]){
 const a=initial()
 assert(!issue(a,m,t0-421000,rec));assert(!issue(a,m,t0-299000,rec))
 assert(issue(a,m,t0-400000,rec));assert(!issue(a,m,t0-399000,rec))
 assert.equal(risk(a).debit,50)
 const p=a.markets[m.slug]
 fire(a,'split',-70);assert.equal(p.orders.length,0)
 fire(a,'split',-56);assert.equal(p.orders.length,2)
 fire(a,'split',-55.81)
 assert(p.orders.every(o=>o.sell&&o.passive&&o.ahead===21))
 for(let i=0;i<n;i++){
  const e={ms:t0-55000,i:1-i,price:i?.46:.53,q:26,uid:i}
  assert(printFill(a,'split',m,e,e.ms,rec))
 }
 check(a,'split')
 assert.equal(risk(a).free,4064)
 assert.throws(()=>resolve(a,m.slug,w,t0,rec))
 assert.deepEqual(resolve(a,m.slug,w,t0+311000,rec),[t+300,earn,n])
 assert.equal(risk(a).free,4114+earn)
}
const acct=initial()
assert.equal(fire(acct,'z46',6),true)
fire(acct,'z46',12,book(.42,.43));assert(!acct.attempts)
fire(acct,'z46',19,book(.47,.48))
let p=acct.markets[m.slug]
assert(p.orders.length===1&&p.orders[0].px===.46&&p.orders[0].qty===50)
fire(acct,'z46',19.185,book(.47,.48))
assert(printFill(acct,'z46',m,{i:0,q:50,ms:t0+19300,price:.46,uid:'u1'},t0+19400,rec))
assert.equal(acct.fees,0);assert.equal(p.spent,23)
assert(!fire(acct,'z46',60))
const grid=initial()
fire(grid,'turn',17)
fire(grid,'turn',17.165);assert.equal(grid.filled,0)
const recent=book()
for(const b of recent.books)b.t=b.rx=t0+17170
fire(grid,'turn',17.18,recent);assert.equal(grid.taker,1)
assert.equal(grid.fees,0.09964)
assert.deepEqual(grid.markets[m.slug].qty,[8,0])
const db=new Store(':memory:',{version:1,start:t-900,deposit:4114,delay:175,paper:true},t0-480000)
issue(db.a.split,m,t0-400000,db.rec('split'));db.flush()
db.release(m.slug,'rotation',t0+301000)
assert.equal(db.pending(t0+301000).length,1)
db.finish(m,0,t0+322000)
assert.equal(db.pending(t0+329000).length,0)
assert.equal(db.status('split',t0+322000).available,4114)
assert.equal(db.status('split',t0+322000).points.length,0)
db.db.close()
console.log('PASS: split before open, double issue, redemption (0, 1 or 2 legs), fees, cash, queue, fixed 46c, delay, database')

