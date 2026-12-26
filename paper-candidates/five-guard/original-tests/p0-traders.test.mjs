// P0: a submitted paper order has a reserve until a specific execution outcome is evidenced.
// Real Store/SQLite, Books, paired event sequencing, matching and risk. Only transport, gate polling and time are stubbed.
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync,mkdtempSync,rmSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {tmpdir} from 'node:os'
delete process.env.PULSE_RECORD_DIR
const root=resolve(process.env.PULSE_TEST_ROOT)
const load=file=>import(pathToFileURL(join(root,file+'.mjs')))
const {Store}=await load('pulse-traders/store')
const engine=await load('pulse-traders/engine')
const {tick,readBook,activate,printFill,cancel}=engine
const {Books,failure}=await load('pulse-traders/nex-book')
const {MarketGate}=await load('pulse-traders/market-gate')
const {watchOrders}=await load('pulse-traders/protection')
const {applyTick}=await load('zerbit-competition/tick-rules')
const {specs}=await load('pulse-traders/rules')
const {closingSide}=await load('pulse-traders/quality')
const src=readFileSync(join(root,'pulse-traders/live.mjs'),'utf8')
const ch=src.slice(src.indexOf('class Channel{')).match(/^[\s\S]*?^\}/m)[0]
const start=1798011900,condition='0x'+'b'.repeat(64),tokens=['123','456']
const cfg={paper:true,version:1,start,after:0,deposit:4114,delay:175}
const mirror=p=>Math.round((1-p)*1e6)/1e6
const row=(price,size)=>({price:String(price),size:String(size)})
function simulate(t,{period=300,id='shark',bid=.989,ask=.99,size=48,endIn=10000}={}){
 const dir=mkdtempSync(join(tmpdir(),'pulse-p0-'))
 const file=join(dir,'traders.sqlite')
 const m={start,end:start+period,condition,tokens,period,slug:'btc-fixture-'+period+'-'+start,rate:.05,tickSize:.001,min:5}
 const at=id==='shark'&&period===300?m.end*1000-endIn:(start+200)*1000
 let now=at,store=new Store(file,cfg,now)
 t.after(()=>{store.db.close();rmSync(dir,{recursive:true,force:true})})
 const gate=new MarketGate(()=>now,async()=>{throw Error('offline')})
 gate.open(m);gate.confirmed=true;gate.acceptedAt=at;gate.audit={at};gate.poll=async()=>{}
 const ctx={...engine,Books,failure,MarketGate,WebSocket:class{readyState=1;send(){}close(){}},url:'fixture',
  store,specs,entries:[id],Date:{now:()=>now},fault(){},applyTick,config:cfg,
  spot:{live:()=>true},riskSpot:{price:()=>45000},tape:{reports:new Map()},closingSide,
  frame:()=>({sec:now/1000-start,z:3,up:.99999,K:45000})}
 const c=new (Function(...Object.keys(ctx),'"use strict"; return '+ch)(...Object.values(ctx)))(m)
 c.meta=m;c.gate=gate;c.connect()
 const send=(v,offset)=>{now=at+offset;c.sock.onmessage({data:JSON.stringify(v)});store.flush()}
 send(tokens.map((asset_id,i)=>({event_type:'book',market:condition,asset_id,epoch:'E',seq:1,timestamp:String(at-10),
  bids:[i?row(mirror(ask),size):row(bid,5)],asks:[i?row(mirror(bid),5):row(ask,size)]})),-1)
 const delta=(seq,t,n=size,price=ask)=>({event_type:'price_change',market:condition,timestamp:String(at+t),
  price_changes:tokens.map((asset_id,i)=>({asset_id,side:i?'BUY':'SELL',epoch:'E',seq,...row(i?mirror(price):price,n)}))})
 const print=(ts,q=8,rx=ts+1)=>send({event_type:'last_trade_price',market:condition,asset_id:tokens[0],side:'SELL',
  size:String(q),price:String(bid),timestamp:at+ts},rx)
 const s=store,a=s.a[id],rec=s.rec(id)
 const pos=()=>a.markets[m.slug]
 const status=()=>store.status(id,now)
 const events=k=>store.db.prepare('select ms,data from events where kind=?').all(k).map(e=>({ms:e.ms,...JSON.parse(e.data)}))
 const restart=ms=>{store.flush();store.db.close();now+=ms;store=new Store(file,cfg,now)}
 const run=ms=>{now=at+ms;c.run(now);store.flush()}
 const decide=ms=>{now=at+ms;tick(a,id,m,{sec:now/1000-start,z:3,up:.99999,accepting:true,refSpot:45000,mom:1},c.book,now,rec);store.flush()}
 if(id==='shark')run(0)
 else decide(0)
 assert.ok(status().held>0,'precondition: submitted')
 const rest=()=>{send(delta(2,100),101);send(delta(3,190),191);assert.equal(pos().orders[0].live,at+175)}
 const keep=(base,checks=1)=>{
  for(let i=0;i<checks;i++){
   const snap=status()
   assert.equal(snap.unknown,1,'expected one indeterminate order')
   assert.equal(snap.miss,0)
   assert.equal(snap.held,base.held)
   assert.equal(snap.open,base.open)
   assert.equal(snap.available,base.available)
   assert.equal(snap.balance,base.balance)
   assert.equal(snap.points.length,0)
   assert.equal(events('unknown').length,1)
   assert.equal(events('cancel').length,0)
   if(i+1<checks)restart(i?86400000:2000)
  }
 }
 return {id,s,a,rec,m,c,at,pos,send,run,state:()=>JSON.parse(store.db.prepare('select state from accounts where id=?').get(id).state),now:ms=>{now=at+ms},delta,print,events,status,restart,rest,keep,decide}
}
for(const why of ['tick','rotation','end','shutdown','socket','market_reset','step','other_reason']){
 test('P0 Traders | before due, '+why+' cannot free a submitted taker even across restarts',t=>{
  const {s,c,now,status,keep}=simulate(t)
  const base=status()
  now(70)
  if(why==='rotation'||why==='shutdown')c.stop(why)
  else c.reset(why)
  s.flush()
  keep(base,3)
 })
}
test('P0 Traders | post-boundary update never releases or settles unconfirmed order',t=>{
 const {s,m,at,send,delta,status,keep}=simulate(t,{endIn:205})
 const base=status()
 send(delta(2,120),122);send(delta(3,201),206)
 s.finish(m,0,at+400)
 keep(base,2)
})
test('P0 Traders | restart with neither confirmation nor cancellation',t=>{
 const {restart,status,keep}=simulate(t)
 const base=status()
 restart(40)
 keep(base,3)
})
test('P0 Traders | actual tick change on the wire before the target',t=>{
 const {at,send,status,keep}=simulate(t)
 const base=status()
 send({event_type:'tick_size_change',market:condition,asset_id:tokens[0],new_tick_size:'.01',timestamp:at+65},70)
 keep(base,2)
})
for(const why of ['rotation','tick','end','socket','shutdown','step','off_tick','arbitrary']){
 test('P0 Traders | live partial maker keeps residual through '+why,t=>{
  const {c,s,now,status,keep,print,rest}=simulate(t,{period:86400})
  rest();print(215)
  const base=status()
  assert.equal(base.held,6.923);assert.equal(base.open,2.967)
  now(235);c.stop(why);s.flush()
  keep(base,2)
 })
}
for(const why of ['finish','release']){
 test('P0 Traders | Store.'+why+' cannot cancel a live maker on outcome or rotation',t=>{
  const {s,m,status,keep,print,rest}=simulate(t,{period:86400})
  rest();print(215)
  const base=status()
  if(why==='finish')s.finish(m,1,m.end*1000+5)
  else s.release(m.slug,'rotation',m.end*1000+5)
  keep(base,2)
 })
}
for(const why of ['off_tick','off_tick_book','thin','settled','post_cross','unfilled','expired','adverse','future_reason']){
 test('P0 Traders | a bare cancel '+why+' is not execution evidence',t=>{
  const {a,s,pos,status,at,rec,keep}=simulate(t)
  const base=status()
  cancel(a,pos(),why,at+250,rec);s.flush()
  keep(base,2)
 })
}
test('P0 Traders | step mismatch during activate before proof',t=>{
 const {a,s,c,m,pos,status,at,rec,keep}=simulate(t)
 const base=status()
 m.tickSize=.01
 activate(a,'shark',pos(),m,c.book,at+70,rec);s.flush()
 keep(base,2)
})
test('P0 Traders | malformed second price cannot be counted as a proven miss',t=>{
 const {s,c,at,delta,status,keep,decide}=simulate(t,{id:'gridT',bid:.48,ask:.49,size:8})
 const base=status()
 readBook(c.book,delta(2,120,50,.4905),at+125)
 readBook(c.book,delta(3,195),at+196)
 decide(210);s.flush()
 keep(base,2)
})
test('P0 Traders | valid half-book proving thin releases exactly once',t=>{
 const {send,delta,status,events,restart}=simulate(t)
 send(delta(2,110,1),119);send(delta(3,193),194)
 assert.equal(events('cancel')[0].why,'thin')
 assert.equal(status().unknown,0);assert.equal(status().miss,1)
 assert.equal(status().available,4114)
 restart(100)
 assert.equal(status().available,4114);assert.equal(events('cancel').length,1)
})
test('P0 Traders | confirmed partial taker keeps the paid amount and returns only remainder',t=>{
 const {send,delta,status,events}=simulate(t)
 send(delta(2,110,12),119);send(delta(3,193),194)
 assert.equal(events('cancel')[0].why,'unfilled')
 assert.equal(events('cancel')[0].left,4)
 assert.equal(status().unknown,0);assert.equal(status().miss,0)
 assert.equal(status().held,0);assert.equal(status().open,5.94297)
})
test('P0 Traders | confirmed post-only crossing releases',t=>{
 const {send,delta,status,events,at}=simulate(t,{period:86400})
 const x=delta(2,120)
 x.price_changes.forEach((v,i)=>Object.assign(v,{side:i?'SELL':'BUY'},row(i?.011:.989,0)))
 send(x,125)
 const y=delta(3,130)
 y.price_changes.forEach((v,i)=>Object.assign(v,{side:i?'SELL':'BUY'},row(i?.012:.988,20)))
 send(y,132)
 send(delta(4,140,48,.989),142)
 send(delta(5,190),192)
 assert.equal(events('cancel')[0]?.why,'post_cross')
 assert.equal(status().unknown,0);assert.equal(status().available,4114)
})
for(const [why,px] of [['adverse',44900],['spot_gap',null]]){
 test('P0 Traders | '+why+' request before due alone cannot free exposure',t=>{
  const {a,s,c,m,at,rec,pos,status}=simulate(t,{id:'grid',bid:.49,ask:.51})
  const base=status()
  watchOrders(a,pos(),px,at+30,rec)
  activate(a,'grid',pos(),m,c.book,at+85,rec)
  s.flush()
  assert.equal(status().held,base.held)
  assert.equal(status().miss,0)
  activate(a,'grid',pos(),m,c.book,at+360,rec);s.flush()
  assert.equal(status().held,base.held)
  assert.equal(status().unknown,base.orders)
 })
}
for(const [why,px] of [['adverse',44900],['spot_gap',null]]){
 test('P0 Traders | '+why+' effective before due with valid arrival proof',t=>{
  const {a,s,c,m,at,rec,pos,events,delta,status}=simulate(t,{id:'grid',bid:.49,ask:.51})
  watchOrders(a,pos(),px,at+30,rec)
  readBook(c.book,delta(2,110),at+111);readBook(c.book,delta(3,197),at+199)
  activate(a,'grid',pos(),m,c.book,at+205,rec)
  s.flush()
  assert.equal(events('cancel')[0]?.why,why)
  assert.equal(status().unknown,0)
 })
}
test('P0 Traders | timer alone cannot release stale queue at maker expiry',t=>{
 const {at,s,c,a,m,rec,pos,keep,rest,status}=simulate(t,{period:86400})
 rest()
 const base=status()
 activate(a,'shark',pos(),m,c.book,at+42000,rec)
 s.flush()
 keep(base,2)
})
for(const latePrint of [true,false]){
 test('P0 Traders | active maker past TTL, delayed potentially matching print = '+latePrint,t=>{
  const {at,c,print,run,rest,send,delta,status,events,a,s,pos,m,rec}=simulate(t,{period:86400})
  rest()
  for(let seq=4;seq<=23;seq++){
   send(delta(seq,2000*(seq-3)),2000*(seq-3)+1)
   if(seq===13)c.gate.checked=at+20001 // successful gate heartbeat, isolate the TTL path
  }
  run(40002)
  assert.equal(status().held,9.89)
  if(latePrint)print(39999,8,40123)
  send(delta(24,40400),40401)
  // Isolate expiry from a fresh strategy decision in the same event loop.
  activate(a,'shark',pos(),m,c.book,at+41500,rec);s.flush()
  assert.equal(status().open,0)
  if(latePrint){
   assert.equal(events('cancel').length,0)
   assert.equal(events('unknown').at(-1)?.why,'late_print')
   assert.equal(status().held,9.89)
   assert.equal(status().unknown,1)
  }else{
   assert.equal(events('cancel')[0]?.why,'expired')
   assert.equal(status().held,0)
   assert.equal(status().unknown,0)
  }
 })
}
test('P0 Traders | maker dust survives as unresolved risk without changing the order size threshold',t=>{
 const {status,print,rest,keep}=simulate(t,{period:86400})
 rest();print(215,14.995)
 assert.equal(status().open,9.885055)
 assert.equal(status().held,.004945)
 keep(status(),2)
})
test('P0 Traders | cancellation exactly on due is not a proven rejection',t=>{
 const {a,s,c,m,at,rec,pos,events,delta,status}=simulate(t,{id:'grid',bid:.49,ask:.51})
 const before=status().held
 readBook(c.book,delta(2,110),at+111)
 watchOrders(a,pos(),44900,at+125,rec)
 readBook(c.book,delta(3,197),at+199)
 activate(a,'grid',pos(),m,c.book,at+205,rec)
 s.flush()
 assert.equal(events('cancel').length,0)
 assert.equal(status().held,before)
 assert.equal(status().unknown,1)
})
test('P0 Traders | an unknown guard reason cannot release a proven passive order',t=>{
 const {a,s,c,m,at,rec,pos,events,delta,status}=simulate(t,{id:'grid',bid:.49,ask:.51})
 const before=status().held
 watchOrders(a,pos(),44900,at+30,rec)
 pos().orders[0].cancelReason='new_reason'
 readBook(c.book,delta(2,110),at+111);readBook(c.book,delta(3,197),at+199)
 activate(a,'grid',pos(),m,c.book,at+205,rec)
 s.flush()
 assert.equal(events('cancel').length,0)
 assert.equal(status().held,before)
 assert.equal(status().unknown,1)
})
test('P0 Traders | guard cannot release a live order without an update through the cancellation time',t=>{
 const {a,s,c,m,at,rec,pos,events,delta,status}=simulate(t,{id:'grid',bid:.49,ask:.51})
 const before=status().held
 readBook(c.book,delta(2,110),at+111);readBook(c.book,delta(3,197),at+199)
 activate(a,'grid',pos(),m,c.book,at+205,rec)
 watchOrders(a,pos(),44900,at+380,rec)
 activate(a,'grid',pos(),m,c.book,at+1931,rec)
 s.flush()
 assert.equal(events('cancel').length,0)
 assert.equal(status().held,before)
 assert.equal(status().unknown,1)
})
test('P0 Traders | reported reason and interruption time survive two restarts',t=>{
 const {c,at,now,restart,state}=simulate(t)
 now(90);c.stop('shutdown')
 for(const ms of [300,3000]){
  restart(ms)
  const o=Object.values(state().markets)[0].unknownOrders[0]
  assert.equal(o.unknownAt,at+90)
  assert.equal(o.unknownReason,'shutdown')
 }
})

