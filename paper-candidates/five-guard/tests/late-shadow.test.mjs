import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {existsSync} from 'node:fs'
import {pathToFileURL} from 'node:url'

const file=s=>pathToFileURL(join(process.env.PULSE_TEST_ROOT,s+'.mjs'))
const {Books}=await import(file('pulse-five/base/nex-book'))
const {Ledger}=await import(file('pulse-five/ledger'))
const subject=file('pulse-five/late-shadow')
const {createLateShadow}=existsSync(subject)?await import(subject):{}
const start=1797991200,at=start*1000+200000,condition='0x'+'b'.repeat(64),tokens=['u','d']
const intent={start,condition,tokens,at,side:0,placedStep:.001,placedEpoch:'E',placedSeq:1,rate:.05,min:5,
 order:{dollars:20,maxPrice:.945}}
function rig({model='late',side=0,price=.91,history=[],initial=100,adapt=()=>{}}={}){
 assert.equal(typeof createLateShadow,'function','missing Five late_book shadow calculator')
 const o=structuredClone(intent)
 const b=new Books({start,condition,tokens:[...tokens],tickSize:.001,rate:.05,min:5},500)
 const bid=+(price-.01).toFixed(2),mirror=+(1-price).toFixed(2)
 tokens.forEach((asset_id,i)=>b.read({market:condition,event_type:'book',asset_id,epoch:'E',seq:1,
  timestamp:at-55,bids:[{price:i===side?bid:mirror,size:i===side?100:initial}],
  asks:[{price:i===side?price:+(1-bid).toFixed(2),size:i===side?initial:100}]},at-50))
 adapt(b,o)
 const shadow=createLateShadow(b,o,model,history,at+175)
 let seq=1,rx=at
 function send(t,receive,volume,change=()=>{}){
  seq++
  rx=at+receive
  const x={market:condition,event_type:'price_change',timestamp:String(at+t),
   price_changes:tokens.map((asset_id,i)=>({asset_id,epoch:'E',seq,side:i===side?'SELL':'BUY',
    price:String(i===side?price:mirror),size:String(volume)}))}
  change(x)
  const before=structuredClone([b.books,b.cursors,o,x,history])
  shadow.observe(b,x,rx)
  assert.deepEqual([b.books,b.cursors,o,x,history],before)
  try{b.read(x,rx)}catch{assert.ok(b.failed)}
 }
 function result(){
  const before=structuredClone([b.books,b.cursors,o,history])
  const report=JSON.parse(JSON.stringify(shadow.report(b,rx)))
  assert.deepEqual([b.books,b.cursors,o,history],before)
  assert.equal(report.shadowOnly,true)
  assert.deepEqual(report.cases.map(c=>c.ms),[0,1,2,6])
  return report
 }
 return {b,o,send,result}
}
const status=(r,k='verdict')=>r.cases.map(c=>c[k])
function disputed(report){
 assert.ok(report.cases.every(c=>c.verdict==='unknown'&&c.strict==='unknown'&&c.reason))
}
for(const [size,exact,within,strict] of [[100,'open','open','open'],[80,'open','open','unknown'],
 [20,'miss','unknown','unknown'],[43.95,'miss','unknown','unknown'],[43.96,'open','open','unknown']]){
 test('shadow | compare eligible pre-target depth '+size,()=>{
  const {send,result}=rig()
  send(174,176,size)
  send(200,210,96)
  const r=result()
  assert.deepEqual(status(r),[exact,within,within,within])
  assert.deepEqual(status(r,'strict'),[exact,strict,strict,strict])
 })
}
test('shadow | simultaneous drop is ambiguous and a later price cannot buy',()=>{
 const {send,result}=rig()
 send(175,176,20)
 send(200,210,100)
 disputed(result())
})
test('shadow | model reads timely updates and never spends the confirming volume',()=>{
 const {send,result}=rig()
 send(30,40,20)
 send(174,176,20)
 send(200,210,100)
 assert.deepEqual(status(result()),Array(4).fill('miss'))
})
test('shadow | the middle cut matters when size returns to its initial value',()=>{
 const {send,result}=rig()
 send(173,176,20)
 send(174,177,100)
 send(200,210,96)
 assert.deepEqual(status(result()),['open','unknown','unknown','unknown'])
})
test('shadow | the full uncertainty band needs a strictly later watermark',()=>{
 const {send,result}=rig()
 send(172,176,100)
 send(177,178,100)
 assert.deepEqual(status(result()),['open','open','unknown','unknown'])
})
test('shadow | own use of available 50 percent depth remains spent',()=>{
 const history=[{model:'late',start,side:0,ownDepth:{'0.91':[100,25]}}]
 const {send,result}=rig({history})
 send(162,185,80)
 send(200,210,96)
 const r=result()
 assert.deepEqual(status(r),Array(4).fill('miss'))
 assert.equal(r.slices[0].outcome.reason,'cap_or_depth')
})
test('shadow | evidence includes exact simulated spend, fee and debit, no trigger-level fill',()=>{
 const {send,result}=rig()
 send(174,180,80)
 send(200,210,20)
 const r=result()
 assert.equal(r.fill,undefined)
 assert.equal(r.slices.at(-1).outcome.fill.cost,20.09)
 assert.equal(r.slices.at(-1).outcome.fill.fee,.09)
 assert.deepEqual(r.slices.at(-1).ownDepth['0.91'],[80,21.97802198])
 assert.equal(r.watermark.seq,3)
 assert.equal(r.slices.at(-1).seq,2)
})
for(const [kind,bad] of Object.entries({
 gap:x=>x.price_changes.forEach(r=>r.seq++),
 epoch:x=>x.price_changes[1].epoch='X',
 sequence:x=>x.price_changes[1].seq=9,
 offGrid:x=>x.price_changes[0].price='.9101',
 oneToken:x=>x.price_changes.pop(),
 sizeDisagrees:x=>x.price_changes[1].size='25',
 sameToken:x=>x.price_changes[1].asset_id='u',
 extra:x=>x.price_changes.push({...x.price_changes[0]}),
 wrongMarket:x=>x.market='other',
 future:x=>x.timestamp=at+190,
 invalid:x=>x.price_changes[1].size=null,
 replacement:x=>x.event_type='book'
})){
 test('shadow | incomplete or inconsistent path '+kind,()=>{
  const {send,result}=rig()
  send(174,176,80,bad)
  send(200,210,96)
  disputed(result())
 })
}
test('shadow | regression before a valid watermark disallows the whole path',()=>{
 const {send,result}=rig()
 send(174,176,80)
 send(173,177,80)
 send(200,210,96)
 disputed(result())
})
test('shadow | stale or missing watermark cannot become a result',()=>{
 const {send,result}=rig()
 send(174,176,80)
 disputed(result())
 send(200,5176,96)
 disputed(result())
})
test('shadow | version changed and came back to the same grid',()=>{
 const {send,result,b}=rig()
 send(174,176,80)
 b.meta.tickVersion=2
 send(200,210,96)
 disputed(result())
})
for(const [kind,adapt] of Object.entries({
 dirty:b=>b.books[1].SELL.set(.1001,22),
 stale:b=>b.books[1].t=at-550,
 future:b=>b.books[1].rx=at+5,
 step:(b,o)=>o.placedStep=.01,
 sequence:(b,o)=>o.placedSeq=2,
 unpaired:b=>b.books[1].BUY.set(.09,10),
 wrongLimit:(b,o)=>o.order.maxPrice=.9455
})){
 test('shadow | invalid initial '+kind,()=>{
  const {send,result}=rig({adapt})
  send(174,176,100)
  send(200,210,100)
  disputed(result())
 })
}
test('shadow | malformed previous debit cannot produce a buy',()=>{
 const {send,result}=rig({history:[{model:'late',start,side:0,ownDepth:{'0.91':[100,-100]}}]})
 send(174,176,100)
 send(200,210,100)
 disputed(result())
})
test('shadow | overloaded band stays bounded and unresolved',()=>{
 const {send,result}=rig()
 for(let n=0;n<200;n++)send(175,176,100)
 send(200,210,96)
 const r=result()
 disputed(r)
 assert.ok(JSON.stringify(r).length<2000)
})

