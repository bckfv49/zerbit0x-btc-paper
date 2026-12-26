import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {resolve,join} from 'node:path'
import {pathToFileURL} from 'node:url'
const root=resolve(process.env.PULSE_TEST_ROOT)
const load=path=>import(pathToFileURL(join(root,path+'.mjs')))
const {existsSync}=await import('node:fs')
const clock=existsSync(join(root,'zerbit-competition/execution-clock.mjs'))?await load('zerbit-competition/execution-clock'):{}
const {Ledger:AB}=await load('pulse-ab/ledger')
const {Ledger:Five}=await load('pulse-five/ledger')
const {Store}=await load('pulse-traders/store')
const {tick,printFill,readBook:observeBook}=await load('pulse-traders/engine')
const readBook=observeBook??((b,x,rx)=>b.read(x,rx))
const {Books:TraderBooks}=await load('pulse-traders/nex-book')
const {result,payouts}=await load('pulse-five/inputs')
const {resolved}=await load('pulse-traders/markets')
const {Quality,clobWinner,wsWinner}=await load('pulse-traders/quality')
const {MarketGate}=await load('pulse-traders/market-gate')
const {Releases}=await load('zerbit-competition/release')
const {mature}=await load('pulse-ab/execution')
const {execute:executeDepth}=await load('zerbit-competition/depth')
const {profiles}=await load('pulse-ab/rules')
const {settleDue}=await load('pulse-ab/settlement')
const {setImmediate:next}=await import('node:timers/promises')
const start=1798011900,end=start+300,at=(start+200)*1000,edge=end*1000
const condition='0x'+'b'.repeat(64), tokens=['123','456']
const m={start,end,condition,tokens,period:300,slug:'btc-updown-5m-'+start,rate:.05,tickSize:.001,min:5}
const cfg={paper:true,version:1,start,after:0,deposit:4114,delay:175}
const intent={side:0,order:{maxPrice:.5,dollars:5},ask:.5,leg:'moment'}
function file(t){
 const dir=mkdtempSync(join(tmpdir(),'pulse-a-fixture-'))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 return join(dir,'fixture.sqlite')
}
const channel=(name,ctx)=>{
 // Execute the unmodified class in isolation, without the live entry point.
 const src=readFileSync(join(root,name,'live.mjs'),'utf8')
 const block=src.slice(src.indexOf('class Channel{')).match(/^[\s\S]*?^\}/m)[0]
 assert.ok(block.endsWith('\n}'))
 return Function(...Object.keys(ctx),'"use strict"; return '+block)(...Object.values(ctx))
}
const money=(a,b)=>assert.ok(Math.abs(a-b)<1e-7,a+' != '+b)
function orders(db){return db.prepare('select body from orders order by id').all().map(r=>JSON.parse(r.body))}
function abPair(l){
 const C=channel('pulse-ab',{tape:{version:0},trace(){},recordingEnabled:false,...clock,ledger:l,Releases,MarketGate:class{blocked(){return null}},executeDepth,mature,hold(){},lag:[]})
 const c=new C(start)
 const cursor=()=>({seq:41,epoch:'E'})
 const b={meta:m,books:[0,1].map(()=>({rx:at,t:at,BUY:new Map(),SELL:new Map()})),
  cursors:[cursor(),cursor()],limit:500,broken:0,duplicates:0,sequenced:1,
  synced:()=>true,age:()=>120,levels:()=>[[.50,100]],read(){this.sequenced++;this.cursors.forEach(z=>z.seq++)}}
 c.m=m;c.book=b;c.frame=()=>({exact:true,p:.9})
 for(const name of ['moment','tick'])c.submit(profiles[name],structuredClone(intent),200,at)
 assert.equal(c.rel.pending.size,2)
 const evt={event_type:'price_change',market:condition,timestamp:at+751,price_changes:[]}
 return {apply:()=>c.rel.read(b,evt,at+775),tidy:()=>{for(const r of c.rel.pending)clearTimeout(r.timer)}}
}
const signature=l=>orders(l.db).map(o=>[o.model,o.qty,o.cost,o.fees,o.seq,o.ended,o.observed,o.ownDepth])
test('A1 control | one proof fills both independent accounts',t=>{
 const l=new AB(file(t),cfg)
 try{
  const c=abPair(l);c.apply();c.apply()
  for(const z of orders(l.db)){assert.equal(z.qty,10);money(z.cost,5.125)}
  assert.equal(orders(l.db).length,2)
 }finally{l.db.close()}
})
for(const id of [1,2])test('A1 | rollback on order '+id+' and replay exactly once after two restarts',t=>{
 const path=file(t)
 let l=new AB(path,cfg)
 const baseline=new AB(':memory:',cfg)
 abPair(baseline).apply()
 const expected=signature(baseline);baseline.db.close()
 const c=abPair(l)
 try{
  l.db.exec("CREATE TEMP TRIGGER fail BEFORE UPDATE ON orders WHEN NEW.id="+id+" BEGIN SELECT RAISE(ABORT,'fixture_failure'); END")
  assert.throws(c.apply,/fixture_failure/)
  const durable=orders(l.db).map(o=>o.qty),inMemory=l.open.map(o=>o.qty)
  c.tidy();l.db.close();l=new AB(path,cfg)
  assert.deepEqual(durable,[0,0],'part of the batch became visible')
  assert.deepEqual(inMemory,[0,0],'in-memory quantity not rolled back')
  assert.deepEqual(signature(l),expected,'missing after replay')
  l.db.close();l=new AB(path,cfg)
  assert.deepEqual(signature(l),expected)
  l.settle(m,1,edge+10,'fixture')
  for(const name of ['tick','moment'])money(l.state(profiles[name]).balance,4108.875)
  l.db.close();l=new AB(path,cfg)
  assert.equal(l.open.length,0)
  for(const name of ['tick','moment'])money(l.state(profiles[name]).balance,4108.875)
 }finally{c.tidy();l.db.close()}
})
test('A1 | no durable proof keeps the full risk unresolved',t=>{
 const p=file(t);let l=new AB(p,cfg)
 const c=abPair(l);c.tidy()
 const held=l.state(profiles.tick).held
 l.db.close();l=new AB(p,cfg)
 try{
  assert.equal(l.state(profiles.tick).unknown,1)
  money(l.state(profiles.tick).held,held)
  assert.equal(l.state(profiles.tick).miss,0)
  assert.ok(!l.post(profiles.tick,m,at+3000,203,intent))
 }finally{l.db.close()}
})
for(const offset of [-3000,-1000,1000])test('A3 | recover from orders with missing channel metadata, restart offset '+offset,async t=>{
 const p=file(t);let l=new AB(p,cfg)
 const c=abPair(l);c.apply()
 l.db.close();l=new AB(p,cfg)
 const channels=new Map(),reports=new Map()
 if(offset<0)channels.set(start,{end:edge,clear(){},disconnect(){}})
 let calls=0
 const clock=()=>edge+200000
 const run=ts=>settleDue(ts,{channels,ledger:l,tape:{reports},fault(){},count(){},clock,
  lookup:async q=>{assert.equal(q.condition,condition);assert.deepEqual(q.tokens,tokens);calls++;return {side:1,source:'clob'}}})
 try{
  run(edge+offset);assert.equal(calls,0)
  run(clock());await next();run(clock()+1);run(clock()+2)
  assert.equal(calls,1,'no REST recovery from the order')
  assert.equal(l.open.length,0)
  l.db.close();l=new AB(p,cfg)
  assert.equal(l.db.prepare('select count(*) n from outcomes').get().n,1)
  money(l.state(profiles.moment).balance,4108.875)
 }finally{l.db.close()}
})
function fiveOrder(l){
 const r={...intent,start,at,rate:m.rate,condition,tokens,ask:.9,order:{dollars:20,maxPrice:.91}}
 assert.ok(l.submit('late',r))
}
test('A2 Five | restart does not free or duplicate an outstanding reservation',t=>{
 const p=file(t);let l=new Five(p,cfg)
 fiveOrder(l)
 const free=l.state('late').available
 for(let n=0;n<2;n++){
  l.close();l=new Five(p,cfg)
  try{
   assert.equal(l.row.get('late',String(at)).state,'unknown')
   const s=l.state('late')
   assert.equal(s.unknown,1);money(s.available,free);money(s.balance,4114)
   assert.equal(l.use('late',start).waiting,1)
   l.settle(condition,[1000000,0],edge+1)
   assert.equal(l.state('late').available,free)
   assert.equal(l.state('late').points.length,0)
  }catch(e){l.close();throw e}
 }
 l.close()
})
function quote(now){
 return {books:[{bid:.989,ask:.990,BUY:new Map(),SELL:new Map([[.99,48]]),t:now,rx:now},
                {bid:.010,ask:.011,BUY:new Map(),SELL:new Map([[.011,48]]),t:now,rx:now}],
         cursors:[{seq:5},{seq:5}],synced:()=>true,ready:()=>true}
}
// Preserve the original prices, sizes, latency and assertions. Feed a
// sequenced pair before the deadline and use a later delta only as proof.
const traderFeeds=new WeakMap()
function shark(s,now,meta=m,extra={}){
 let b=traderFeeds.get(s)
 if(!b){
  b=new TraderBooks(meta,meta.period>900?2200:500)
  traderFeeds.set(s,b)
  for(const [i,asset_id] of meta.tokens.entries())readBook(b,{
   event_type:'book',market:meta.condition,asset_id,epoch:'traders',seq:1,timestamp:now,
   bids:[{price:i?.010:.989,size:48}],asks:[{price:i?.011:.990,size:48}]
  },now)
 }
 const pending=s.a.shark.markets[meta.slug]?.orders.find(o=>!o.live)
 if(pending&&now>=pending.placed+190){
  function change(offset,bid,ask,size){
   const t=pending.placed+offset,seq=b.cursors[0].seq+1
   readBook(b,{event_type:'price_change',market:meta.condition,timestamp:t,
    price_changes:meta.tokens.map((asset_id,i)=>({asset_id,epoch:'traders',seq,
     side:i?'SELL':'BUY',price:i?ask:bid,size}))},t)
  }
  // Day fixture starts with zero shares ahead at the submitted price.
  // Show the lower bid and withdraw the old one before placement matures.
  if(meta.period===86400){change(85,.988,.012,48);change(100,.989,.011,0)}
  else change(100,.989,.011,48)
  if(meta.period===86400)change(190,.988,.012,48)
  else change(190,.989,.011,48)
 }
 return tick(s.a.shark,'shark',meta,{sec:now/1000-meta.start,up:.99999,accepting:true,final:0,...extra},b,now,s.rec('shark'))
}
test('A2 Traders | failed write on fill, short and long restart, no automatic cancel',t=>{
 const p=file(t),ts=edge-10000
 let s=new Store(p,cfg,ts-500)
 try{
  shark(s,ts);s.flush(ts)
  const before=s.status('shark',ts)
  assert.ok(before.held>9)
  s.db.exec("CREATE TEMP TRIGGER fail BEFORE INSERT ON events WHEN NEW.kind='fill' BEGIN SELECT RAISE(ABORT,'fixture_failure'); END")
  shark(s,ts+210)
  assert.throws(()=>s.flush(),/fixture_failure/)
  for(const ms of [ts+6175,ts+20000]){
   s.db.close();s=new Store(p,cfg,ms)
   s.release(m.slug,'rotation',ms)
   const z=s.status('shark',ms)
   assert.equal(z.unknown,1)
   assert.equal(z.miss,0)
   money(z.available,before.available);money(z.held,before.held)
   assert.equal(s.db.prepare("select count(*) n from events where kind='unknown'").get().n,1)
   assert.equal(s.db.prepare("select count(*) n from events where kind in ('cancel','fill')").get().n,0)
   if(ms<edge){shark(s,ms);assert.equal(s.status('shark',ms).attempts,1)}
  }
 }finally{s.db.close()}
})
test('A2 Traders | partial daily fill keeps debit and reserve on unfilled remainder',t=>{
 const p=file(t),ts=at
 let s=new Store(p,cfg,ts)
 const d={...m,period:86400,end:start+86400,slug:'btc-updown-1d-'+start}
 try{
  shark(s,ts,d,{z:3});shark(s,ts+210,d,{z:3})
  const a=s.a.shark,mp=a.markets[d.slug]
  const order=mp.orders[0];assert.ok(order.live)
  printFill(a,'shark',d,{i:0,ms:ts+230,price:order.px,q:3},ts+240,s.rec('shark'))
  s.flush(ts+240)
  const before=s.status('shark',ts+240)
  assert.equal(order.left,7);assert.ok(before.open>0&&before.held>0)
  s.db.close();s=new Store(p,cfg,ts+3000)
  s.finish(d,1,d.end*1000+100)
  const z=s.status('shark',ts+3000)
  assert.equal(z.unknown,1)
  money(z.open,before.open);money(z.held,before.held);money(z.available,before.available)
  assert.equal(z.points.length,0);assert.equal(z.filled,1)
 }finally{s.db.close()}
})
const gamma={slug:m.slug,closed:true,acceptingOrders:false,conditionId:condition,endDate:new Date(edge).toISOString(),
 umaResolutionStatus:'resolved',clobTokenIds:JSON.stringify(tokens),outcomes:'["Up","Down"]',outcomePrices:'["1","0"]'}
