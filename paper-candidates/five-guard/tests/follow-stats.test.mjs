import test from 'node:test'
import assert from 'node:assert/strict'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
const root=resolve(process.env.PULSE_TEST_ROOT)
const load=file=>import(pathToFileURL(join(root,file+'.mjs')))
const {Ledger}=await load('pulse-five/ledger')
const {Ledger:AB}=await load('pulse-ab/ledger')
const {profiles}=await load('pulse-ab/rules')
const {Store}=await load('pulse-traders/store')
const start=1797991200,at=start*1000+1200,now=at+300000
const cfg={paper:true,version:1,start,after:0,deposit:4114,delay:175}
const condition='0x'+'b'.repeat(64)
const order={dollars:20,maxPrice:.945}
function verify(s,cash,sellShares=0,count=1){
 assert.equal(s.unknown,count)
 assert.ok(s.unknownExposure,'missing unknown capital status')
 assert.equal(s.unknownExposure.cash,cash)
 assert.equal(s.unknownExposure.sellShares,sellShares)
 assert.equal(s.unknownExposure.alert,count>0)
 assert.ok(Math.abs(s.unknownExposure.pct-100*cash/s.balance)<1e-6)
}
test('Five capital | excludes sending, no automatic release, no account mixing',t=>{
 const f=new Ledger(':memory:',cfg);t.after(()=>f.close())
 for(const n of [0,1]){
  const stamp=at+300000*n
  f.submit('late',{order,at:stamp,start:start+300*n,side:0,rate:.05,condition})
  if(!n)f.complete('late',stamp,{at:at+175,observedAt:at+210,reason:'shutdown'})
 }
 for(const time of [now,now+14*86400000]){
  const v=f.state('late',time)
  assert.equal(v.held,42.0002)
  verify(v,21.0001)
  verify(f.state('fav',time),0,0,0)
 }
})
test('AB capital | disputed remainder excludes paid quantity across settlement',t=>{
 const a=new AB(':memory:',cfg);t.after(()=>a.db.close())
 const profile=profiles.fav150,m={condition,start,rate:.05,tokens:['u','d'],min:5}
 const o=a.post(profile,m,at,1.2,{side:0,placedStep:.01,partial:true,order:{shares:50,maxPrice:.46}})
 o.qty=3;o.cost=1.38;o.gross=1.38;o.waiting=false;o.live=true
 a.end(o,'disconnect',{at:at+800})
 verify(a.state(profile,now),21.62)
 a.settle(m,1,now,'fixture')
 const v=a.state(profile,now+1000)
 assert.equal(v.balance,4114-1.38)
 verify(v,21.62)
})
test('Traders capital | unverified sale alone triggers alarm at zero dollars',t=>{
 const s=new Store(':memory:',cfg,at);t.after(()=>s.db.close())
 const p=s.a.shark.markets.demo={orders:[],executions:1,paired:0,net:-.9,rate:.05,qty:[2,0],
   unknownOrders:[{sell:true,px:.45,left:2,placed:at,unknownAt:at+400,unknownReason:'tick'}]}
 verify(s.status('shark',now),0,2)
 p.unknownOrders.push({passive:true,px:.46,left:7,placed:at,unknownAt:at+80,unknownReason:'tick'})
 verify(s.status('shark',now),3.22,2,2)
})
test('Capital | zero denominator stays undetermined',async()=>{
 const api=await load('zerbit-competition/unknown')
 assert.equal(typeof api.unknownStatus,'function')
 assert.equal(api.unknownStatus([],now,0).unknownExposure.pct,null)
})