test('shadow | retained raw asks reproduce both a fill and a refusal, never the watermark',()=>{
 const {send,result}=rig()
 send(174,176,20)
 send(200,210,96)
 const r=result()
 assert.deepEqual(r.slices.map(s=>s.raw),[[[.91,100]],[[.91,20]]])
 assert.equal(r.slices[0].outcome.fill.cost,20.09)
 assert.equal(r.slices[1].outcome.reason,'cap_or_depth')
 assert.ok(!('cost' in r)&&!('spent' in r)&&!('fill' in r)&&!('pnl' in r))
 assert.ok(r.cases.every(c=>!('cost' in c)&&!('spent' in c)&&!('fill' in c)&&!('pnl' in c)))
 assert.ok(JSON.stringify(r).length<=16384)
})
test('shadow | large evidence fails closed without truncating the execution book',()=>{
 const {send,result}=rig({adapt:b=>{
  b.meta.tickSize=.001
  for(let i=911;i<1000;i++){
   b.books[0].SELL.set(i/1000,1600+i)
   b.books[1].BUY.set((1000-i)/1000,1600+i)
  }
 }})
 for(let i=0;i<20;i++)send(174,176,100-i)
 send(200,210,96)
 const r=result()
 disputed(r)
 assert.ok(JSON.stringify(r).length<=16384)
})

for(const id of ['late','fav','adaptive'])for(const side of [0,1]){
 test('shadow | hypothetical fill cannot spend cash or ownDepth '+id+' side '+side,()=>{
  const ledger=new Ledger(':memory:',{paper:true,version:1,start,after:0})
  try{
   const o=structuredClone(intent)
   o.side=side
   const price=id==='late'?.91:.72
   o.order={dollars:id==='late'?20:25,maxPrice:price+.01}
   const history=ledger.depthHistory(id,start)
   assert.ok(ledger.submit(id,o))
   const before=ledger.state(id).available
   const {send,result}=rig({model:id,side,price,history,adapt:(b,order)=>Object.assign(order,o)})
   send(174,176,80)
   send(200,210,20)
   const shadow=result()
   assert.equal(shadow.cases[0].verdict,'open')
   ledger.complete(id,at,{at:at+175,observedAt:at+210,reason:'late_book',lateBook:{shadow}})
   const row=ledger.db.prepare('select state,reason,spent,pnl,hold,detail from trades').get()
   assert.equal(ledger.state(id).available,before)
   assert.equal(ledger.state(id).unknown,1)
   assert.equal(row.state,'unknown')
   assert.equal(row.reason,'late_book')
   assert.equal(row.spent,0)
   assert.equal(row.pnl,0)
   assert.equal(row.hold,id==='late'?21.0001:26.2501)
   assert.deepEqual(ledger.depthHistory(id,start).map(x=>x.ownDepth),[undefined])
   assert.deepEqual(JSON.parse(row.detail).tr.lateBook.shadow,shadow)
  }finally{ledger.close()}
 })
}