const clob={market_slug:m.slug,condition_id:condition,closed:true,accepting_orders:false,
 tokens:tokens.map((id,i)=>({outcome:i?'Down':'Up',winner:!i,token_id:id,price:i?'0':'1'}))}
test('A4 controls | full binary responses work in both directions',()=>{
 for(const i of [0,1]){
  const prices=i?[0,1]:[1,0]
  const g={...gamma,outcomePrices:JSON.stringify(prices)}
  assert.deepEqual(result(g,start,condition,tokens),prices.map(x=>1e6*x))
  assert.equal(resolved(m,g),i)
  const z={...clob,tokens:clob.tokens.map((x,j)=>({...x,winner:j===i,price:prices[j]})).reverse()}
  assert.equal(clobWinner(m,z,edge+1),i)
 }
})
for(const [tag,bad] of [['null',[1,null]],['blank',['','1']],['booleans',[true,false]],['extra',[1,0,1]],['null list',null],['two winners',[1,1]],['incomplete',[1]]]){
 const g={...gamma,outcomePrices:JSON.stringify(bad)}
 test('A4 Five | '+tag,()=>assert.equal(result(g,start,condition,tokens),null))
 test('A4 Traders Gamma | '+tag,()=>assert.equal(resolved(m,g),null))
 if(bad?.length===2)test('A4 Traders CLOB | '+tag,()=>{
  const v=clob.tokens.map((x,j)=>({...x,price:bad[j],winner:bad[1]==1?j===1:j===0}))
  assert.equal(clobWinner(m,{...clob,tokens:v},edge+1),null)
 })
}
for(const [name,change]of Object.entries({swapped:{clobTokenIds:'["456","123"]'},roles:{outcomes:'["Down","Up"]'},open:{acceptingOrders:true},status:{resolutionStatus:'pending'},date:{endDate:new Date(edge+1000).toISOString()},identity:{positionIds:['0','1']},broken:{outcomePrices:'['}})){
 test('A4 Five identity | '+name,()=>assert.equal(result({...gamma,...change},start,condition,tokens),null))
 test('A4 Traders identity | '+name,()=>assert.equal(resolved(m,{...gamma,...change}),null))
}
test('A4 Traders CLOB | a token from a different condition, missing ID, or duplicate',()=>{
 for(const v of ['999',undefined,'456']){
  const z=structuredClone(clob);z.tokens[0].token_id=v
  assert.equal(clobWinner(m,z,edge+1),null)
 }
})
test('A4 Five | bad payload leaves position open, valid retry pays only once',async t=>{
 const l=new Five(file(t),cfg);fiveOrder(l)
 l.complete('late',at,{at:at+175,observedAt:at+200,fill:{qty:20/.9,gross:20,fee:.1,cost:20.1}})
 const save=globalThis.fetch, savedNow=Date.now
 let packet={...gamma,outcomePrices:'[1,null]'}
 globalThis.fetch=async()=>({ok:true,json:async()=>[packet]});Date.now=()=>edge+1000
 try{
  await payouts(l,()=>{});assert.equal(l.state('late').pending,1)
  packet={...gamma,clobTokenIds:'["123","999"]'};await payouts(l,()=>{});assert.equal(l.state('late').pending,1)
  packet=gamma;await payouts(l,()=>{});await payouts(l,()=>{})
  assert.equal(l.state('late').pending,0);assert.equal(l.state('late').points.length,1)
  money(l.state('late').balance,4114+20/.9-20.1)
 } finally{globalThis.fetch=save;Date.now=savedNow;l.close()}
})
async function acceptance(started,age,finished=edge+210){
 let ts=started
 const gate=new MarketGate(()=>ts,async()=>{
  ts=finished
  return {ok:true,status:200,headers:{get:()=>age},json:async()=>({condition_id:condition,market_slug:m.slug,closed:false,active:true,accepting_orders:true})}
 })
 gate.open(m);gate.nextAudit=Infinity
 await gate.poll(m,started)
 return gate
}
for(const diff of [-120,0])test('A6 | request started at '+diff+' ms cannot authorize post-close',async()=>{
 const gate=await acceptance(edge+diff,'0')
 assert.ok(!gate.acceptedAt)
})
for(const age of [null,'','2','-1','broken'])test('A6 | post-close cache Age '+JSON.stringify(age)+' is not proof',async()=>{
 const gate=await acceptance(edge+1,age)
 assert.ok(!gate.acceptedAt)
})
test('A6 control | freshly confirmed post-close status tracked and cleared on rollover',async()=>{
 const gate=await acceptance(edge+1,'0')
 assert.equal(gate.acceptedAt,edge+210)
 assert.equal(gate.acceptedStarted,edge+1)
 gate.open({...m,start:end})
 assert.ok(!gate.acceptedAt&&!gate.confirmed)
})
test('A6 | post-close signal separate from account, without changing pre-close strategy',t=>{
 const s=new Store(file(t),cfg,edge-2000)
 try{
  shark(s,edge+400,m,{proof:{started:edge+1,received:edge+210}})
  shark(s,edge+650,m,{proof:{started:edge+1,received:edge+210}})
  s.flush()
  const z=s.status('shark',edge+700)
  assert.equal(z.attempts,0);assert.equal(z.filled,0);assert.equal(z.held,0)
  assert.equal(z.points.length,0);assert.equal(z.balance,4114)
  assert.equal(s.db.prepare("select count(*) n from events where kind='shadow_signal'").get().n,1)
  assert.equal(s.db.prepare("select count(*) n from events where kind='place'").get().n,0)
 }finally{s.db.close()}
})
test('A6 control | regular Sharky purchase remains the same',t=>{
 const s=new Store(file(t),cfg,edge-12000)
 try{
  shark(s,edge-10000);shark(s,edge-9790)
  s.flush()
  const z=s.status('shark',edge-9780)
  assert.equal(z.attempts,1);assert.equal(z.filled,1);money(z.open,9.90495)
  s.finish(m,0,edge+500)
  money(s.status('shark',edge+600).balance,4114.09505)
 }finally{s.db.close()}
})
test('A4 Traders WS | contradictory token lists and duplicate identities are not payouts',()=>{
 const v={market:condition,event_type:'market_resolved',assets_ids:tokens,timestamp:String(edge+5),winning_asset_id:tokens[0],winning_outcome:'Up'}
 assert.equal(wsWinner(m,v,edge+10),0)
 assert.equal(wsWinner(m,{...v,asset_ids:['456','999']},edge+10),null)
 assert.equal(wsWinner(m,{...v,accepting_orders:true},edge+10),null)
 assert.equal(wsWinner({...m,tokens:null},v,edge+10),null)
 assert.equal(wsWinner(m,{...v,winning_outcome:'Down'},edge+10),null)
})
test('A4 Five | direct ledger cannot pay fractional non-binary payouts',t=>{
 const l=new Five(file(t),cfg);fiveOrder(l)
 try{
  l.complete('late',at,{at:at+175,observedAt:at+200,fill:{qty:20/.9,gross:20,fee:.1,cost:20.1}})
  for(const z of [[1e6,null],[500000,500000],[1e6,0,0]])assert.throws(()=>l.settle(condition,z,edge+20,tokens))
  assert.equal(l.state('late').pending,1)
  assert.equal(l.state('late').points.length,0)
 }finally{l.close()}
})
test('A4 Five | duplicate or wrong-identity response cannot pay an open trade',async t=>{
 const l=new Five(file(t),cfg);fiveOrder(l)
 l.complete('late',at,{at:at+175,observedAt:at+200,fill:{qty:20/.9,gross:20,fee:.1,cost:20.1}})
 const save=globalThis.fetch, savedNow=Date.now
 globalThis.fetch=async()=>({ok:true,json:async()=>[gamma,{...gamma,outcomePrices:'[0,1]'}]});Date.now=()=>edge+1000
 try{
  await payouts(l,()=>{});assert.equal(l.state('late').pending,1)
 }finally{globalThis.fetch=save;Date.now=savedNow;l.close()}
})
test('A4 Traders | recorded tokens survive restart, wrong identity cannot credit',t=>{
 const path=file(t)
 let s=new Store(path,cfg,edge-12000)
 try{
  shark(s,edge-10000);shark(s,edge-9790);s.flush();s.db.close()
  s=new Store(path,cfg,edge+10)
  const q=new Quality(s,new Map(),edge+15)
  const [rec]=s.pending(edge+20)
  assert.deepEqual(rec.tokens,tokens)
  assert.equal(q.confirm({...rec,tokens:['123','999']},0,'clob',edge+20),false)
  assert.equal(q.confirm(rec,1,'clob',edge+25),true)
  q.release(edge+26);q.release(edge+27)
  assert.equal(s.status('shark',edge+30).points.length,1)
  money(s.status('shark',edge+30).balance,4114-9.90495)
 }finally{s.db.close()}
})
test('A6 | bypass gate with missing, future, stale or pre-close proof never yields a main or diagnostic purchase',t=>{
 const s=new Store(file(t),cfg,edge-2000)
 try{
  for(const proof of [null,{started:edge-1,received:edge+5},{started:edge+1,received:edge+6000},{started:edge+3,received:edge+2},{started:edge+10,received:edge+11}]){
   shark(s,edge+3000,m,{proof})
  }
  s.flush()
  assert.equal(s.status('shark',edge+3001).attempts,0)
  assert.equal(s.db.prepare("select count(*) n from events where kind='shadow_signal'").get().n,0)
 }finally{s.db.close()}
})
const {sellPrint}=await load('pulse-ab/execution')
function resting(l,model){
 const o=l.post(profiles[model],m,at,200,{post:true,side:0,order:{shares:50,maxPrice:.46}})
 mature(l,o,{at:at+750,levels:[[.48,100]],ahead:7,observedAt:at+790,epoch:'E'},m)
 assert.equal(o.live,true)
 return o
}
test('A1 | one public print, second maker write fails, retry is atomic and keeps partial risk',t=>{
 const p=file(t);let l=new AB(p,cfg)
 resting(l,'maker');resting(l,'safe')
 const C=channel('pulse-ab',{tape:{version:0},trace(){},recordingEnabled:false,...clock,ledger:l,Releases,MarketGate:class{},WebSocket:class{},url:'fixture',
  Books:class{cursors=[{epoch:'E'}];books=[{bid:.46,ask:.48}]},sellPrint,Date:{now:()=>at+910}})
 const c=new C(start)
 c.m=m;c.usable=()=>true;c.begin(at)
 const v={event_type:'last_trade_price',market:condition,side:'SELL',asset_id:tokens[0],size:'10',price:'.46',timestamp:at+900}
 try{
  l.db.exec("CREATE TEMP TRIGGER fail BEFORE UPDATE ON orders WHEN NEW.id=2 BEGIN SELECT RAISE(ABORT,'fixture_failure'); END")
  assert.throws(()=>c.sock.onmessage({data:JSON.stringify(v)}),/fixture_failure/)
  assert.deepEqual(orders(l.db).map(o=>o.qty),[0,0])
  assert.deepEqual(l.open.map(o=>[o.qty,o.ahead]),[[0,7],[0,7]])
  assert.equal(l.todo.length,0)
  l.db.close();l=new AB(p,cfg)
  assert.deepEqual(orders(l.db).map(o=>o.qty),[3,3])
  assert.equal(l.todo.length,6)
  assert.equal(l.state(profiles.maker).unknown,1)
  money(l.state(profiles.maker).held,47*.46)
  l.settle(m,1,edge+1,'clob')
  for(let n=0;n<2;n++){
   l.db.close();l=new AB(p,cfg)
   const z=l.state(profiles.maker)
   money(z.balance,4114-3*.46);money(z.held,47*.46)
   assert.equal(z.points.length,1);assert.equal(z.unknown,1)
   money(l.available('maker'),4114-50*.46)
  }
 }finally{l.db.close()}
})
test('A3 | unknown order on same market cannot conceal a confirmed loss',async t=>{
 const p=file(t);let l=new AB(p,cfg)
 abPair(l).apply()
 const pending=l.post(profiles.tickFair,m,at+5000,205,intent)
 const held=l.state(profiles.tickFair).held
 assert.ok(pending&&held>0)
 l.db.close();l=new AB(p,cfg)
 const channels=new Map()
 const run=()=>settleDue(edge+65000,{channels,ledger:l,tape:{reports:new Map()},fault(){},count(){},clock:()=>edge+64000,
  lookup:async()=>({side:1,source:'clob'})})
 try{
  run();await next();run()
  for(let n=0;n<2;n++){
   l.db.close();l=new AB(p,cfg)
   assert.equal(l.state(profiles.tickFair).unknown,1)
   money(l.state(profiles.tickFair).held,held)
   assert.equal(l.state(profiles.tickFair).miss,0)
   money(l.state(profiles.tick).balance,4108.875)
   assert.equal(l.state(profiles.moment).points.length,1)
  }
 }finally{l.db.close()}
})
test('A3 | mismatched identity must stop settlement even if a channel has a winner',t=>{
 const l=new AB(file(t),cfg)
 abPair(l).apply()
 const channels=new Map([[start,{m:{...m,tokens:['999','456']},winner:{side:0,ms:edge+5},end:edge,disconnect(){},clear(){}}]])
 const faults=[]
 try{
  settleDue(edge+10,{channels,ledger:l,tape:{reports:new Map()},fault:k=>faults.push(k),count(){}})
  assert.equal(l.open.length,2)
  assert.ok(faults.includes('position_identity'))
 }finally{l.db.close()}
})
for(const reason of ['book_reconnect','shutdown','watermark_timeout','unverified_book','cap_or_depth','depth_consumed'])test('A2 Five | proof classification on '+reason,t=>{
 const p=file(t);let l=new Five(p,cfg)
 try{
  fiveOrder(l)
  const free=l.state('late').available
  l.complete('late',at,{at:at+175,observedAt:at+190,reason})
  l.close();l=new Five(p,cfg)
  // A reason string alone cannot prove the target depth.
  assert.equal(l.row.get('late',String(at)).state,'unknown')
  money(l.state('late').available,free)
  assert.equal(l.state('late').points.length,0)
 }finally{l.close()}
})
for(const why of ['socket','shutdown','blocked'])test('A2 Traders | '+why+' cannot free a submitted order',async t=>{
 const p=file(t),ts=edge-10000
 let s=new Store(p,cfg,ts-500)
 const {cancel}=await load('pulse-traders/engine')
 const {specs}=await load('pulse-traders/rules')
 const C=channel('pulse-traders',{store:s,MarketGate,entries:['shark'],specs,cancel,Date:{now:()=>ts+88},fault(){}})
 const c=new C(m)
 try{
  shark(s,ts);s.flush();const free=s.status('shark',ts).available
  if(why==='shutdown')c.stop('shutdown')
  else if(why==='socket')c.reset(why)
  else c.clear(why,ts+88)
  s.flush();s.db.close();s=new Store(p,cfg,ts+1000)
  const z=s.status('shark',ts+1001)
  assert.equal(z.unknown,1);money(z.available,free);assert.equal(z.miss,0)
 }finally{s.db.close()}
})
test('A4 Gamma | optional second status can be absent, one definitive status is mandatory',()=>{
 const g={...gamma,umaResolutionStatus:null,resolutionStatus:'resolved'}
 assert.deepEqual(result(g,start,condition,tokens),[1e6,0])
 assert.equal(resolved(m,g),0)
 for(const status of [null,'','proposed',false]){
  assert.equal(result({...g,resolutionStatus:status},start,condition,tokens),null)
  assert.equal(resolved(m,{...g,resolutionStatus:status}),null)
 }
})
test('A4 Gamma | no token evidence on a legacy position cannot be silently invented',()=>{
 assert.equal(result(gamma,start,condition),null)
 assert.equal(resolved({...m,tokens:null},gamma),null)
})
for(const when of [-120,1])test('A6 Traders Channel | end-to-end status request at '+when+' ms with two known TWAP values',async t=>{
 const s=new Store(file(t),cfg,edge-2000)
 const {cancel}=await load('pulse-traders/engine')
 const {specs}=await load('pulse-traders/rules')
 const {closingSide}=await load('pulse-traders/quality')
 const tape={reports:new Map([[start*1000,{at:start*1000+80,p:45000}],[edge,{at:edge+60,p:45012}]])}
 const C=channel('pulse-traders',{store:s,MarketGate,entries:['shark'],specs,cancel,tick,closingSide,tape,config:cfg,riskSpot:{price:()=>45010}})
 const c=new C(m)
 c.meta=m;c.sock={readyState:1};c.book=quote(edge+240)
 c.gate=await acceptance(edge+when,'0');c.gate.audit={at:edge+100};c.gate.poll=async()=>{}
 try{
  c.run(edge+240);c.run(edge+450);s.flush()
  const z=s.status('shark',edge+470)
  assert.equal(z.attempts,0);assert.equal(z.filled,0);assert.equal(z.windows,0)
  assert.equal(s.db.prepare("select count(*) n from events where kind='shadow_signal'").get().n,when<0?0:1)
 }finally{s.db.close()}
})
test('A1 | loss of inbox write never turns pending cash into confirmed misses',t=>{
 const path=file(t)
 let l=new AB(path,cfg)
 const c=abPair(l)
 try{
  const inbox=l.db.prepare("select count(*) n from sqlite_master where name='release_inbox'").get().n
  const table=inbox?'release_inbox':'orders',action=inbox?'INSERT':'UPDATE'
  l.db.exec("CREATE TEMP TRIGGER fail BEFORE "+action+" ON "+table+" BEGIN SELECT RAISE(ABORT,'fixture_failure'); END")
  assert.throws(c.apply,/fixture_failure/)
  c.tidy();l.db.close();l=new AB(path,cfg)
  for(const name of ['tick','moment']){
   const z=l.state(profiles[name])
   assert.equal(z.unknown,1);assert.equal(z.miss,0);assert.ok(z.held>=5)
  }
 }finally{c.tidy();l.db.close()}
})
test('A6 | conflicting frame seconds cannot route a close signal into the main book',t=>{
 const s=new Store(file(t),cfg,edge-2000)
 try{
  shark(s,edge-10,m,{sec:300.01,final:0})
  s.flush()
  assert.equal(s.status('shark',edge+10).attempts,0)
 }finally{s.db.close()}
})
test('A3 | same tokens for wrong delivery window do not justify a payout',t=>{
 const l=new AB(file(t),cfg)
 abPair(l).apply()
 const channels=new Map([[start,{m:{...m,end:end+300},winner:{side:0,ms:edge+5},end:edge,disconnect(){},clear(){}}]])
 const faults=[]
 try{
  settleDue(edge+10,{channels,ledger:l,tape:{reports:new Map()},fault:k=>faults.push(k),count(){}})
  assert.equal(l.open.length,2)
  assert.ok(faults.includes('position_identity'))
 }finally{l.db.close()}
})
