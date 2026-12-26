import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
const {MarketFeeds}=await import(pathToFileURL(join(process.env.PULSE_TEST_ROOT,'zerbit-competition/market-feeds.mjs')))
const at=1797991400100,market='0x'+'b'.repeat(64),tokens=['u','d']
function snap(seq,t,tick,n=100){
 return tokens.map((asset_id,i)=>({event_type:'book',market,asset_id,epoch:'E',seq,
  timestamp:at+t,tick_size:tick,bids:[{price:i?.09:.90,size:i?n:100}],asks:[{price:i?.10:.91,size:i?100:n}]}))
}
function delta(seq,t,size=100){
 return {market,event_type:'price_change',timestamp:at+t,price_changes:tokens.map((asset_id,i)=>({
  asset_id,side:i?'BUY':'SELL',epoch:'E',seq,price:i?.09:.91,size}))}
}
function grid(t,new_tick_size){
 return {market,event_type:'tick_size_change',timestamp:at+t,asset_id:'u',new_tick_size}
}
function rig(t,n=2){
 const orig=globalThis.WebSocket
 globalThis.WebSocket=class{readyState=1;send(){}close(){}}
 t.after(()=>{globalThis.WebSocket=orig})
 let now=at
 t.mock.method(Date,'now',()=>now)
 const sent=[],resets=[]
 const meta={start:1797991200,condition:market,tokens,tickSize:.001,min:5,rate:.05}
 const feeds=new MarketFeeds({limit:500,dual:true,third:n===3,transport:'js',fault(){},onPrint(){},onClose(){},proofWait:5000,printsOnly:true,
  relay:{paired:{count:()=>1,push:b=>sent.push([b.cursors[0].seq,b.meta.tickSize]),reset:()=>resets.push(now-at)},reset(){},push(){}}})
 feeds.meta=meta
 const ids=feeds.lanes.map(l=>l.id)
 function connect(time){
  now=at+time
  for(const l of feeds.lanes){
   if(l.socket)l.socket.onclose({code:1006})
   feeds.connect(l,meta,now)
   l.socket.onopen()
  }
 }
 function send(time,msg,which=ids){
  now=at+time
  for(const id of which)feeds.lanes[id].socket.onmessage({data:JSON.stringify(msg)})
 }
 connect(0)
 return {send,connect,sent,resets,feeds}
}

for(const variant of ['bad transition','bad snapshot','two reconnects','split control']){
 test('guard | preserve sequence after '+variant,t=>{
  const {send,connect,sent,feeds}=rig(t)
  send(1,snap(1,0,.001))
  const changes=[delta(2,5,20),delta(3,6,0)]
  if(variant==='bad snapshot')send(10,[changes[0],...snap(3,6,.003,20)])
  else if(variant==='split control'){
   send(10,changes)
   send(10,grid(8,.003))
  }else send(10,[...changes,grid(8,.003)])
  assert.ok(feeds.lanes.every(l=>l.socket===null))
  connect(30)
  if(variant==='two reconnects'){
   send(31,[delta(2,5,20),grid(30,.003)])
   connect(35)
  }
  const earlier=sent.splice(0)
  assert.equal(earlier[0][0],1)
  send(40,snap(2,39,.001))
  send(50,snap(3,49,.001))
  assert.deepEqual(sent,[],'observed seq=3 must survive a tick failure')
  send(60,snap(4,59,.001))
  assert.deepEqual(sent,[[4,.001]])
 })
}

