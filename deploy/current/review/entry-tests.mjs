import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {screening,RiskWindow,windowMs,protectedFill} from '../opt/zerbit-competition/entry-risk.mjs'
import {makeReplay,archiveAccount} from '../opt/zerbit-competition/settled.mjs'
import {belongs} from '../opt/zerbit-competition/common.mjs'
import {exposurePlan,reducing,effective as start} from '../opt/pulse-traders/entry-budget.mjs'
import {distanceGate} from '../opt/pulse-ab/rules.mjs'
import {decision} from '../opt/pulse-five/rules.mjs'
import {cross,scenarios} from '../opt/zerbit-competition/competition.mjs'
import {computeBatch} from '../opt/pulse-book/batch.mjs'
const at=start*1000+70000,m={start,rate:.05,min:5},r={...m,at,order:{shares:50,maxPrice:.46},side:0,sec:70,leg:'big',reserve:24.16,model:'replica'}
const asks=[[.3,70],[.31,80]]
for(const sec of [10,59.99,150,230])assert.equal(screening({...r,sec},asks),'clock')
for(const sec of [60,149.99])assert.equal(screening({...r,sec},asks),undefined)
for(const px of [.19,.4,.43])assert.equal(screening(r,[[px,50]]),'price')
assert.equal(screening(r,[[.2,49],[.21,100]]),'depth')
const late={...r,sec:205,leg:'small',order:{dollars:5,maxPrice:.32}}
assert.equal(screening(late,asks),'distance')
assert.equal(screening({...late,refGap:10.1,side:1},asks),'distance')
assert.equal(screening({...late,refGap:-10},asks),undefined)
assert.equal(screening({...late,refGap:10,side:1},asks),undefined)
const risk=new RiskWindow()
const gate=risk.assess(r,asks,[])
assert(!gate.reason)
const b={...r,entryRisk:gate}
assert(!protectedFill(b,[[.31,100]]).fill)
assert(!protectedFill(b,[[.30,49],[.31,250]]).fill)
const f=protectedFill(b,asks).fill
assert.equal(f.qty,50)
const run=computeBatch(scenarios,1)
for(const depth of [asks,[[.30,51]],[[.30,20],[.31,900]],[[.29,1000]],[[.31,60]]]){
 const intent={...b,leg:'early',order:{shares:50,maxPrice:.30}}
 for(const [k,{share,delay}] of Object.entries(scenarios)){
  const trade=cross(intent,k,depth,0,at+delay,run(intent,depth,delay)?.[k])
  assert(!trade.resting)
  assert.deepEqual(trade.fill,protectedFill(b,depth,share).fill)
 }
}
assert.equal(risk.assess(r,asks,[r,r,r]).reason,'budget')
assert(!risk.assess(r,asks,[{...r,model:'v3'},r,r]).reason)
const loss={...r,settledMs:at-200,control:{fill:f},payouts:[0,1e6]}
for(let n=0;n<5;n++)risk.note(loss)
risk.note({...loss,settledMs:at+10,payouts:[1e6,0]})
assert.equal(risk.assess(r,asks,[]).reason,'budget')
assert(!risk.assess({...r,at:at+20},asks,[]).reason)
assert.equal(risk.assess({...r,at:at+windowMs+11},asks,[]).net,0)
const db=new DatabaseSync(':memory:')
db.exec('CREATE TABLE samples(id TEXT PRIMARY KEY,data TEXT)')
const feed=makeReplay(db),near=new RiskWindow()
for(let n=1;n<7;n++){
 const q={...loss,trade:loss.control,solo:n>4,rev:n,commonId:'test'+n}
 db.prepare('INSERT INTO samples VALUES(?,?)').run(String(n),JSON.stringify(q))
 feed.note(q,String(n))
 assert.equal(belongs('late',q),!q.solo)
}
assert.equal(feed.page('replica',0,8).length,6)
assert.equal(feed.page('late',0,8).length,4)
archiveAccount().load(db,v=>near.note(v,'trade'))
assert.equal(near.assess(r,asks,[],'trade').reason,'budget')
db.close()
for(const id of ['vg','rg','tickFair']){
 assert.equal(distanceGate({id},m,0,.2,-25),undefined)
 assert.equal(distanceGate({id},m,1,.2,25.1),'distance')
 assert.equal(distanceGate({id},m,0,.199,1),'cheap')
 assert.equal(distanceGate({id},m,0,.4,undefined),'distance_missing')
}
for(const id of ['vgNear','minute','vg20'])assert.equal(distanceGate({id},m,0,.05,-35),undefined)
assert.equal(decision('fav',{exact:true},[],m,at,{}).hold,'second_half')
assert.equal(decision('adaptive',{exact:true},[],m,at+100000,{count:1}).hold,'cycle_limit')
const h={spent:0,orders:[],qty:[0,0],basis:[0,0]}
const buy=(side,px,qty=10)=>({side,px,qty,passive:true})
const pair=[buy(0,.45),buy(1,.54)]
const held={...h,spent:3,qty:[7,0],basis:[3,0]}
for(const id of ['grid','mo','egh','tms','bone','gridT','turn','rat']){
 assert.deepEqual(exposurePlan(id,m,h,[...pair,buy(0,.44)]),pair)
 assert.deepEqual(exposurePlan(id,m,h,[pair[0],buy(1,.55)]),[])
 assert.deepEqual(exposurePlan(id,m,held,pair),[buy(1,.54,7)])
 assert.deepEqual(exposurePlan(id,m,held,[buy(1,.59)]),[])
 assert.deepEqual(exposurePlan(id,m,held,[pair[0]]),[])
 assert.deepEqual(exposurePlan(id,m,{...h,spent:2},pair),[])
 const exit={...buy(0,.3,7),sell:true}
 assert.deepEqual(exposurePlan(id,m,held,[exit]),[exit])
 assert(reducing(id,held,buy(1,.55,7),.55*7))
 assert(!reducing(id,held,buy(1,.55,8),.55*8))
}
for(const id of ['wex','split','z46','zer','dust','purple']){
 assert.equal(exposurePlan(id,m,held,pair),pair)
 assert(!reducing(id,held,buy(1,.55,7),.55*7))
}
assert.equal(exposurePlan('grid',{...m,start:start-300},held,pair),pair)
console.log('Price, time, depth, risk, rolling settlement, replay, hedge, controls OK')
