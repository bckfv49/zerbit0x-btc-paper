import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
const load=s=>import(pathToFileURL(join(process.env.PULSE_TEST_ROOT,s+'.mjs')))
const {Ledger}=await load('pulse-five/ledger')
const {Books}=await load('zerbit-competition/nex-book')
const {PairedRelay}=await load('zerbit-competition/paired-relay')
const {Releases}=await load('pulse-five/base/release')
const {execute,executionVersion}=await load('zerbit-competition/depth')
const {probe}=await load('pulse-five/base/paired-core')
const start=1797991200,at=start*1000+200000,condition='0x'+'b'.repeat(64),tokens=['u','d']
const cfg={paper:true,version:1,start,after:0}
const intent={start,at,side:0,condition,tokens,rate:.05,min:5,seq:1,placedEpoch:'E',placedSeq:1,
 placedStep:.001,order:{dollars:20,maxPrice:.945}}
const meta={start,condition,tokens,tickSize:.001,min:5,rate:.05}
const snapshot=tokens.map((asset_id,i)=>({event_type:'book',market:condition,asset_id,epoch:'E',seq:1,
 timestamp:at-20,bids:[{price:i?.09:.90,size:100}],asks:[{price:i?.10:.91,size:100}]}))
const delta=(seq,t,n)=>({market:condition,event_type:'price_change',timestamp:at+t,price_changes:tokens.map((asset_id,i)=>({
 asset_id,side:i?'BUY':'SELL',epoch:'E',seq,price:i?.09:.91,size:n}))})
