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
import {mkdtempSync,rmSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {tmpdir} from 'node:os'
import {DatabaseSync} from 'node:sqlite'

function rig(n=2){
 const lanes=Array.from({length:n},(_,id)=>({id,book:new Books(meta,500)}))
 const sent=[],resets=[]
 let listening=true
 const out={count:()=>Number(listening),push:b=>sent.push(b.cursors[0].seq),reset:()=>resets.push(true)}
 const feeds={lanes,meta,relay:{paired:out},health:{},fault(){},limit:500}
 const pair=new PairedRelay(feeds,()=>true)
 function send(items,t=110,which=lanes){
  for(const l of which){
   for(const x of items)l.book.read(x,at+t)
   pair.accept(l,JSON.stringify(items),at+t)
  }
 }
 return {sent,send,feeds,pair,lanes,resets,listen:x=>{listening=x}}
}
const snap=(seq,t,n=100)=>snapshot.map((x,i)=>{
 const v=structuredClone(x)
 v.seq=seq;v.timestamp=at+t
 v[i?'bids':'asks'][0].size=n
 return v
})
for(const n of [2,3])for(const layout of ['packet','split','offline','one token','one lane']){
 test('recovery | no pre-snapshot rollback '+n+' '+layout,()=>{
  const {send,sent,listen,lanes}=rig(n)
  const d=delta(3,-10,20),s=snap(2,-20)
  if(layout==='one token')d.price_changes.pop()
  if(layout==='offline')listen(false)
  if(layout==='packet')send([d,...s],0)
  else{
   send([d],0,layout==='one lane'?[lanes.at(-1)]:lanes)
   listen(true)
   send(s,10)
  }
  assert.deepEqual(sent,[],'no decision on seq=2 after 3 was received')
  send(snap(4,20),30)
  assert.deepEqual(sent,[4],'new complete snapshot should allow a clean baseline')
 })
}
test('recovery | older repeats cannot lower the pre-snapshot watermark',()=>{
 const {send,sent}=rig()
 send([delta(5,-10,40)],0)
 send([delta(3,-20,20)],10)
 send(snap(4,10),20)
 assert.deepEqual(sent,[])
 send(snap(6,30),40)
 assert.deepEqual(sent,[6])
})
test('recovery | unproved epoch switch cannot supersede a missing baseline',()=>{
 const {send,sent}=rig()
 send([delta(5,-10,40)],0)
 const wrong=snap(6,0).map(x=>({...x,epoch:'old'}))
 send(wrong,10)
 assert.deepEqual(sent,[])
})
test('recovery | superseding snapshot in the same frame restores baseline',()=>{
 const {send,sent}=rig()
 send([delta(3,-10,40),...snap(4,0)],10)
 assert.deepEqual(sent,[4])
})
for(const kind of ['both','one','deep','delete']){
 test('recovery | exact replacement after delta '+kind,()=>{
  const {send,sent,resets,lanes}=rig()
  const s=snap(1,-20)
  const next=snap(2,10,87)
  if(kind==='deep'||kind==='delete'){
   s[0].asks.push({price:.95,size:18})
   s[1].bids.push({price:.05,size:18})
   if(kind==='deep'){
    next[0].asks.unshift({price:.95,size:18})
    next[1].bids.unshift({price:.05,size:18})
   }
  }
  send(s,0)
  const d=delta(2,10,87)
  if(kind==='delete'){
   d.price_changes.forEach((v,i)=>{v.price=i?.05:.95;v.size=0})
   next[0].asks[0].size=100;next[1].bids[0].size=100
  }
  send([d],15)
  send(kind==='one'?[next[0]]:next,20,[lanes[1]])
  send([delta(3,30,99)],35)
  assert.deepEqual(sent,[1,2,3])
  assert.equal(resets.length,0,'identical repeat must not kill a pending order')
 })
}
test('recovery | conflicting deep level cannot be silently accepted',()=>{
 const {send,sent,resets}=rig()
 send(snap(1,-20),0)
 send([delta(2,10,87)],15)
 const dirty=snap(2,10,87)
 dirty[0].asks.push({price:.95,size:19})
 send(dirty,20)
 send([delta(3,30,99)],35)
 assert.deepEqual(sent,[1,2])
 assert.ok(resets.length>0)
 send(snap(4,40),45)
 assert.deepEqual(sent,[1,2,4])
})
test('recovery | unresolved conflict requests a fresh connection, without dropping pinned work',async()=>{
 const {MarketFeeds}=await load('zerbit-competition/market-feeds')
 let busy=true
 const feeds=new MarketFeeds({limit:500,dual:true,fault(){},onClose(){},pinned:()=>busy,
  relay:{paired:{count:()=>1,push(){},reset(){}},reset(){}}})
 feeds.paired=new PairedRelay(feeds,()=>true)
 feeds.meta=meta
 for(const l of feeds.lanes){
  l.socket={readyState:1,send(){},close(){}}
  l.book=new Books(meta,500);l.book.lane=l.id;l.opened=at
  const send=(arr,t)=>{
   for(const x of arr)l.book.read(x,t)
   feeds.paired.accept(l,JSON.stringify(arr),t)
  }
  send(snap(1,0),at)
  if(l.id)send([delta(2,10,20),delta(2,10,100)],at+20)
  else send([delta(2,10,20)],at+20)
  send([delta(3,3990,98)],at+4000)
 }
 feeds.tick(meta,at+4000)
 assert.ok(feeds.lanes[1].socket)
 busy=false
 feeds.tick(meta,at+4001)
 assert.equal(feeds.lanes[1].socket,null)
 assert.ok(feeds.lanes[0].socket)
})
function fileFixture(t){
 const dir=mkdtempSync(join(tmpdir(),'pulse-ledger-'))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 return join(dir,'paper.sqlite')
}
test('owner | second writer blocked before recovery of sending',t=>{
 const path=fileFixture(t),first=new Ledger(path,cfg)
 try{
  first.submit('late',intent)
  assert.throws(()=>{const other=new Ledger(path,cfg);other.close()},/five_ledger_in_use/)
  assert.equal(first.row.get('late',String(at)).state,'sending')
  const reader=new DatabaseSync(path,{readOnly:true})
  try{assert.equal(reader.prepare('SELECT state FROM trades').get().state,'sending')}finally{reader.close()}
 }finally{first.close()}
 const next=new Ledger(path,cfg)
 try{assert.equal(next.row.get('late',String(at)).state,'unknown')}finally{next.close()}
})
test('owner | bad configuration cannot strand the lock',t=>{
 const path=fileFixture(t)
 const test=`
  import assert from 'node:assert/strict'
  import {Ledger} from ${JSON.stringify(pathToFileURL(join(process.env.PULSE_TEST_ROOT,'pulse-five/ledger.mjs')).href)}
  const cfg=${JSON.stringify(cfg)},path=${JSON.stringify(path)}
  new Ledger(path,cfg).close()
  assert.throws(()=>new Ledger(path,{...cfg,after:1}),/consistency/)
  new Ledger(path,cfg).close()
 `
 const result=spawnSync(process.execPath,['--input-type=module','-'],{input:test,encoding:'utf8'})
 assert.equal(result.status,0,result.stderr)
})
function orderFilled(l,id){
 assert.equal(l.submit(id,intent),true)
 l.complete(id,at,{at:at+175,observedAt:at+190,fill:{qty:20/.91,cost:20.09,gross:20,fee:.09}})
}
for(const id of ['late','fav','adaptive'])for(const gap of [200,1600]){
 test('reserve | recheck actual window inside transaction '+id+' '+gap,t=>{
  const l=ledger(t)
  orderFilled(l,id)
  assert.equal(l.submit(id,{...intent,at:at+gap}),false)
  assert.equal(l.use(id,start).count,1)
  assert.equal(l.state(id).available,4093.91)
 })
}
test('reserve | ignore stale cached cash from a different window',t=>{
 const l=ledger(t)
 const initial=l.state('late')
 for(let i=0;i<195;i++){
  const order={...intent,start:start+300*i,at:at+300000*i}
  assert.ok(l.submit('late',order))
  l.complete('late',order.at,{at:order.at+175,observedAt:order.at+185,reason:'disconnect'})
 }
 assert.ok(l.state('late').available<21)
 l.cache.late=initial
 assert.equal(l.submit('late',{...intent,start:start+300*195,at:at+300000*195}),false)
 assert.equal(l.state('late').available,18.9805)
})
test('reserve | a failed write rolls back its reservation',t=>{
 const l=ledger(t),old=l.save
 l.save=function(...args){old.call(this,...args);throw Error('write fault')}
 assert.throws(()=>l.submit('late',intent),/write fault/)
 assert.equal(l.use('late',start).waiting,0)
 assert.equal(l.state('late').available,4114)
})

for(const [name,frames,changed] of [
 ['no level change',[[176,[delta(2,175,100)]]],[false,false]],
 ['thinner',[[176,[delta(2,175,20)]]],[true,true]],
 ['thinner then restored',[[176,[delta(2,173,20),delta(3,175,100)]]],[true,true]],
 ['one ms before',[[174,[delta(2,174,20)]]],null],
 ['at target',[[175,[delta(2,175,100)]]],null],
 ['only confirmation late',[[175,[delta(2,170,100)]]],null],
 ['one ms after (watermark only)',[],null]
]){
 test('late_book | preserve clocks and price boundary '+name,t=>{
  const l=ledger(t),r=new Releases(null,{wait:5000,clock:true}),b=new Books(meta,500)
  for(const x of snapshot)b.read(x,at-10)
  l.submit('late',intent)
  let result
  r.add(b,0,at,175,false,x=>{
   result=x
   if(x.reason)l.complete('late',at,x)
  },undefined,String(at),.945)
  const seq=frames.length?frames[0][1].length+1:1
  const confirm=name.startsWith('one ms after')?176:185
  const seen=name==='only confirmation late'?501:195
  for(const [rx,items] of [...frames,[seen,[delta(seq+1,confirm,30)]]]){
   assert.ok(r.prepareFrame(b,items,at+rx))
   for(const x of items)r.read(b,x,at+rx)
  }
  assert.equal(result.observedAt,at+seen)
  if(!changed){
   assert.equal(result.reason,undefined)
   assert.equal(result.lateBook,undefined)
   assert.equal(result.levels[0][1],name==='one ms before'?20:100)
   return
  }
  const row=l.row.get('late',String(at))
  assert.equal(row.reason,'late_book')
  assert.equal(row.state,'unknown')
  assert.equal(row.hold,21.0001)
  const tr=JSON.parse(row.detail).tr
  assert.equal(tr.levels,null)
  assert.ok(!tr.depthProof&&!tr.fill)
  assert.deepEqual(tr.lateBook?.pairTimes,[[at+175,at+176],[at+175,at+176]])
  assert.deepEqual(tr.lateBook.changed,changed)
  assert.deepEqual(tr.lateBook.cursors,[['E',seq],['E',seq]])
 })
}

for(const variant of ['single','two','after conflict'])test('recovery | contested sequence needs a newer snapshot '+variant,()=>{
 const {send,sent}=rig()
 if(variant==='after conflict'){
  send(snap(1,0),0)
  send([delta(2,10,20),delta(2,10,100)],15)
  send(snap(2,10),20)
  assert.deepEqual(sent,[1])
  send(snap(3,25),30)
  assert.deepEqual(sent,[1,3])
 }else{
  send([delta(3,10,20),...(variant==='two'?[delta(3,10,100)]:[]),...snap(3,10)],15)
  assert.deepEqual(sent,[])
  send(snap(4,20),30)
  assert.deepEqual(sent,[4])
 }
})
test('recovery | replay of the exact last delta after identical snapshot',()=>{
 const {send,sent,resets,lanes}=rig()
 send(snap(1,0),0)
 send([delta(2,10,87)],15)
 send(snap(2,10,87),20,[lanes[1]])
 send([delta(2,10,87)],22,[lanes[1]])
 send([delta(3,30,99)],35)
 assert.deepEqual(sent,[1,2,3])
 assert.deepEqual(resets,[])
})
test('recovery | conflict is still detected after identical snapshot',()=>{
 const {send,sent,resets,lanes}=rig()
 send(snap(1,0),0)
 send([delta(2,10,87)],15)
 send(snap(2,10,87),20,[lanes[1]])
 send([delta(2,10,20)],22,[lanes[1]])
 send([delta(3,30,99)],35)
 assert.deepEqual(sent,[1,2])
 assert.ok(resets.length)
})
for(const seq of [2,3])test('recovery | real disconnect and tick cannot erase pre-snapshot barrier '+seq,async t=>{
 const {MarketFeeds}=await load('zerbit-competition/market-feeds')
 t.mock.method(Math,'random',()=>.03)
 let now=at
 t.mock.method(Date,'now',()=>now)
 const original=globalThis.WebSocket
 globalThis.WebSocket=class{readyState=1;send(){}close(){}}
 t.after(()=>{globalThis.WebSocket=original})
 const sent=[]
 const feeds=new MarketFeeds({limit:500,dual:true,fault(){},onPrint(){},onClose(){},proofWait:5000,printsOnly:true,
  relay:{paired:{count:()=>1,push:b=>sent.push(b.cursors[0].seq),reset(){}},reset(){},push(){}}})
 const send=items=>{for(const l of feeds.lanes)l.socket.onmessage({data:JSON.stringify(items)})}
 for(const l of feeds.lanes){feeds.connect(l,meta,at);l.socket.onopen()}
 feeds.tick(meta,now)
 now=at+20
 send([delta(3,18,20),...snap(2,16)])
 const initial=sent.splice(0)
 for(const l of feeds.lanes)l.socket.onclose({code:1006})
 now=at+450;feeds.tick(meta,now)
 for(const l of feeds.lanes)l.socket.onopen()
 now=at+470;send(snap(seq,16))
 assert.deepEqual(sent,[],'old snapshot crossed reconnect')
 // A jump from 2 directly to 4 triggers the producer's existing gap
 // disconnect. Advance one step and require 3 itself to stay quarantined.
 if(seq===2){
  now=at+480;send(snap(3,475))
  assert.deepEqual(sent,[])
 }
 now=at+490;send(snap(4,485))
 assert.deepEqual(sent,[4])
 assert.deepEqual(initial,[])
})
test('recovery | new market can start its own sequence',()=>{
 const {send,sent,lanes,feeds}=rig()
 send([delta(5,0,20)],5)
 const m=feeds.meta={...meta,start:start+300,condition:'0x'+'a'.repeat(64)}
 for(const l of lanes)l.book=new Books(m,500)
 send(snap(1,20).map(x=>({...x,market:m.condition})),25)
 assert.deepEqual(sent,[1])
})
test('recovery | fresh connections can advance to an independent epoch',()=>{
 const {send,sent,lanes}=rig()
 send([delta(5,0,20)],5)
 for(const l of lanes)l.book=new Books(meta,500)
 send(snap(1,20).map(x=>({...x,epoch:'new'})),25)
 assert.deepEqual(sent,[1])
})

for(const variant of ['same','conflicting','skipped'])test('recovery | fresh socket after '+variant+' snapshot',()=>{
 const {send,sent,lanes,pair}=rig()
 if(variant==='skipped')send([delta(3,10,20)],15)
 else send(snap(3,10,20),15)
 pair.reset('disconnect')
 sent.length=0
 for(const l of lanes)l.book=new Books(meta,500)
 send(snap(3,10,variant==='same'?20:100),20)
 assert.deepEqual(sent,variant==='same'?[3]:[])
 if(variant!=='same'){
  send(snap(4,30),35)
  assert.deepEqual(sent,[4])
 }
})
test('recovery | sequenced gap cannot disappear before paired scan',async t=>{
 const {MarketFeeds}=await load('zerbit-competition/market-feeds')
 t.mock.method(Math,'random',()=>.03)
 let now=at
 t.mock.method(Date,'now',()=>now)
 const original=globalThis.WebSocket
 globalThis.WebSocket=class{readyState=1;send(){}close(){}}
 t.after(()=>{globalThis.WebSocket=original})
 const sent=[]
 const feeds=new MarketFeeds({limit:500,dual:true,fault(){},onPrint(){},onClose(){},proofWait:5000,printsOnly:true,
  relay:{paired:{count:()=>1,push:b=>sent.push(b.cursors[0].seq),reset(){}},reset(){},push(){}}})
 const send=items=>{for(const l of feeds.lanes)l.socket.onmessage({data:JSON.stringify(items)})}
 for(const l of feeds.lanes){feeds.connect(l,meta,at);l.socket.onopen()}
 feeds.tick(meta,now)
 send(snap(1,0))
 now=at+20;send([delta(3,18,20)])
 assert.ok(feeds.lanes.every(l=>l.socket===null))
 now=at+450;feeds.tick(meta,now)
 for(const l of feeds.lanes)l.socket.onopen()
 now=at+470;send(snap(2,450))
 now=at+480;send(snap(3,475))
 assert.deepEqual(sent,[1])
 now=at+490;send(snap(4,485))
 assert.deepEqual(sent,[1,4])
})
test('recovery | identical snapshot batched with the next delta',()=>{
 const {send,sent,resets,lanes}=rig()
 send(snap(1,0),0)
 send([delta(2,10,20)],15)
 send([...snap(2,10,20),delta(3,20,99)],25,[lanes[1]])
 send([delta(3,20,99)],26,[lanes[0]])
 assert.deepEqual(sent,[1,2,3])
 assert.deepEqual(resets,[])
})

test('recovery | another failed frame cannot lower the floor after reconnect',()=>{
 const {send,sent,lanes,pair}=rig()
 send([delta(5,5,20)],10)
 for(const l of lanes){
  l.book=new Books(meta,500)
  // Simulate the publisher's failed read hook on a second interrupted socket.
  if(pair.quarantine)pair.quarantine(l,[delta(2,20,20)],25)
  else pair.accept(l,JSON.stringify([delta(2,20,20)]),25)
  l.book=new Books(meta,500)
 }
 send(snap(3,30),35)
 assert.deepEqual(sent,[])
 send(snap(6,40),45)
 assert.deepEqual(sent,[6])
})
