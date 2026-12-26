import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {matcher} from './ws-study.mjs'
import {Books} from './nex-book.mjs'
import {execute,prepare} from './single-release.mjs'
import {MarketGate} from './market-gate.mjs'
import {Reserves,project,signalId,variants,walletTrade} from './common.mjs'
import {Releases} from './release.mjs'
import {cross,scenarios} from './competition.mjs'
import {Settled,makeReplay} from './settled.mjs'
import {stats} from './paired-core.mjs'
const t=1797415010000
const order={shares:50,maxPrice:.46}
const row={at:t,rate:.05,min:5,side:0,order,reserve:24,accounts:['replica',...Object.keys(variants)],
 model:'replica',start:Math.floor(t/300000)*300,sec:110,condition:'m',leg:'big',initial:[[.43,80]]}
row.commonId=signalId(row)
const extra={...row,leg:'late',model:'extra',order:{dollars:5,maxPrice:.05}}
for(const k in scenarios){
  for(const price of [.008,.051])assert.equal(cross(extra,k,[[price,50000]],0,t+175).reason,'price')
  for(const price of [.01,.05])assert(cross(extra,k,[[price,50000]],0,t+175).fill)
  assert(!cross({...row,leg:'early'},k,[[.4,12]],0,t+175).fill)
  assert(cross({...row,leg:'early'},k,[[.4,500]],0,t+175).fill)
}
const res=new Reserves({cash:Object.fromEntries(row.accounts.map(n=>[n,4114]))},Object.keys(scenarios))
res.balance['replica/thin']=3
res.balance.late6=0
assert(res.canPlace(row))
res.authorize(row)
assert.deepEqual(row.cashSkips,['replica/thin','late6'])
for(const k in scenarios)row[k]=cross(row,k,[[.4,500]],0,t+175)
res.update(row)
assert.equal(res.balance.late6,0)
assert.equal(res.balance['replica/thin'],3)
assert.equal(res.balance.replica,4114-row.control.fill.cost)
assert.equal(res.balance['late6/control'],res.balance.replica)
assert(project('replica',row).trade.fill)
assert.equal(walletTrade(project('late',row),'late6',row.control).reason,'cash')
res.update(row)
assert(Math.abs(res.balance.replica-(4114-row.control.fill.cost))<1e-8)
const api=matcher(2)
api.seen(1,'a:1',t);api.seen(0,'a:1',t+5)
api.seen(0,'a:2',t+10);api.seen(1,'b:2',t+10)
assert.equal(api.summary().bMinusA.n,1);assert.equal(api.summary().bMinusA.p50,-5)
for(let i=3;i<6;i++)api.seen(1,'b:'+i,t)
assert.equal(api.summary().evicted[1],2)
const meta={tokens:['a','b'],condition:'m'}
function fresh(){
 const b=new Books(meta)
 for(const [i,asset_id] of meta.tokens.entries())b.read({market:'m',event_type:'book',asset_id,epoch:'e',seq:42,
 timestamp:t-50,bids:[{price:i?.57:.42,size:60}],asks:[{price:i?.58:.43,size:60}]},t-20)
 return b
}
const delta=(seq,time,size=60)=>({market:'m',event_type:'price_change',timestamp:time,
 price_changes:meta.tokens.map((asset_id,i)=>({seq,epoch:'e',price:i?.57:.43,asset_id,side:i?'BUY':'SELL',size}))})
const print={market:'m',event_type:'last_trade_price',timestamp:t+180}
const release=new Releases()
let b=fresh(),out
release.add(b,0,t,175,false,v=>out=v)
release.read(b,delta(43,t+70),t+90)
release.read(b,print,t+190)
assert(!out)
assert.throws(()=>release.read(b,delta(45,t+181),t+201),/nex_gap/)
release.cancel(t+202)
assert.equal(out.reason,'disconnect')
b=fresh()
const intent={...row}
prepare(intent,b,{lane:1},5)
execute(release,intent,b,v=>out=v)
release.read(b,delta(43,t+201),t+228)
assert.equal(out.reason,'pre_signal_book')
b=fresh()
prepare(intent,b,{lane:0},5)
execute(release,intent,b,v=>out=v)
release.read(b,delta(43,t+70),t+118)
release.read(b,print,t+205)
release.read(b,delta(44,t+208,1),t+305)
assert.equal(out.fill.qty,50)
assert.equal(out.at,t+175)
assert.equal(out.observedAt,t+305)
let clock=t,code=200,ok=true
const gate=new MarketGate(()=>clock,async()=>({ok:code===200,status:code,
 json:async()=>({active:true,closed:false,accepting_orders:ok,condition_id:'m'})}))
await gate.poll(meta,clock)
assert.equal(gate.blocked(clock),null)
ok=false;await gate.poll(meta,clock+=11000);assert.equal(gate.blocked(clock),'not_accepting')
ok=true;code=425;await gate.poll(meta,clock+=11000)
code=200;await gate.poll(meta,clock+=11000)
assert.equal(gate.blocked(clock),'restart_hold')
await gate.poll(meta,clock+=120001);assert(!gate.blocked(clock))
code=500;await gate.poll(meta,clock+=31000);assert.equal(gate.blocked(clock),'status_stale')
const db=new DatabaseSync(':memory:')
db.exec('CREATE TABLE samples (id TEXT PRIMARY KEY,data TEXT)')
const rows=[]
for(let i=0;i<320;i++){
 const r={...row,sec:i%2,start:row.start+300*(i>>1),rev:i+1,at:t+i}
 r.commonId=signalId(r)
 if(i<318){r.settledMs=t+10000+Math.floor(i/2);r.payouts=i%6<2?[1e6,0]:[0,1e6]}
 rows.push(r)
 db.prepare('INSERT INTO samples VALUES(?,?)').run(r.commonId,JSON.stringify(r))
}
const replay=makeReplay(db)
const arch=new Settled((r,add)=>add('combined',r,r.control))
const pending=arch.load(db,replay.note)
assert.equal(pending.length,2)
assert.equal(replay.page('replica',0,320).length,101)
assert.equal(replay.page('v3',0,320).length,0)
assert.equal(replay.page('late',319,320)[0].rev,320)
function check(){
 const baseline=stats(rows,'control'),current=arch.snapshot(pending)('combined')
 for(const k in baseline)assert(Math.abs(baseline[k]-current[k])<1e-7,k)
}
check()
for(const x of [...pending,...rows.slice(-2)]){x.payouts=[1e6,0];x.settledMs=t+60000}
arch.compact(pending);assert.equal(pending.length,0);check()
db.close()
console.log('NEX v2: price bands, order size, separate wallets, matched cursors, gate, book clock and SQLite replay OK')
