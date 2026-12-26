import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
const load=s=>import(pathToFileURL(join(process.env.PULSE_TEST_ROOT,s+'.mjs')))
const {Ledger}=await load('pulse-five/ledger')
const {Releases}=await load('pulse-five/base/release')
const {Books}=await load('pulse-five/base/nex-book')
const start=1797991200,at=start*1000+200100,market='0x'+'b'.repeat(64),tokens=['u','d']
const intent={start,condition:market,tokens,at,side:0,placedStep:.001,placedEpoch:'E',placedSeq:1,rate:.05,min:5,
 order:{dollars:20,maxPrice:.945}}
const witness={version:1,end:3,rows:[[2,0,at+100,'SELL',.91,100],[2,1,at+100,'BUY',.09,100],[3,0,at+185,'SELL',.91,96],[3,1,at+185,'BUY',.09,96]]}
const conflict={market,start,at:at+210,claims:[['E',2,0,at+100,'SELL',.91,20]]}
function db(t){
 const l=new Ledger(':memory:',{paper:true,version:1,start,after:0})
 t.after(()=>l.close())
 return l
}
const fill={qty:20/.91,gross:20,cost:20.09,fee:.09,price:.91}
function open(l,model='late',withProof=true,reason=''){
 assert.equal(l.submit(model,intent),true)
 l.complete(model,at,{at:at+175,observedAt:at+190,fill,reason,...(withProof?{witness}:{})})
}
function challenge(l,msg=conflict){
 assert.equal(typeof l.dispute,'function','missing late contradiction handling')
 return l.dispute(msg)
}
for(const model of ['late','fav','adaptive'])test('dispute | retain first result and restore hold for '+model,t=>{
 const l=db(t)
 open(l,model)
 assert.equal(l.state(model).available,4093.91)
 assert.deepEqual(challenge(l),[model])
 const row=l.row.get(model,String(at))
 assert.equal(row.state,'unknown')
 assert.equal(row.hold,21.0001)
 assert.equal(row.spent,0)
 assert.equal(row.reason,'evidence_conflict')
 const d=JSON.parse(row.detail)
 assert.deepEqual(d.dispute.previous.tr.fill,fill)
 assert.equal(d.unknownAt,at+210)
 assert.equal(l.state(model).available,4092.9999)
 assert.equal(l.state(model).unknown,1)
 assert.equal(l.use(model,start).waiting,1)
 assert.equal(l.submit(model,{...intent,at:at+1700}),false)
 assert.deepEqual(challenge(l),[])
 assert.deepEqual(l.row.get(model,String(at)),row)
 assert.deepEqual(l.outstanding(at+400000),[])
})
for(const [name,modify] of [
 ['market',m=>m.market='0x'+'d'.repeat(64)],['window',m=>m.start+=300],['epoch',m=>m.claims[0][0]='other'],
 ['unrelated future seq',m=>m.claims[0][1]=4],['malformed token',m=>m.claims[0][2]=9],
 ['identical replay',m=>m.claims[0][6]=100],['older report',m=>m.at=at-80],['pre-upgrade',()=>{}]
])test('dispute | leave untouched '+name,t=>{
 const l=db(t)
 open(l,'late',name!=='pre-upgrade')
 const before=l.row.get('late',String(at))
 const m=structuredClone(conflict)
 modify(m)
 assert.deepEqual(challenge(l,m),[])
 assert.deepEqual(l.row.get('late',String(at)),before)
})
test('dispute | atomic rollback if second row is unwritable',t=>{
 const l=db(t)
 open(l);open(l,'fav')
 l.db.exec("CREATE TRIGGER stop_second BEFORE UPDATE ON trades WHEN (SELECT count(*) FROM trades WHERE state='unknown')>0 BEGIN SELECT RAISE(ABORT,'write_error'); END")
 assert.equal(typeof l.dispute,'function')
 assert.throws(()=>l.dispute(conflict),/write_error/)
 for(const id of ['late','fav'])assert.equal(l.row.get(id,String(at)).state,'open')
})
for(const code of ['late_book','disconnect','book_reconnect','interrupted','shutdown'])test('dispute | reject contradictory fill + '+code,t=>{
 const l=db(t)
 open(l,'late',true,code)
 assert.equal(l.row.get('late',String(at)).state,'unknown')
 assert.equal(l.state('late').available,4092.9999)
})
test('dispute | failing shadow cannot change a real late_book result',()=>{
 const b=new Books({condition:market,start,tokens,tickSize:.001,min:5},500)
 tokens.forEach((asset_id,i)=>b.read({market,event_type:'book',asset_id,epoch:'E',seq:1,timestamp:at-55,
  bids:[{price:i?.09:.90,size:100}],asks:[{price:i?.1:.91,size:100}]},at-50))
 let result
 const rel=new Releases(null,{wait:5000,clock:true})
 const broken={observe(){throw Error('observer')},report(){throw Error('output')}}
 rel.add(b,0,at,175,false,x=>result=x,null,String(at),.945,broken)
 for(const [seq,ts,rx] of [[2,174,176],[3,185,190]]){
  const m={market,event_type:'price_change',timestamp:at+ts,price_changes:tokens.map((asset_id,i)=>({
   asset_id,side:i?'BUY':'SELL',epoch:'E',seq,price:i?.09:.91,size:100}))}
  assert.ok(rel.prepareFrame(b,[m],at+rx))
  rel.read(b,m,at+rx)
 }
 assert.equal(result.reason,'late_book')
 assert.equal(result.lateBook.shadow?.reason,'shadow_error')
 assert.equal(result.fill,undefined)
 assert.equal(result.levels,null)
})
test('dispute | retain notices generated while proof is in transit',t=>{
 const l=db(t)
 open(l)
 assert.deepEqual(challenge(l,{...conflict,at:at+188}),['late'])
})
test('dispute | expose a deficit if reserve already spent',t=>{
 const l=db(t)
 // Synthetic ledger stress only. Leave 20.05 available after the miss.
 const later={...intent,start:start+300,at:at+300000,condition:'0x'+'d'.repeat(64)}
 l.save('late',String(at),{...intent,reserve:21.0001,tr:{at:at+175,observedAt:at+190,reason:'cap_or_depth',witness}})
 assert.ok(l.submit('late',{...later,order:{maxPrice:.945,dollars:(4114-20.05-.0001)/1.05}}))
 l.complete('late',later.at,{at:later.at+175,reason:'disconnect'})
 assert.equal(l.state('late').available,20.05)
 assert.deepEqual(challenge(l),['late'])
 assert.equal(l.state('late').available,-.9501)
 assert.equal(l.state('late').shortfall,.9501)
 assert.equal(l.submit('late',{...later,start:start+600,at:at+600000}),false)
})
for(const [qty,hit] of [[100,false],[20,true]])test('dispute | replacement book volume '+qty,t=>{
 const l=db(t)
 open(l)
 const claims=[['E',2,0,at+100,'book',[[.9,100]],[[.91,qty]]]]
 assert.deepEqual(challenge(l,{...conflict,claims}),hit?['late']:[])
})
for(const [qty,hit] of [[100,false],[20,true]])test('dispute | delta at initial snapshot volume '+qty,t=>{
 const l=db(t)
 const initial=[[at-55,[[.9,100]],[[.91,100]]],[at-55,[[.09,100]],[[.10,100]]]]
 assert.ok(l.submit('late',intent))
 l.complete('late',at,{at:at+175,observedAt:at+190,fill,witness:{...witness,initial}})
 const claims=[['E',1,0,at-55,'SELL',.91,qty]]
 assert.deepEqual(challenge(l,{...conflict,claims}),hit?['late']:[])
})

