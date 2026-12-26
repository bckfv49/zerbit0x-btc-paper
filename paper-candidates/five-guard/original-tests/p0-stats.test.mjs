import test from 'node:test'
import assert from 'node:assert/strict'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
const root=resolve(process.env.PULSE_TEST_ROOT)
const load=file=>import(pathToFileURL(join(root,file+'.mjs')))
const {Ledger}=await load('pulse-five/ledger')
const {Store}=await load('pulse-traders/store')
const start=1797991200,t=start*1000+1200
const cfg={paper:true,version:1,start,after:0,deposit:4114,delay:175}
const condition='0x'+'b'.repeat(64)
test('P0 Five | separate unknowns by model, reason, held and detection age without stale cache',()=>{
 const l=new Ledger(':memory:',cfg)
 try{
  for(const [id,index,why] of [['late',0,'step'],['late',1,'step'],['late',2,'shutdown'],['fav',1,'step']]){
   const at=t+index*300000
   assert.equal(l.submit(id,{at,start:start+300*index,condition,side:0,order:{dollars:20,maxPrice:.9},rate:.05}),true)
   l.complete(id,at,{at:at+175,observedAt:at+200,reason:why})
  }
  for(const now of [t+900000,t+1800000]){
   const s=l.state('late',now)
   assert.equal(s.unknown,3)
   assert.equal(s.unknownByReason?.step?.count,2)
   assert.equal(s.unknownByReason.step.oldestAgeMs,now-t-200)
   assert.equal(s.unknownByReason.step.youngestAgeMs,now-t-300200)
   assert.equal(s.unknownByReason.step.held,42.0002)
   assert.equal(s.unknownByReason.shutdown.count,1)
   assert.equal(l.state('fav',now).unknownByReason.step.count,1)
  }
 }finally{l.close()}
})
test('P0 Traders | count cash and sell exposure separately, old undated rows never get fake ages',()=>{
 const s=new Store(':memory:',cfg,t)
 try{
  const a=s.a.shark
  a.markets.m={orders:[],executions:0,paired:0,net:0,rate:.05,unknownOrders:[
   {passive:true,px:.46,left:7,placed:t,unknownAt:t+100,unknownReason:'tick'},
   {sell:true,px:.45,left:2,placed:t,unknownAt:t+400,unknownReason:'tick'},
   {passive:true,px:.46,left:1,placed:t-1000}]}
  const v=s.status('shark',t+1000)
  assert.equal(v.unknown,3)
  assert.equal(v.unknownByReason?.tick?.count,2)
  assert.equal(v.unknownByReason.tick.held,3.22)
  assert.equal(v.unknownByReason.tick.sellShares,2)
  assert.equal(v.unknownByReason.tick.oldestAgeMs,900)
  assert.equal(v.unknownByReason.tick.youngestAgeMs,600)
  assert.equal(v.unknownByReason.legacy.undated,1)
  assert.equal(v.unknownByReason.legacy.oldestAgeMs,null)
  assert.equal(v.unknownByReason.legacy.oldestOrderAgeMs,2000)
 }finally{s.db.close()}
})
