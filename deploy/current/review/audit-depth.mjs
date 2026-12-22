import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {budget,execute} from '../opt/zerbit-competition/depth.mjs'
import {probe} from '../opt/zerbit-competition/paired-core.mjs'
import {forecast} from '../opt/zerbit-competition/gravia-gate.mjs'
import {Tape} from '../opt/pulse-ab/tape.mjs'
import {writer,telemetry} from '../opt/zerbit-competition/write-batch.mjs'
import {trade} from '../opt/pulse-traders/engine.mjs'
import {trade as lab} from '../opt/pulse-traders-lab/engine.mjs'
import {mature} from '../opt/pulse-ab/execution.mjs'
import {profiles} from '../opt/pulse-ab/rules.mjs'
const hist=[]
function attempt(n,model='a',side=0){
 const row={model,side,start:300}
 const res=execute(row,hist,[[.3,n]],v=>probe(v,{shares:50,maxPrice:.3},.05,5))
 hist.push(JSON.parse(JSON.stringify(row)))
 return res
}
assert.equal(attempt(70).reason,'cap_or_depth')
assert.equal(attempt(120).fill.qty,50)
assert.equal(attempt(120).reason,'cap_or_depth')
assert.equal(attempt(120,'b').fill.qty,50)
assert.equal(attempt(120,'a',1).fill.qty,50)
assert.equal(attempt(122).fill.qty,50)
const state=budget([[.33,20],[.34,30]]).use(17)
assert.deepEqual(budget([[.66,30],[.67,20]],state,true).levels,[[.66,8]])
assert.throws(()=>budget([[.3,20]]).use(12))
const id=Object.values(profiles).find(a=>a.kind==='core'&&!a.v3).id
const open=[]
const l={active:()=>open,end:(o,r)=>o.reason=r,hit:(o,z)=>o.qty=z.qty,put:()=>{}}
for(const [seq,qty] of [[1,50],[2,0],[3,50]]){
 const o={model:id,side:0,market:300,waiting:true,condition:'a',release:1000+seq,qty:0,order:{shares:50,maxPrice:.3}}
 open.push(o)
 mature(l,o,{at:o.release,seq,epoch:1,levels:[[.3,seq===3?110:100]]},{end:600,condition:'a',min:5,rate:.05},execute)
 assert.equal(o.qty,qty)
}
for(const f of [trade,lab]){
 const m={tokens:['u','d'],condition:'yes'}
 const e={market:'yes',asset_id:'u',price:'.54',side:'BUY',size:'30',timestamp:1000,event_type:'last_trade_price',transaction_hash:''}
 const id=f(m,e,1020).uid
 assert.equal(f(m,e,1020).uid,id)
 assert.equal(f(m,{...e,asset_id:'d',side:'SELL',price:'.46'},1020).uid,id)
 assert.notEqual(f(m,{...e},1020).uid,id)
}
const t=new Tape(),start=1800000000,base=start*1000
for(let i=-320;i<=270;i++)t.put(base+i*1000,i>=261?100040:100000,base+i*1000)
t.oracle(base,100000,base)
const now=base+270000,r={start,at:now,side:0}
t.oracle(now,t.mean(now,60),now+10)
const fill={qty:10,cost:5}
assert.equal(forecast(t,r,fill),'oracle_oracle')
r.at+=15
assert.equal(forecast(t,r,fill),'pass')
assert(Math.abs(r.twap.avg-100026.6666667)<1e-5)
assert.equal(forecast(t,{...r,side:1},fill),'below_edge')
assert.equal(forecast(t,{...r,at:now+3000},fill),'oracle_spot')
const db=new DatabaseSync(':memory:')
db.exec('PRAGMA synchronous=FULL;CREATE TABLE t(v)')
const w=writer(db)
const insert=()=>{w.touch();db.exec('INSERT INTO t VALUES (1)')}
w.batch(()=>{insert();insert()})
assert.throws(()=>w.batch(()=>{insert();throw Error('test')}))
assert.equal(db.prepare('SELECT count(*) n FROM t').get().n,2)
assert.throws(()=>telemetry(db,()=>{throw Error('test')}))
assert.equal(db.prepare('PRAGMA synchronous').get().synchronous,2)
db.close()
const child=spawnSync(process.execPath,[fileURLToPath(new URL('./entry-live.mjs',import.meta.url)),'--thin'],{encoding:'utf8',timeout:15000})
assert.equal(child.status,0,child.stderr)
console.log('PASS thin FOK, consumed levels, mirror identity, final TWAP, durability and rollback')