for(const order of ['01','10','012','201']){
 test('guard | contradictory steps veto initial publication '+order,t=>{
  const {send,sent}=rig(t,order.length)
  for(const id of order)send(1,snap(1,0,id==='0'?.01:.001),[+id])
  send(20,delta(2,10))
  assert.deepEqual(sent,[],'a matching depth update cannot resolve a tick conflict')
  send(31,snap(3,30,.001))
  assert.deepEqual(sent,[[3,.001]])
 })
}
test('guard | missing secondary step is not a contrary claim',t=>{
 const {send,sent}=rig(t)
 send(1,snap(1,0,.01),[0])
 send(1,snap(1,0),[1])
 assert.deepEqual(sent,[[1,.01]])
})
test('guard | unequal snapshot times cannot hide a contradictory step',t=>{
 const {send,sent}=rig(t)
 send(2,snap(1,1,.01),[0])
 send(2,snap(1,0,.001),[1])
 assert.deepEqual(sent,[])
 send(31,snap(2,30,.001))
 assert.deepEqual(sent,[[2,.001]])
})
test('guard | conflicting tick values in the same lane require fresh evidence',t=>{
 const {send,sent}=rig(t)
 const items=snap(1,0,.001)
 items[0].tick_size=.01
 send(1,items)
 assert.deepEqual(sent,[])
 send(31,snap(2,30,.001))
 assert.deepEqual(sent,[[2,.001]])
})
test('guard | an explicit market step transition still resets the paired stream',t=>{
 const {send,resets}=rig(t)
 send(1,snap(1,0,.001))
 send(14,grid(10,.01),[0])
 assert.ok(resets.length)
})
test('guard | regular deltas do not postpone resync of a disputed grid',t=>{
 const {send,feeds,connect}=rig(t)
 send(1,snap(1,0,.01),[0])
 send(1,snap(1,0,.001),[1])
 for(let i=2;i<=18;i++)send(i*200,delta(i,i*200-1))
 assert.ok(feeds.lanes.some(l=>feeds.paired.needsRefresh(l.book,at+3600)))
 connect(3610)
 assert.ok(feeds.lanes.every(l=>!feeds.paired.needsRefresh(l.book,at+3611)))
 send(3620,snap(19,3619,.001))
 assert.ok(feeds.lanes.every(l=>!feeds.paired.needsRefresh(l.book,at+3621)))
})
test('guard | explicit transitions tied across lanes must also agree',t=>{
 const {send,sent}=rig(t)
 send(1,snap(1,0,.001))
 send(14,grid(10,.01),[0])
 send(14,grid(10,.001),[1])
 send(25,delta(2,20))
 assert.deepEqual(sent,[[1,.001]])
 send(35,snap(3,30,.001))
 assert.deepEqual(sent,[[1,.001],[3,.001]])
})
for(const variant of ['primary','secondary','one token','three lines','batch']){
 test('guard | duplicate with unchanged grid '+variant,t=>{
  const {send,sent,resets}=rig(t,variant==='three lines'?3:2)
  send(1,snap(1,0,.001))
  send(12,delta(2,10,87))
  const repeat=snap(2,10,.001,87)
  if(variant==='batch'){
   send(25,[...repeat,delta(3,23,99)],[1])
   send(26,delta(3,23,99),[0])
  }else{
   send(14,variant==='one token'?repeat[0]:repeat,[variant==='primary'?0:1])
   send(26,delta(3,23,99))
  }
  assert.deepEqual(resets,[],'same step must not close a pending subscriber')
  assert.deepEqual(sent,[[1,.001],[2,.001],[3,.001]])
 })
}
for(const kind of ['grid','depth','timestamp']){
 test('guard | a changed '+kind+' is not an exact duplicate',t=>{
  const {send,resets}=rig(t)
  send(1,snap(1,0,.001))
  send(12,delta(2,10,87))
  send(14,snap(2,kind==='timestamp'?11:10,kind==='grid'?.01:.001,kind==='depth'?20:87),[1])
  assert.ok(resets.length)
 })
}

for(const variant of ['same packet','split','reconnect','same epoch again','prior snapshot','one lane']){
 test('guard | time before first snapshot '+variant,t=>{
  const {connect,send,sent}=rig(t)
  const older=snap(4,9),change=delta(3,10,20)
  if(variant==='same packet')send(12,[change,...older])
  else{
   if(variant==='prior snapshot')send(11,snap(3,10))
   else send(11,change,variant==='one lane'?[0]:undefined)
   if(['reconnect','same epoch again','prior snapshot'].includes(variant))connect(12)
   if(variant==='same epoch again'){send(13,delta(2,1));connect(14)}
   sent.length=0
   send(15,older)
  }
  assert.deepEqual(sent,[],'a higher sequence cannot hide an older timestamp')
  send(25,snap(5,20))
  assert.deepEqual(sent,[[5,.001]],'fresh pair recovers')
 })
}
test('guard | a newer sequence may legitimately share the same millisecond',t=>{
 const {send,sent}=rig(t)
 send(12,[delta(3,10,20),...snap(4,10)])
 assert.deepEqual(sent,[[4,.001]])
})

for(const order of ['01','10'])test('guard | staggered token snapshots '+order,t=>{
 const {send,sent}=rig(t)
 for(const i of order)send(15,[snap(2,10,i==='0'?.01:.001)[0],snap(1,5,.001)[1]],[+i])
 const d=delta(2,10)
 d.price_changes.shift()
 send(16,d)
 assert.deepEqual(sent,[])
})
for(const type of ['old snapshot','reconnect delta','reconnect book'])test('guard | notify disputes for '+type,t=>{
 const {send,feeds,connect}=rig(t)
 const notes=[]
 feeds.relay.paired.dispute=(m,items)=>notes.push(items)
 send(1,snap(1,0,.001))
 send(110,delta(2,100,20))
 send(190,delta(3,185,96))
 if(type.startsWith('reconnect'))connect(191)
 send(192,type.includes('delta')?delta(2,100,100):snap(2,100,.001,100))
 assert.ok(notes.length>0)
})

test('guard | stale token must not change the market grid in a timestamp tie',t=>{
 const {send,sent}=rig(t)
 send(15,[snap(2,10,.001)[0],snap(1,10,.01)[1]])
 const d=delta(2,10)
 d.price_changes.shift()
 send(16,d)
 assert.ok(sent.every(([seq,step])=>step===.001))
})
