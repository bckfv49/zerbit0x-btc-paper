import test from 'node:test'
import assert from 'node:assert/strict'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
const root=resolve(process.env.PULSE_TEST_ROOT)
const load=file=>import(pathToFileURL(join(root,file+'.mjs')))
const {Ledger}=await load('pulse-five/ledger')
const {Ledger:AB}=await load('pulse-ab/ledger')
const {profiles}=await load('pulse-ab/rules')
const {Books}=await load('pulse-five/base/nex-book')
const {Releases}=await load('pulse-five/base/release')
const {applyTick}=await load('zerbit-competition/tick-rules')
const start=1797991200,at=start*1000+1200,target=at+175
const cfg={paper:true,version:1,start,after:0,deposit:4114,delay:175}
const condition='0x'+'b'.repeat(64),tokens=['u','d']
function path(t,{dirty=false,patch,legacy=false,ab=false}={}){
 const m={start,end:start+300,condition,tokens,rate:.05,min:5,tickSize:.001}
 const b=new Books(m,500)
 const f=ab?new AB(':memory:',cfg):new Ledger(':memory:',cfg)
 const profile=profiles.fav150
 const intent={start,at,side:0,condition,tokens,rate:.05,seq:1,placedEpoch:'E',placedSeq:1,order:{dollars:20,maxPrice:.945},...(legacy?{}:{placedStep:.001})}
 let o,captured
 const r=new Releases(null,{wait:5000,clock:true,...(ab?{batch:rows=>{
  captured=structuredClone(rows[0].proof)
  patch?.(rows[0].proof)
  f.releaseBatch(rows)
 }}:{})})
 t.after(()=>{for(const job of r.pending)clearTimeout(job.timer);f.db.close()})
 const book=(i,time)=>({event_type:'book',asset_id:tokens[i],market:condition,epoch:'E',seq:1,timestamp:time,
   bids:[{price:i?.09:.90,size:100},...(dirty&&i?[{price:.049,size:12}]:[])],
   asks:[{price:i?.10:.91,size:100},...(dirty&&!i?[{price:.951,size:12}]:[])]})
 for(let i=0;i<2;++i)r.read(b,book(i,at-20),at-10)
 if(ab){
  o=f.post(profile,m,at,1.2,intent)
  assert.equal(o.release,target)
 }else assert.ok(f.submit('late',intent))
 r.add(b,0,at,175,false,({levels,...tr},done)=>{
  if(ab){assert.equal(done,true);return}
  captured=structuredClone(tr)
  patch?.(tr)
  f.complete('late',at,tr)
 },undefined,ab?o.id:String(at),intent.order.maxPrice)
 assert.ok(applyTick(m,{market:condition,event_type:'tick_size_change',asset_id:'u',timestamp:at+60,new_tick_size:'.01'},at+70))
 const snapshot=()=>r.read(b,book(0,target+1),target+2)
 const delta=()=>r.read(b,{event_type:'price_change',market:condition,timestamp:target+3,
  price_changes:tokens.map((asset_id,i)=>({epoch:'E',seq:2,asset_id,price:i?.09:.91,size:90,side:i?'BUY':'SELL'}))},target+5)
 const state=()=>ab?f.state(profile,target+10):f.state('late',target+10)
 const row=()=>f.db.prepare("select * from trades where model='late'").get()
 return {r,f,intent,row,state,snapshot,delta,proof:()=>captured,o}
}
function reserved(h){
 const v=h.state()
 assert.equal(v.unknown,1,'must not clear an unproven rejection')
 assert.ok(v.held>=20)
 if(!h.o){
  assert.equal(h.row().state,'unknown')
  assert.equal(v.held,21.0001)
  assert.equal(v.available,4092.9999)
  assert.equal(h.f.submit('late',{...h.intent,at:at+1600}),false)
 }
}
for(const next of ['disconnect','price_change']){
 test('Five proof | tick change followed by same-seq snapshot then '+next,t=>{
  const h=path(t)
  h.snapshot()
  assert.equal(h.row().state,'sending')
  assert.equal(h.row().hold,21.0001)
  assert.equal(h.r.pending.size,1)
  if(next==='disconnect')h.r.cancel(target+5,'book_reconnect')
  else h.delta()
  reserved(h)
 })
}
for(const ab of [true,false]){
 const engine=ab?'AB':'Five'
 test(engine+' proof | genuine off_tick after paired delta is a proven miss',t=>{
  const h=path(t,{ab})
  h.delta()
  assert.equal(h.proof()?.offTickProof?.limit,.945)
  assert.equal(h.state().unknown,0)
  assert.equal(h.state().held,0)
  if(ab)assert.equal(h.state().miss,1)
  else{
   assert.equal(h.row().state,'miss')
   assert.equal(JSON.parse(h.row().detail).tr.offTickProof.limit,.945)
   assert.ok(h.f.submit('late',{...h.intent,at:at+1600}))
  }
 })
 test(engine+' proof | only the limit differs, both values off new tick',t=>{
  const h=path(t,{ab,patch:v=>{if(v.offTickProof)v.offTickProof.limit=.946}})
  h.delta()
  reserved(h)
  assert.equal(h.proof().offTickProof.limit,.945)
 })
}
test('Five proof | contradictory depth cannot release even when cap is off tick',t=>{
 const h=path(t,{dirty:true})
 h.delta();assert.equal(h.proof().reason,'off_tick')
 assert.equal(h.proof().offTickProof,undefined)
 reserved(h)
})
test('Five proof | reason from cancellation is not a price rejection',t=>{
 const h=path(t)
 h.r.cancel(target+4,'off_tick')
 reserved(h)
})
test('Five proof | no placedStep cannot authorize a fresh release',t=>{
 const h=path(t,{legacy:true});h.delta();reserved(h)
})
for(const [field,patch] of Object.entries({
 missing:v=>delete v.offTickProof,
 market:v=>v.offTickProof.market='other',
 epoch:v=>v.offTickProof.epoch='',
 step:v=>v.step=.001,
 seq:v=>v.offTickProof.seq=-1,
 late:v=>v.observedAt=target+5001,
 pair:v=>v.offTickProof.pairTimes.pop(),
 future:v=>v.offTickProof.pairTimes[1][1]=target+1,
 levels:v=>v.levels=[[.91,100]],
 sparse:v=>delete v.offTickProof.pairTimes[0]
})){
 test('Five proof | invalid '+field+' cannot unlock cash',t=>{
  const h=path(t,{patch:v=>{if(v.offTickProof)patch(v)}})
  h.delta();reserved(h)
 })
}
for(const ab of [true,false]){
 for(const age of [500,501]){
  test((ab?'AB':'Five')+' proof | saved pair age '+age,t=>{
   const h=path(t,{ab,patch:v=>{if(v.offTickProof)v.offTickProof.pairTimes[0]=[target-age,target-age]}})
   h.delta()
   if(age>500)reserved(h)
   else assert.equal(h.state().held,0)
  })
 }
}
test('Five proof | direct complete reason without any evidence',t=>{
 const h=path(t)
 h.f.complete('late',at,{at:target,reason:'off_tick'})
 reserved(h)
})
test('Five proof | replayed epoch or sequence cannot pass by shape alone',t=>{
 for(const patch of [x=>x.epoch='different',x=>x.seq=0,x=>x.placedStep=.01,x=>x.watermark=null,x=>x.grids=null,
  x=>delete x.gridRx,x=>x.gridRx=target+1,x=>x.tickAt=target+1,x=>x.grids[1][0].push(.095)]){
  const h=path(t,{patch:v=>{if(v.offTickProof)patch(v.offTickProof)}})
  h.delta()
  reserved(h)
 }
})

for(const [id,model] of [['minute','v3Gravia'],['clean','replicaFast']]){
 test('Mirror '+id+' | unproven off_tick cannot release source reservation',t=>{
  const old=process.env.PULSE_KEEP_FIVE
  process.env.PULSE_KEEP_FIVE='0'
  const f=new Ledger(':memory:',cfg)
  t.after(()=>{f.close();if(old===undefined)delete process.env.PULSE_KEEP_FIVE;else process.env.PULSE_KEEP_FIVE=old})
  const base={at:start*1000+120000,sec:120,start,condition,model,commonId:'X',side:0,leg:'big',rate:.05,
   reserve:21.0001,order:{maxPrice:.945,dollars:20},initial:[[.91,100]]}
  const send=(rev,more)=>f.mirror(id,{start,after:rev,rows:[{...base,...more,rev}]})
  send(1,{})
  send(2,{control:{reason:'off_tick'},reserve:1})
  assert.equal(f.state(id).unknown,1)
  assert.equal(f.state(id).held,21.0001)
  send(3,{control:{reason:'cap_or_depth'}})
  assert.equal(f.state(id).held,21.0001)
 })
}