function ledger(t){
 const l=new Ledger(':memory:',cfg)
 t.after(()=>l.close())
 return l
}
function held(l,id='late'){
 const row=l.row.get(id,String(at))
 assert.equal(row.state,'unknown')
 assert.equal(row.hold,21.0001)
 assert.equal(l.state(id).available,4092.9999)
 assert.equal(l.submit(id,{...intent,at:at+1600}),false)
}
for(const reason of ['cap_or_depth','depth_consumed']){
 for(const id of ['late','fav','adaptive'])test('Five '+id+' | bare '+reason,t=>{
  const l=ledger(t)
  assert.ok(l.submit(id,intent))
  l.complete(id,at,{at:at+175,observedAt:at+190,reason})
  held(l,id)
 })
 for(const [id,model] of [['minute','v3Gravia'],['clean','replicaFast']]){
  for(const filled of [false,true])test('Mirror '+id+' | '+reason+' after '+(filled?'fill':'source'),t=>{
   const l=ledger(t)
   const r={...intent,sec:200,model,commonId:'X',leg:'big',reserve:21.0001,initial:[[.91,100]]}
   const send=(rev,more)=>l.mirror(id,{start,after:rev,rows:[{...r,...more,rev}]})
   send(1,filled?{control:{fill:{qty:20/.91,cost:20.09,gross:20,fee:.09}}}:{})
   const before=l.row.get(id,'X')
   send(2,{control:{reason},reserve:1})
   const after=l.row.get(id,'X')
   if(filled)assert.deepEqual(after,before)
   else {assert.equal(after.state,'unknown');assert.equal(after.hold,21.0001)}
  })
 }
 test('Five | contradictory fill plus '+reason,t=>{
  const l=ledger(t)
  l.submit('late',intent)
  l.complete('late',at,{at:at+175,observedAt:at+190,reason,fill:{qty:20/.91,cost:20.09,gross:20,fee:.09}})
  held(l)
 })
}
function rig(){
 const lanes=[0,1].map(id=>({id,book:new Books(meta,500)}))
 const sent=[],out={count:()=>1,push:(b,raw)=>sent.push(b.books[0].SELL.get(.91)),reset(){}}
 const feeds={lanes,meta,relay:{paired:out},health:{},fault(){},limit:500}
 const pair=new PairedRelay(feeds,()=>true)
 function send(items,t=110){
  for(const l of lanes){
   for(const x of items)l.book.read(x,at+t)
   pair.accept(l,JSON.stringify(items),at+t)
  }
 }
 return {sent,send,feeds}
}
for(const reverse of [false,true])test('Initial paired publication | contaminated snapshot '+reverse,()=>{
 const {sent,send}=rig()
 const pair=[delta(2,100,20),delta(2,100,100)]
 send([...snapshot,...(reverse?pair.reverse():pair)])
 assert.deepEqual(sent,[])
 send([delta(3,120,100)],130)
 assert.deepEqual(sent,[],'cannot rebase from the contaminated book')
 send(snapshot.map(x=>({...x,seq:4,timestamp:at+135})),140)
 assert.deepEqual(sent,[100],'fresh snapshots restore service')
})
test('Paired publication | same seq with changed price',()=>{
 const {sent,send}=rig()
 send(snapshot,0)
 const copy=delta(2,100,20)
 copy.price_changes[0].price=.92
 send([delta(2,100,20),copy])
 assert.deepEqual(sent,[100])
})
// Exercise the actual release boundary in isolation from the publisher.
// Old Releases had no frame validator, so it is important to run the old path too.
function resolve(t,frames,patch=()=>{},original=intent){
 const l=ledger(t),r=new Releases(null,{wait:5000,clock:true}),b=new Books(meta,500)
 for(const x of snapshot)b.read(x,at-10)
 l.submit('late',original)
 r.add(b,0,at,175,false,x=>{
  const {levels,...tr}=x
  const row={model:'late',start,side:0}
  const out=tr.reason?tr:execute(row,[],levels,d=>probe(d,original.order,.05,5))
  const v={...tr,...out,ownDepth:row.ownDepth,executionVersion:row.executionVersion}
  patch(v)
  l.complete('late',at,v)
 },undefined,String(at),.945)
 try{
  for(const [rx,items] of frames){
   if(r.prepareFrame&&!r.prepareFrame(b,items,at+rx)){r.cancel(at+rx,'ambiguous_frame');break}
   try{for(const x of items)r.read(b,x,at+rx)}
   catch(error){
    if(!b.failed||error.message!=='time_regression')throw error
    r.cancel(at+rx,'time_regression')
    break
   }
  }
 }finally{r.cancel(at+210)}
 return l
}
const path=n=>[[110,[delta(2,100,n)]],[190,[delta(3,185,96)]]]
for(const size of [20,2e-8]){
 test('Follower | conflict after a valid seq in one frame '+size,t=>{
  const frames=path(size)
  frames[0][1].push(delta(2,100,100))
  held(resolve(t,frames))
 })
 test('Follower | a conflicting later row cannot certify the earlier watermark '+size,t=>{
  const frames=path(size)
  frames[1][1].push(delta(3,185,80))
  held(resolve(t,frames))
 })
 test('Follower | genuine proof and persisted rejection '+size,t=>{
  const l=resolve(t,path(size))
  const row=l.row.get('late',String(at))
  assert.equal(row.state,'miss')
  assert.equal(row.hold,0)
  assert.ok(JSON.parse(row.detail).tr.depthProof)
 })
 for(const [label,mutate] of Object.entries({
  market:x=>x.market='wrong',limit:x=>x.limit=.94,seq:x=>x.seq++,epoch:x=>x.epoch='bad',
  side:x=>x.side=1,minimum:x=>x.min=500,placedStep:x=>x.placedStep=.01,
  times:x=>x.pairTimes[1][1]=at+176,watermark:x=>x.watermark.times[0]=at+175,
  watermarkSeq:x=>x.watermark.seq++,opposite:x=>x.books[1][0][0][1]=100,
  levels:x=>{x.books[0][1][0][1]=100;x.books[1][0][0][1]=100},
  duplicate:x=>x.books[0][1].push(x.books[0][1][0]),tick:x=>x.step=.01,
  missing:x=>delete x.books,empty:x=>x.books[0][1]=[],negative:x=>x.books[0][1][0][1]=-10
 }))test('Recheck '+size+' | '+label,t=>{
   held(resolve(t,path(size),v=>{if(v.depthProof)mutate(v.depthProof)}))
 })
 for(const [label,mutate] of Object.entries({
  reason:v=>v.reason=size===20?'depth_consumed':'cap_or_depth',debit:v=>v.ownDepth={'.91':[100,99]},
  version:v=>v.executionVersion=executionVersion+'x',step:v=>delete v.step,
  stale:v=>v.observedAt=at+5176,missing:v=>delete v.depthProof
 }))test('Result '+size+' | '+label,t=>held(resolve(t,path(size),mutate)))
 test('Old intent | no placedStep '+size,t=>held(resolve(t,path(size),()=>{},{...intent,placedStep:undefined})))
}