test('P0 Traders | losing acceptance before arrival does not free a Sharky taker',t=>{
 const {c,run,status,keep}=simulate(t)
 const base=status()
 c.gate.acceptedAt=0
 run(70)
 keep(base,2)
})
const wex={period:900,id:'wex',bid:.49,ask:.51}
test('P0 Traders | WEX emergency stop does not release an unresolved partial maker',t=>{
 const {decide,print,rest,send,delta,status,keep}=simulate(t,wex)
 rest();print(215,11)
 const before=status()
 assert.equal(before.open,2.94)
 assert.equal(before.held,6.86)
 for(const [seq,px,qty] of [[4,.49,0],[5,.12,10]]){
  const event=delta(seq,seq+2000)
  event.price_changes.forEach((v,i)=>Object.assign(v,{side:i?'SELL':'BUY'},row(i?mirror(px):px,qty)))
  send(event,seq+2001)
 }
 decide(2010)
 keep(before,2)
})
for(const why of ['preproof','invalid','blocked']){
 test('P0 Traders | '+why+' maker print leaves a WEX queue unverified',t=>{
  const {c,print,rest,send,delta,status,keep}=simulate(t,wex)
  const base=status()
  if(why==='preproof'){
   send(delta(2,100),101)
   print(178,8,183)
   send(delta(3,190),191)
  }else{
   rest()
   if(why==='blocked')c.gate.reason='feed'
   print(215,why==='invalid'?0:8)
  }
  keep(base,2)
 })
}