import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
test('dispute | local IPC flush and replay before first decision',async t=>{
 const {publish}=await load('zerbit-competition/public-feed')
 const {follow}=await load('pulse-five/base/public-feed')
 const id='pulse-'+randomUUID()
 const path=process.platform==='win32'?'\\\\.\\pipe\\'+id:join(tmpdir(),id)
 const p=publish(path)
 t.after(()=>p.close())
 const meta={condition:market,tokens,start,tickSize:.001,tickVersion:1}
 const b=new Books(meta,500)
 for(const [i,asset_id] of tokens.entries())b.read({market,event_type:'book',asset_id,epoch:'E',seq:3,timestamp:at+185,
  bids:[{price:i?.09:.90,size:100}],asks:[{price:i?.1:.91,size:100}]},at+185)
 assert.equal(typeof p.paired.dispute,'function')
 async function replay(sendDispute){
  const messages=[]
  let closed=false
  const sock=follow(meta,'unused',path,true)
  sock.onmessage=e=>messages.push(JSON.parse(e.data))
  sock.onclose=()=>{closed=true}
  t.after(()=>sock.close())
  for(let i=0;i<200&&!p.paired.count();i++)await wait(5)
  assert.equal(p.paired.count(),1)
  p.paired.push(b,'[]',at+190)
  if(sendDispute){
   p.paired.dispute(meta,[{market,event_type:'price_change',timestamp:at+100,
    price_changes:[{asset_id:'u',epoch:'E',seq:2,side:'SELL',price:.91,size:20}]}],at+210)
   p.paired.reset()
  }
  for(let i=0;i<200&&(sendDispute?!closed:!messages.length);i++)await wait(5)
  return messages
 }
 const sent=await replay(true)
 assert.equal(sent.length,2)
 assert.equal(sent[1].event_type,'paired_dispute')
 assert.deepEqual(sent[1].claims,conflict.claims)
 const next=await replay(false)
 assert.deepEqual(next[0][0].pairedAlerts,[conflict])
})
