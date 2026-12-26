import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'

const root=resolve(process.env.PULSE_TEST_ROOT)
const load=path=>import(pathToFileURL(join(root,path+'.mjs')))
const {Ledger}=await load('pulse-ab/ledger')
const {profiles}=await load('pulse-ab/rules')
const {Releases}=await load('pulse-ab/base/release')
const {Books,failure}=await load('pulse-ab/base/nex-book')
const {mature,expire,risk,sellPrint,queueGap}=await load('pulse-ab/execution')
const {execute:executeDepth}=await load('zerbit-competition/depth')
const {applyTick}=await load('zerbit-competition/tick-rules')
const clock=await load('zerbit-competition/execution-clock')
const source=readFileSync(join(root,'pulse-ab/live.mjs'),'utf8')
const extract=what=>source.slice(source.indexOf(what)).match(/^[\s\S]*?^\}/m)[0]
const start=1797991200,edge=(start+300)*1000,base=edge-100000
const cfg={paper:true,version:1,start,after:0,deposit:4114,delay:175}
const tokens=['u','d'],condition='0x'+'b'.repeat(64)
const money=(a,b)=>assert.ok(Math.abs(a-b)<1e-7,a+' != '+b)
// Use the production Channel, handler and close function. Only I/O, process exit,
// timer and external feed dependencies are isolated. No mocked Ledger or release.
function fixture(t,{id='fav150',at=base,limit=.94,step=.01,legacy=false,post=false,partial=false}={}){
 const dir=mkdtempSync(join(tmpdir(),'pulse-ab-reserve-')),file=join(dir,'paper.sqlite')
 const l=new Ledger(file,cfg)
 const h={l,now:at,profile:profiles[id]}
 const channels=new Map(),ctx={Releases,Books,failure,ledger:l,mature,executeDepth,expire,sellPrint,queueGap,risk,applyTick,...clock,
  MarketGate:class{blocked(){return null}},WebSocket:class{close(){}},url:'offline',
  recordingEnabled:false,trace(){},inc(){},fault(){},hold(){},counts:{},lag:[],tape:{version:0},
  Date:{now:()=>h.now},channels,spot:{close(){}},timer:null,config:cfg,fast:null,closeRecorder:async()=>{},
  report(){},process:{exit(code){h.exit=code}}}
 const [Channel,close]=Function(...Object.keys(ctx),'"use strict";let stopped=false;return ['+extract('class Channel{')+','+extract('async function close(){')+']')(...Object.values(ctx))
 const c=h.c=new Channel(start);channels.set(start,c)
 c.m={start,end:start+300,condition,tokens:[...tokens],tickSize:step,min:5,rate:.05}
 c.frame=()=>({exact:true,p:.8})
 c.begin(at)
 h.reopen=()=>{
  if(h.l.db.isOpen)h.l.db.close()
  h.l=new Ledger(file,cfg)
 }
 t.after(()=>{
  for(const job of c.rel.pending)clearTimeout(job.timer)
  if(h.l.db.isOpen)h.l.db.close()
  rmSync(dir,{recursive:true,force:true})
 })
 h.send=(v,now)=>{h.now=now;c.sock.onmessage({data:JSON.stringify(v)})}
 h.send(tokens.map((asset_id,i)=>({event_type:'book',market:condition,asset_id,epoch:'E',seq:1,
  timestamp:at-10,bids:[{price:i?.5:.49,size:100}],asks:[{price:i?.51:.5,size:100}]})),at)
 const order=post||partial?{shares:50,maxPrice:limit}:{dollars:5,maxPrice:limit}
 const intent={side:0,leg:'test',order,post,partial,spot:100}
 if(legacy){
  const o=l.post(h.profile,c.m,at,at/1000-start,intent)
  c.rel.add(c.book,0,at,h.profile.delay,false,(v,done)=>{if(!done)mature(l,o,v,c.m,executeDepth)},undefined,o.id,limit)
 }else c.submit(h.profile,intent,at/1000-start,at)
 assert.equal(c.rel.pending.size,1)
 h.o=l.open[0];h.due=h.o.release
 h.delta=(seq,ts,now=ts)=>c.rel.read(c.book,{market:c.book.meta.condition,event_type:'price_change',timestamp:ts,
   price_changes:tokens.map((asset_id,i)=>({asset_id,epoch:'E',seq,price:.5,size:80,side:i?'BUY':'SELL'}))},now)
 h.prove=(lag=10)=>{
  h.delta(2,h.due-10)
  h.delta(3,h.due+1,h.due+lag)
  h.now=h.due+lag
 }
 h.close=close
 h.state=()=>h.l.state(h.profile,h.now)
 return h
}
function held(h,reserve=h.o.reserve,cost=0){
 const s=h.state()
 assert.equal(s.unknown,1,'unknown count')
 assert.equal(s.miss,0,'must not be a proven miss')
 money(s.held,reserve);money(s.open,cost);money(s.available,s.balance-cost-reserve)
 assert.ok(!h.l.post(h.profile,h.c.m,h.o.at,h.o.sec,{order:h.o.order,side:0}))
}
test('P0 AB | target inside window, sequenced proof after close',t=>{
 const h=fixture(t,{at:edge-200})
 h.prove(40)
 assert.equal(h.o.ended,'expired')
 held(h)
})
test('P0 AB | market identity changes before the confirming delta',t=>{
 const h=fixture(t)
 h.c.book.meta={...h.c.m,condition:'other-market'}
 h.prove()
 assert.equal(h.o.ended,'market_reset')
 held(h)
})
test('P0 AB | real SIGTERM close path, no proof, reopen SQLite twice',async t=>{
 const h=fixture(t)
 h.now=h.due+1
 await h.close()
 assert.equal(h.exit,0)
 h.reopen();held(h)
 assert.equal(h.l.open[0].ended,'shutdown')
 h.reopen();held(h)
})
test('P0 AB | restart replays durable expired proof after failed order update',t=>{
 const h=fixture(t,{at:edge-200})
 h.l.db.exec("CREATE TRIGGER reject_update BEFORE UPDATE ON orders BEGIN SELECT RAISE(FAIL,'blocked'); END")
 assert.throws(()=>h.prove(45),/blocked/)
 assert.equal(h.l.db.prepare('select count(*) n from release_inbox').get().n,1)
 h.l.db.exec('DROP TRIGGER reject_update')
 h.reopen();held(h)
 assert.equal(h.l.db.prepare('select count(*) n from release_inbox').get().n,0)
 h.reopen();held(h)
})
function resting(t,id='maker'){
 const h=fixture(t,{id,post:true,limit:.46})
 h.prove()
 assert.equal(h.o.live,true)
 return h
}
for(const cause of ['ws','epoch_reset','quarantine','off_tick','rotation']){
 test('P0 AB | partial maker then '+cause+' keeps remaining 47 through settlement and reboot',t=>{
  const h=resting(t)
  h.l.releaseBatch([{id:h.o.id,print:{epoch:'E',ms:h.due+15,n:3,mid:.495,ahead:0}}])
  h.now+=60
  if(cause==='ws')h.c.sock.onclose()
  else if(cause==='epoch_reset')h.l.releaseBatch([{id:h.o.id,print:{epoch:'E',reset:true,ms:h.now}}])
  else if(cause==='off_tick')h.send({event_type:'tick_size_change',market:condition,asset_id:'u',timestamp:h.now,new_tick_size:'.1'},h.now)
  else h.c.clear(cause,h.now)
  held(h,21.62,1.38)
  h.l.settle(h.c.m,1,edge+20,'fixture')
  for(let n=0;n<2;n++){
   held(h,21.62)
   money(h.state().balance,4112.62);assert.equal(h.state().filled,1)
   h.reopen()
  }
 })
}
for(const why of ['rotation','shutdown','step','tick','off_tick','feed','adverse','probability','post_only',
 'miss','taken','cap_or_depth','depth_consumed','not_accepting','resolved','novel_reason','disconnect','ws']){
 test('P0 AB | plain interruption is not evidence: '+why,t=>{
  const h=fixture(t)
  h.c.clear(why,h.due+5)
  held(h)
 })
}
test('P0 AB | true off-grid cap on a verified target grid rejects',t=>{
 const h=fixture(t,{limit:.945,step:.001})
 h.c.m.tickSize=.01;h.c.m.tickAt=h.due-40;h.c.m.gridRx=h.due-20
 h.prove()
 assert.equal(h.o.ended,'off_tick')
 assert.equal(h.state().miss,1);money(h.state().held,0)
})
test('P0 AB | unsupported step cannot prove rejection',t=>{
 const h=fixture(t)
 h.c.m.tickSize=.03;h.prove()
 held(h)
})
test('P0 AB | guard returning off_tick cannot certify invalid price',t=>{
 const h=fixture(t)
 h.c.gate.blocked=()=> 'off_tick'
 h.prove()
 held(h)
})
test('P0 AB | uninterrupted price-cap refusal has no residual risk',t=>{
 const h=fixture(t,{limit:.49});h.prove()
 assert.equal(h.state().miss,1);money(h.state().held,0)
})
test('P0 AB | post-only crosses a proven ask',t=>{
 const h=fixture(t,{id:'maker',post:true,limit:.5});h.prove()
 assert.equal(h.o.ended,'post_only')
 assert.equal(h.state().miss,1);money(h.state().held,0)
})
test('P0 AB | verified taker accounted once',t=>{
 const h=fixture(t);h.prove()
 const s=h.state()
 assert.equal(s.unknown,0);assert.equal(s.miss,0);money(s.open,5.125);money(s.held,0)
})
test('P0 AB | legacy expired proof keeps former behaviour',t=>{
 const h=fixture(t,{at:edge-200,legacy:true});h.prove(50)
 h.reopen()
 assert.equal(h.state().unknown,0);assert.equal(h.state().miss,1)
})
test('P0 AB | no proof persisted on crash, full risk survives startup',t=>{
 const h=fixture(t)
 h.reopen();held(h)
})
for(const [why,px,p] of [['feed',null,.51],['adverse',99,.51],['probability',100,.4]]){
 test('P0 AB | recorded '+why+' effective by target plus valid proof',t=>{
  const h=fixture(t,{id:'safe',limit:.46,post:true})
  risk(h.l,h.o,h.due-51,px,{exact:true,p})
  h.prove()
  assert.equal(h.o.ended,why);assert.equal(h.state().miss,1);money(h.state().held,0)
 })
 test('P0 AB | recorded '+why+' plus no proof on shutdown',t=>{
  const h=fixture(t,{id:'safe',limit:.46,post:true})
  risk(h.l,h.o,h.due-50,px,{exact:true,p})
  h.c.clear('shutdown',h.due+25);held(h)
 })
}
test('P0 AB | late live cancellation is not retroactive',t=>{
 const h=resting(t,'safe')
 risk(h.l,h.o,h.due+20,99,{exact:true,p:.51})
 expire(h.l,h.o,h.due+69);assert.ok(h.o.live)
 expire(h.l,h.o,h.due+70)
 assert.equal(h.state().miss,1);money(h.state().held,0)
})
test('P0 AB | invalid cancellation evidence',t=>{
 const h=fixture(t,{id:'safe',limit:.46,post:true})
 h.o.cancelAt=h.due;h.o.cancelReason='feed'
 h.prove()
 held(h)
})
test('P0 AB | ttl of confirmed maker',t=>{
 const h=resting(t)
 expire(h.l,h.o,h.o.until)
 assert.equal(h.state().miss,1);money(h.state().held,0)
})
test('P0 AB | lack of continuous observation beats timer expiry',t=>{
 const h=resting(t)
 h.c.gate.poll=()=>{}
 h.c.usable=()=>false
 h.now=h.o.until+510
 h.c.run(h.now)
 held(h,23)
})
test('P0 AB | maker cannot regain continuity on first fresh frame after long silence',t=>{
 const h=resting(t)
 h.now=h.due+2600
 h.send({market:condition,event_type:'price_change',timestamp:h.now,price_changes:tokens.map((asset_id,i)=>({
  asset_id,side:i?'BUY':'SELL',epoch:'E',seq:3,price:.5,size:100}))},h.now)
 held(h,23)
})
test('P0 AB | new match failure must not default to a known miss',t=>{
 const h=fixture(t)
 const v={at:h.due,observedAt:h.due+3,received:h.due,bookTime:h.due,step:.01,levels:[[.5,50]],
  pairTimes:[[h.due,h.due],[h.due,h.due]],epoch:'E',seq:1}
 mature(h.l,h.o,v,h.c.m,()=>({reason:'novel_match_error'}))
 held(h)
})
test('P0 AB | order with a partial fill but unknown queue holds only its unfilled exposure',t=>{
 const h=fixture(t,{id:'rep',partial:true,limit:.46})
 h.l.releaseBatch([{id:h.o.id,proof:{at:h.due,observedAt:h.due+5,received:h.due,bookTime:h.due,
  pairTimes:[[h.due,h.due],[h.due,h.due]],epoch:'E',seq:2,step:.01,levels:[[.45,6]],ahead:null}}])
 assert.equal(h.o.qty,3)
 held(h,21.62,h.o.cost)
})
test('P0 AB | reporting reasons survive outcome and another restart, no repeat debit',t=>{
 const h=resting(t)
 const when=h.now+=21
 h.c.clear('rotation',when)
 h.l.settle(h.c.m,1,edge+20,'fixture')
 h.now=edge+1000
 for(let j=0;j<2;j++){
  const s=h.state()
  assert.equal(s.unknown,1)
  assert.equal(s.unknownByReason?.rotation?.count,1)
  const row=s.unknownByReason.rotation
  assert.equal(row.oldestAgeMs,h.now-when)
  assert.equal(row.oldestOrderAgeMs,h.now-h.o.at)
  money(row.held,23)
  assert.equal(h.l.state(profiles.tick,h.now).unknown,0)
  h.reopen();h.now+=1000
 }
})
test('P0 AB | interrupted startup ages from detection without resetting on second restart',t=>{
 const h=fixture(t)
 t.mock.method(Date,'now',()=>h.due+2)
 h.reopen()
 const row=h.l.open[0]
 assert.ok(row.unknownAt>0)
 const now=row.unknownAt+17000
 h.reopen()
 const s=h.l.state(h.profile,now)
 assert.equal(s.unknownByReason.interrupted.oldestAgeMs,17000)
 money(s.unknownByReason.interrupted.held,5.2501)
})
for(const [kind,changes] of [
 ['missing second timestamp',{pairTimes:[[base,base]]}],
 ['missing sequence',{seq:null}],
 ['empty epoch',{epoch:''}],
 ['late receipt on opposite side',{pairTimes:[[base,base],[base,base+176]]}],
 ['observed beyond market',{observedAt:edge+1}],
 ['malformed depth',{levels:[[.5,0]]}],
 ['conflicting receipt',{received:base+1}]
]){
 test('P0 AB | cap rejection requires both sides and cursor: '+kind,t=>{
  const h=fixture(t,{limit:.49})
  h.l.releaseBatch([{id:h.o.id,proof:{at:h.due,observedAt:h.due+1,received:base,bookTime:base,step:.01,
   pairTimes:[[base,base],[base,base]],epoch:'E',seq:1,levels:[[.5,100]],...changes}}])
  held(h)
 })
}
test('P0 AB | risk cancellation at exactly the target is unresolved',t=>{
 const h=fixture(t,{id:'safe',limit:.46,post:true})
 risk(h.l,h.o,h.due-50,99,{exact:true,p:.51})
 h.prove()
 held(h)
})
test('P0 AB | sub-centishare remainder cannot be called a full fill',t=>{
 const h=resting(t)
 h.l.releaseBatch([{id:h.o.id,print:{epoch:'E',ms:h.due+15,n:49.995,mid:.495,ahead:0}}])
 held(h,.0023,22.9977)
 h.l.settle(h.c.m,1,edge+20,'fixture')
 h.reopen();held(h,.0023)
})
test('P0 AB | fully proven 50 shares do not hold a residual',t=>{
 const h=resting(t)
 h.l.releaseBatch([{id:h.o.id,print:{epoch:'E',ms:h.due+15,n:50,mid:.495,ahead:0}}])
 assert.equal(h.o.ended,'filled')
 assert.equal(h.state().unknown,0);money(h.state().held,0);money(h.state().open,23)
})
test('P0 AB | replay of an empty legacy queue proof is not reclassified',t=>{
 const h=fixture(t,{legacy:true,post:true,limit:.46,id:'maker'})
 h.l.releaseBatch([{id:h.o.id,proof:{at:h.due,observedAt:h.due+1,levels:[[.5,100]],ahead:null}}])
 h.reopen()
 assert.equal(h.state().unknown,0);assert.equal(h.state().miss,1)
})
test('P0 AB | possible maker print arrived before the target queue was proved',t=>{
 const h=fixture(t,{id:'maker',post:true,limit:.46})
 h.c.usable=()=>true
 h.send({market:condition,event_type:'last_trade_price',asset_id:'u',price:.46,size:8,side:'SELL',timestamp:h.due+1},h.due+2)
 h.prove()
 held(h)
})
test('P0 AB | confirmed maker cannot release after an unusable matching print',t=>{
 const h=resting(t)
 h.c.usable=()=>false
 h.send({market:condition,event_type:'last_trade_price',asset_id:'u',price:.46,size:8,side:'SELL',timestamp:h.due+12},h.due+21)
 held(h,23)
})
test('P0 AB | an API flag cannot release an unrecognised reason',t=>{
 const h=fixture(t)
 h.l.end(h.o,'unexpected_remote_reason',{confirmed:true,at:h.due+2})
 held(h)
})
test('P0 AB | one proven debit on the same cursor blocks a second taker, never a free maker remainder',t=>{
 const h=fixture(t,{id:'rep',partial:true,limit:.46})
 h.c.submit(h.profile,{side:0,leg:'test',order:h.o.order,partial:true,spot:100},h.o.sec,h.o.at)
 const proof={at:h.due,observedAt:h.due+5,received:h.due,bookTime:h.due,
  pairTimes:[[h.due,h.due],[h.due,h.due]],epoch:'E',seq:2,step:.01,levels:[[.45,100]],ahead:0}
 h.l.releaseBatch(h.l.open.map(o=>({id:o.id,proof})))
 assert.equal(h.l.open[0].qty,50)
 assert.equal(h.l.open[1].qty,0)
 held(h,h.l.open[1].reserve,h.l.open[0].cost)
})
test('P0 AB | proven duplicate taker depth is a refusal with one actual debit',t=>{
 const h=fixture(t)
 h.c.submit(h.profile,{side:0,leg:'test',order:h.o.order},h.o.sec,h.o.at)
 h.prove()
 assert.equal(h.l.open[1].ended,'depth_consumed')
 assert.equal(h.state().miss,1)
 assert.equal(h.state().unknown,0)
 money(h.state().open,5.125);money(h.state().held,0)
})