// An initial snapshot is itself an evidence source, before last.seq exists.
for(const kind of ['price','snapshot','across']){
 for(const reverse of [false,true])test('Initial pair | inconsistent '+kind+' '+reverse,()=>{
  const {sent,send}=rig()
  const changed=structuredClone(snapshot),other=structuredClone(snapshot)
  const [a,b]=reverse?[20,100]:[100,20]
  for(const [i,name,p] of [[0,'asks',.92],[1,'bids',.08]]){
   changed[i][name].push({price:p,size:a})
   other[i][name].push({price:p,size:b})
   if(kind==='price')changed[i][name].push({price:p.toFixed(5),size:b})
  }
  if(kind==='across'){
   send(changed)
   send(other)
   send([delta(2,100,20)])
   assert.deepEqual(sent,[100])
  }else{
   send(kind==='price'?changed:[...changed,...other])
   assert.deepEqual(sent,[])
  }
 })
}
test('Initial pair | identical numeric repeats preserve depth',()=>{
 const {sent,send}=rig()
 const same=structuredClone(snapshot)
 same[0].asks.push({price:'0.91000',size:'100.000'})
 send([...same,...snapshot])
 assert.deepEqual(sent,[100])
})
test('Five follower | ambiguous first snapshot rejected before book map',()=>{
 const r=new Releases(null,{wait:5000,clock:true}),b=new Books(meta,500)
 const items=structuredClone(snapshot)
 items[1].bids.push({price:'.09000',size:'20'})
 assert.equal(r.prepareFrame?.(b,items,at)??true,false)
})
test('Five | incomplete frozen ask ladder cannot certify rejection',t=>{
 const items=path(20)
 items[0][1].push({...delta(3,105,4),price_changes:delta(3,105,4).price_changes.map((x,i)=>({...x,price:i?.08:.92}))})
 items[1][1]=[delta(4,185,96)]
 held(resolve(t,items,v=>{if(v.depthProof)v.depthProof.books[0][1].pop()}))
})
test('Five | later contradictory update past first watermark',t=>{
 const events=path(20)
 events[1][1].push(delta(4,170,96))
 held(resolve(t,events))
})

test('Quarantine | ignored older snapshots cannot certify recovery',()=>{
 const {sent,send}=rig()
 const next=delta(3,104,50)
 next.price_changes.forEach((v,i)=>v.price=i?.08:.92)
 send([...snapshot,delta(2,100,20),delta(2,100,100),next])
 assert.deepEqual(sent,[])
 send(snapshot.map(x=>({...x,seq:2,timestamp:at+120})),130)
 assert.deepEqual(sent,[])
 send(snapshot.map(x=>({...x,seq:4,timestamp:at+140})),150)
 assert.deepEqual(sent,[100])
})

test('Quarantine | stale snapshot after new delta inside recovery packet',()=>{
 const {sent,send}=rig()
 const next=delta(3,120,50)
 next.price_changes.forEach((v,i)=>v.price=i?.08:.92)
 send([...snapshot,delta(2,100,20),delta(2,100,100)])
 send([next,...snapshot.map(x=>({...x,seq:2,timestamp:at+125}))],130)
 assert.deepEqual(sent,[])
})

test('Initial pair | missing sequence closes the path without throwing',()=>{
 const {sent,send}=rig()
 const pair=structuredClone(snapshot)
 for(const x of pair){delete x.epoch;delete x.seq}
 assert.doesNotThrow(()=>send(pair))
 assert.deepEqual(sent,[])
 const rel=new Releases(null,{wait:5000,clock:true})
 const b=new Books(meta,500)
 // No consumable pair even for a hand-delivered unsequenced snapshot.
 assert.equal(rel.prepareFrame?.(b,pair,at)??true,false)
})
