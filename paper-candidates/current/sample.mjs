// Synthetic balances only. No prices or orders are read from a server.
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import assert from 'node:assert/strict'
const root=resolve(process.env.PULSE_TEST_ROOT)
const load=file=>import(pathToFileURL(join(root,file+'.mjs')))
const {Ledger:AB}=await load('pulse-ab/ledger')
const {profiles}=await load('pulse-ab/rules')
const {mature}=await load('pulse-ab/execution')
const {Releases}=await load('pulse-ab/base/release')
const {Ledger:Five}=await load('pulse-five/ledger')
const {Store}=await load('pulse-traders/store')
const start=1797991200,t=start*1000+1200,now=t+900000
const cfg={paper:true,version:1,start,after:0,deposit:4114,delay:175}
const condition='0x'+'b'.repeat(64),meta={condition,start,min:5,tokens:['u','d'],end:start+300,rate:.05,tickSize:.01}
const a=new AB(':memory:',cfg),f=new Five(':memory:',cfg),s=new Store(':memory:',cfg,t)
const summary={}
function report(id,v){
 const {unknown,unknownByReason}=v
 assert.equal(Object.values(unknownByReason).reduce((sum,r)=>sum+r.count,0),unknown)
 summary[id]={unknown,unknownByReason,balance:v.balance,held:v.held,unknownExposure:v.unknownExposure}
}
try{
 const order={dollars:5,maxPrice:.94}
 const o=a.post(profiles.fav150,meta,t,1.2,{side:0,order,placedStep:.01})
 const rel=new Releases(null,{wait:5000,clock:true})
 const book={meta,cursors:[{epoch:'E'}],books:[{rx:t},{rx:t}],synced:()=>true}
 rel.add(book,0,t,175,false,v=>mature(a,o,v,meta),undefined,o.id,.94)
 rel.cancel(t+220,'rotation')
 report('ab|fav150',a.state(profiles.fav150,now))
 for(const [id,index,why] of [['late',0,'step'],['late',1,'step'],['late',2,'shutdown'],['fav',1,'step']]){
  const at=t+index*300000
  assert.ok(f.submit(id,{at,start:start+300*index,condition,side:0,order:{dollars:20,maxPrice:.9},rate:.05}))
  f.complete(id,at,{at:at+175,observedAt:at+200,reason:why})
 }
 for(const id of ['late','fav'])report('five|'+id,f.state(id,now))
 const p=s.a.shark.markets.demo={slug:'demo',orders:[
  {id:1,passive:true,px:.46,left:7,placed:t,due:t+175},
  {id:2,sell:true,px:.45,left:2,placed:t,due:t+175}],
  qty:[2,0],paired:0,executions:1,net:-.9,rate:.05}
 s.interrupt('shark',p,'tick',t+400)
 report('traders|shark',s.status('shark',now))
 console.log(JSON.stringify({synthetic:true,now,accounts:summary},null,2))
}finally{a.db.close();f.close();s.db.close()}
