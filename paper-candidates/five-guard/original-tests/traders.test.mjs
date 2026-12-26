// Deterministic local public-feed fixtures. No network, ledger or model from a running service.
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync,mkdtempSync,rmSync,existsSync,writeFileSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {tmpdir} from 'node:os'
const root=resolve(process.env.PULSE_TEST_ROOT)
const load=path=>import(pathToFileURL(join(root,path+'.mjs')))
const dir=mkdtempSync(join(tmpdir(),'pulse-traders-fixture-'))
const saved=process.env.PULSE_RECORD_DIR
process.env.PULSE_RECORD_DIR=dir
test.after(async()=>{
 if(existsSync(join(root,'zerbit-competition/recorder.mjs')))await (await load('zerbit-competition/recorder')).closeRecorder()
 if(saved===undefined)delete process.env.PULSE_RECORD_DIR;else process.env.PULSE_RECORD_DIR=saved
 rmSync(dir,{recursive:true,force:true})
})
const {Store}=await load('pulse-traders/store')
const engine=await load('pulse-traders/engine')
const {tick,printFill,trade}=engine
const {Books,failure}=await load('pulse-traders/nex-book')
const {MarketGate}=await load('pulse-traders/market-gate')
const {TradeSpot,watchOrders}=await load('pulse-traders/protection')
const {applyTick}=await load('zerbit-competition/tick-rules')
const {specs}=await load('pulse-traders/rules')
const {closingSide}=await load('pulse-traders/quality')
const read=engine.readBook??((b,x,rx)=>b.read(x,rx))
const start=1798011900,condition='0x'+'b'.repeat(64),tokens=['123','456']
const cfg={paper:true,version:1,start,after:0,deposit:4114,delay:175}
const meta=period=>({start,end:start+period,condition,tokens,period,slug:'btc-updown-'+(period===300?'5m':'1d')+'-'+start,rate:.05,tickSize:.001,min:5})
const inv=p=>Math.round((1-p)*1e6)/1e6
const row=(price,size)=>({price:String(price),size:String(size)})
function snaps(seq,ts,{bid=.989,ask=.99,size=48,ahead=5,mirror=ahead,epoch='E'}={}){
 return tokens.map((asset_id,i)=>({event_type:'book',market:condition,asset_id,epoch,seq,timestamp:String(ts),
  bids:[i?row(inv(ask),size):row(bid,ahead)],asks:[i?row(inv(bid),mirror):row(ask,size)]}))
}
function delta(seq,ts,size=48,ask=.99,epoch='E'){
 return {event_type:'price_change',market:condition,timestamp:String(ts),price_changes:tokens.map((asset_id,i)=>({
  asset_id,side:i?'BUY':'SELL',epoch,seq,...row(i?inv(ask):ask,size)}))}
}
function fixture(t,{period=300,id='shark',...options}={}){
 const m=meta(period),at=(start+(period===300&&id==='shark'?290:200))*1000
 const s=new Store(':memory:',cfg,at-20),a=s.a[id],rec=s.rec(id)
 t.after(()=>s.db.close())
 const b=new Books(m,period===300?500:2200)
 for(const x of snaps(1,at-10,options))read(b,x,at-9)
 const run=(offset=0,extra={})=>{
  const now=at+offset
  const x={sec:now/1000-start,up:.99999,z:3,accepting:true,...extra}
  tick(a,id,m,x,b,now,rec)
  s.flush()
 }
 const send=(seq,ts,size,rx=ts+1,ask=options.ask??.99)=>read(b,delta(seq,at+ts,size,ask),at+rx)
 const events=k=>s.db.prepare('select ms,data from events where kind=?').all(k).map(e=>({ms:e.ms,...JSON.parse(e.data)}))
 const status=()=>s.status(id,at+420)
 return {s,a,m,at,b,run,send,events,status,rec,p:()=>a.markets[m.slug]}
}
test('C3 control | unchanged Sharky 10 shares, 175 ms, 5% rate, correct payout',t=>{
 const {s,m,at,run,send,status,events}=fixture(t)
 run()
 assert.equal(events('place')[0].due,at+175)
 send(2,120,48);send(3,190,48);run(210)
 assert.equal(status().filled,1)
 assert.equal(status().open,9.90495)
 s.finish(m,0,m.end*1000+15)
 assert.equal(status().balance,4114.09505)
})
test('C3 | exact target book, later deeper proof cannot change partial quantity or fee',t=>{
 const {run,send,events,at,status}=fixture(t)
 run();send(2,120,48);send(3,175,12,175);send(4,210,48,230);run(250)
 const [fill]=events('fill')
 assert.equal(fill?.q,6)
 assert.equal(fill.cost,.00297)
 assert.equal(fill.seq,3)
 assert.equal(fill.received,at+175)
 assert.equal(fill.bookTime,at+175)
 assert.equal(fill.target,at+175)
 assert.equal(fill.observed,at+230)
 assert.equal(fill.confirmationLag,55)
 assert.deepEqual(fill.pairTimes,[[at+175,at+175],[at+175,at+175]])
 assert.equal(fill.proofSeq,4)
 assert.equal(events('cancel')[0].left,4)
 assert.equal(status().open,5.94297)
})
test('C3 | better ask after target is only proof, first proof wins even if loop runs later',t=>{
 const {run,send,events,at}=fixture(t,{bid:.98})
 run();send(2,75,30);send(3,180,48,195,.985);send(4,250,48,256,.986);run(299)
 assert.equal(events('fill')[0]?.price,.99)
 assert.equal(events('fill')[0]?.observed,at+195)
})
test('C3 | no taker execution from the signal or from a print without a sequenced update',t=>{
 const {run,send,events}=fixture(t)
 run();send(2,195,40);run(240)
 assert.equal(events('fill').length,0)
})
for(const [why,sendEvents] of Object.entries({
 missing:send=>send(2,100,48),
 duplicate:send=>{send(2,100,48);send(2,195,48)},
 late_book:send=>{send(2,85,30);send(3,160,40,196);send(4,241,50)},
 watermark_late:send=>{send(2,100,48);send(3,355,48,356)}
}))test('C3 | lack of proof keeps the reservation, '+why,t=>{
 const {run,send,status,events}=fixture(t)
 run();const held=status().held
 sendEvents(send);run(260+(why==='watermark_late'?110:0));run(411)
 assert.equal(events('fill').length,0)
 assert.equal(status().unknown,1)
 assert.equal(status().miss,0)
 assert.equal(status().held,held)
 if(why==='late_book')assert.equal(events('unknown')[0].why,'late_book')
})
test('C3 | proof inside existing +180 ms limit remains timely despite next evaluation after limit',t=>{
 const {run,send,events}=fixture(t)
 run();send(2,100,48);send(3,341,48,355);run(391)
 assert.equal(events('fill')[0]?.q,10)
})
test('C4 | taker entry uses the already consumed half-book and preserves the raw feed',t=>{
 const {run,p,b,status,events}=fixture(t,{size:20})
 run(0,{up:.7});p().consumed={0:{'0.99':[20,10]}}
 run(2)
 assert.equal(status().attempts,0)
 assert.equal(events('place').length,0)
 assert.equal(b.books[0].SELL.get(.99),20)
 assert.equal(p().consumed[0]['0.99'][1],10)
})
test('C4 | buy below one dollar at signal cannot be made valid by a later deep book',t=>{
 const {run,send,status}=fixture(t,{size:2})
 run();send(2,100,48);send(3,200,48);run(220)
 assert.equal(status().attempts,0)
 assert.equal(status().filled,0)
})
test('C4 | shrinking a level does not restore spent depth on execution',t=>{
 const {run,send,p,events}=fixture(t,{size:36})
 run(0,{up:.7});p().consumed={0:{'0.99':[36,10]}}
 run(5);send(2,100,24);send(3,200,24);run(230)
 assert.equal(events('place').length,1)
 assert.equal(events('fill')[0]?.q,2)
})
test('C5 | off-grid quote cannot be rounded into a day maker order',t=>{
 const {run,status}=fixture(t,{period:86400,bid:.9894})
 run()
 assert.equal(status().attempts,0)
})
test('C5 | a future tick cannot authorize a quote or a later fill',t=>{
 const one=fixture(t),two=fixture(t)
 one.m.tickAt=one.at+10;one.run()
 assert.equal(one.status().attempts,0)
 two.run();two.send(2,110,25);two.m.gridRx=two.at+190;two.send(3,205,40);two.run(225)
 assert.equal(two.status().filled,0)
})
test('C5 | no part of a taker batch executes when the second price violates tick size',t=>{
 const {run,send,status,events}=fixture(t,{id:'gridT',bid:.48,ask:.49,size:8})
 run();send(2,120,50,125,.4905);send(3,195,8);run(210)
 assert.equal(events('place').length,1)
 assert.equal(status().filled,0)
 assert.equal(status().open,0)
})
test('C5 | raw BUY print cannot become valid by complementary rounding',()=>{
 const m=meta(86400),ts=(start+200)*1000
 assert.equal(trade(m,{market:condition,event_type:'last_trade_price',side:'BUY',asset_id:tokens[1],size:9,price:.01100002,timestamp:ts},ts),null)
})
test('C6 | daily queue uses mirrored depth at target and strictly later prints, preserving partial risk',t=>{
 const {a,m,run,send,p,rec,at,b,status,events,s}=fixture(t,{period:86400,ahead:7})
 run();send(2,110,48)
 const x=delta(3,at+198,48)
 x.price_changes.forEach((v,i)=>Object.assign(v,{side:i?'SELL':'BUY'},row(i?.011:.989,1)))
 read(b,x,at+201);run(226)
 const o=p().orders[0]
 assert.equal(o.live,at+175)
 assert.equal(o.ahead,7)
 for(const [ms,q] of [[175,70],[230,5],[240,5]])printFill(a,'shark',m,{i:0,price:o.px,q,ms:at+ms,uid:'tx'+ms},at+ms+60,rec,b)
 s.flush()
 assert.equal(events('fill').length,1)
 assert.equal(o.left,7)
 assert.equal(status().held,6.923)
 assert.equal(status().open,2.967)
})
test('C6 | no maker credit on disagreeing mirrored queue',t=>{
 const {run,send,status,events}=fixture(t,{period:86400,ahead:5,mirror:6})
 run();send(2,120,48);send(3,190,48);run(230)
 assert.equal(events('rest').length,0)
 assert.equal(status().unknown,1)
})
test('C3 | late confirmation cannot move a guard cancellation before the actual placement',t=>{
 const {a,m,run,send,p,rec,at,b,status,events,s}=fixture(t,{id:'grid',bid:.49,ask:.51})
 run(0,{refSpot:45000});send(2,120,48)
 watchOrders(a,p(),44900,at+130,rec)
 send(3,190,48);run(210,{refSpot:44900})
 const o=p().orders.find(v=>v.side===0)
 assert.equal(o?.cancelAt,at+180)
 assert.equal(o.live,at+175)
 for(const ms of [179,180])printFill(a,'grid',m,{i:0,price:o.px,q:8,ms:at+ms,uid:'guard'+ms},at+250,rec,b)
 s.flush()
 assert.equal(events('cancel_request').length,1)
 assert.equal(events('fill').length,1)
 assert.equal(events('fill')[0].q,3)
 assert.equal(status().open,1.47)
 run(1690,{refSpot:44900})
 assert.equal(events('cancel')[0].why,'adverse')
})
function channel(s,m,at){
 let now=at
 const src=readFileSync(join(root,'pulse-traders/live.mjs'),'utf8')
 const code=src.slice(src.indexOf('class Channel{')).match(/^[\s\S]*?^\}/m)[0]
 const gate=new MarketGate(()=>now,async()=>{throw Error('offline')})
 gate.open(m);gate.confirmed=true;gate.acceptedAt=at;gate.audit={at};gate.poll=async()=>{}
 const tape={reports:new Map()}
 const ctx={...engine,Books,failure,MarketGate,WebSocket:class{readyState=1;send(){}close(){}},url:'fixture',
  store:s,specs,entries:['shark'],Date:{now:()=>now},fault(){},applyTick,config:cfg,
  spot:{live:()=>true},riskSpot:{price:()=>45000},tape,closingSide,
  frame:()=>({sec:now/1000-start,z:3,up:.99999,K:45000})}
 const C=Function(...Object.keys(ctx),'"use strict"; return '+code)(...Object.values(ctx))
 const c=new C(m)
 c.meta=m;c.gate=gate;c.connect()
 const send=(v,ms)=>{now=at+ms;c.sock.onmessage({data:JSON.stringify(v)})}
 send(snaps(1,at-5),-1)
 return {c,tape,send,run:ms=>{now=at+ms;c.run(now);s.flush()}}
}
for(const mode of ['seq_jump','epoch','same_seq_conflict','delta_gap','time_regression','unsequenced','stale'])test('C6 | daily maker loses queue on '+mode+', no inferred fill and no released reserve',t=>{
 const {s,m,at,status}=fixture(t,{period:86400})
 const {c,send,run}=channel(s,m,at)
 run(0);send(delta(2,at+115),120);send(delta(3,at+183),191);run(210)
 assert.equal(status().orders,1)
 const held=status().held
 const packet=mode==='delta_gap'?delta(6,at+225):mode==='time_regression'?delta(4,at+100):mode==='stale'?null:
  snaps(mode==='seq_jump'?6:3,at+225,{epoch:mode==='epoch'?'F':'E',ahead:mode==='same_seq_conflict'?1:5})
 if(mode==='unsequenced')for(const v of packet){delete v.seq;delete v.epoch}
 if(packet)send(packet,239);else run(2500)
 if(c.sock&&mode!=='stale')send({event_type:'last_trade_price',market:condition,side:'SELL',asset_id:tokens[0],size:'50',price:'.989',timestamp:at+250},260)
 s.flush()
 assert.equal(status().unknown,1)
 assert.equal(status().filled,0)
 assert.equal(status().held,held)
})
test('C3 Channel | pre-close signal unconfirmed at the end cannot be rewritten as a miss',t=>{
 const {s,m,at,status}=fixture(t)
 const {send,run}=channel(s,m,m.end*1000-205)
 run(0)
 const held=status().held
 assert.ok(held>0)
 send(delta(2,m.end*1000-91),120);run(206)
 assert.equal(status().unknown,1)
 assert.equal(status().miss,0)
 assert.equal(status().held,held)
})
test('C3 Channel | proof releases before a later packet in the same WS frame',t=>{
 const {s,m,at,status,events}=fixture(t)
 const {send,run}=channel(s,m,at)
 run(0);send(delta(2,at+115,12),120);send([delta(3,at+195,48),delta(4,at+199,48,.992)],210)
 assert.equal(status().filled,1)
 assert.equal(events('fill')[0]?.q,6)
 assert.equal(events('fill')[0]?.price,.99)
})
test('C3 Channel | missed proof expires on time even while only one side is synced',t=>{
 const {s,m,at,status}=fixture(t)
 const {send,run}=channel(s,m,at)
 run(0)
 const d=delta(2,at+90)
 d.price_changes.pop()
 send(d,99);run(356)
 assert.equal(status().unknown,1)
 assert.equal(status().held,9.90505)
})
test('C6 Channel | a fresh delta after prolonged silence cannot restore a partial daily queue',t=>{
 const {s,m,at,status}=fixture(t,{period:86400})
 const {send,run}=channel(s,m,at)
 run(0);send(delta(2,at+115),120);send(delta(3,at+183),191);run(210)
 const print=ms=>({event_type:'last_trade_price',market:condition,side:'SELL',asset_id:tokens[0],size:'8',price:'.989',timestamp:at+ms})
 send(print(228),230)
 assert.equal(status().filled,1)
 assert.equal(status().held,6.923)
 send(delta(4,at+2500),2501)
 send(print(2510),2512)
 assert.equal(status().unknown,1)
 assert.equal(status().open,2.967)
 assert.equal(status().held,6.923)
})
test('B | paper-only entry point drains recorder, publishes final status, has no dependency on network',async t=>{
 const state=mkdtempSync(join(tmpdir(),'pulse-traders-offline-'))
 t.after(()=>rmSync(state,{recursive:true,force:true}))
 writeFileSync(join(state,'start.json'),JSON.stringify(cfg))
 writeFileSync(join(state,'twap60.jsonl'),'')
 const url=pathToFileURL(join(root,'pulse-traders/live.mjs')).href
 const script="globalThis.WebSocket=class{close(){}};globalThis.fetch=async()=>{throw Error('offline')};"+
  "await import("+JSON.stringify(url)+");process.emit('SIGTERM')"
 const proc=spawnSync(process.execPath,['--input-type=module','-e',script],{
  cwd:state,encoding:'utf8',timeout:15000,windowsHide:true,
  env:{...process.env,PAPER_ONLY:'1',STATE_DIRECTORY:state,PULSE_KEEP_FIVE:'1',PULSE_RECORD_DIR:join(state,'traces')}})
 assert.equal(proc.status,0,proc.stderr)
 const info=JSON.parse(readFileSync(join(state,'status.json'),'utf8'))
 assert.equal(info.connected,false)
 assert.equal(info.recording?.closed,true)
 assert.ok(info.recording.lossless&&info.recording.written>0)
 const {verifyRecording}=await load('zerbit-competition/recorder')
 assert.equal(verifyRecording(join(state,'traces'),info.recording.runId).written,info.recording.written)
})
test('B | recorder reads committed lifecycle, market, risk, acceptance, rejection and feed gap traces',async t=>{
 const {s,m,at,events}=fixture(t)
 const rollback=fixture(t)
 rollback.m.slug+='-rollback'
 rollback.run()
 rollback.s.db.exec("CREATE TEMP TRIGGER fail BEFORE INSERT ON events WHEN NEW.kind='fill' BEGIN SELECT RAISE(ABORT,'fixture_failure'); END")
 rollback.send(2,120,48);rollback.send(3,190,48)
 assert.throws(()=>rollback.run(210),/fixture_failure/)
 const {c,send,run}=channel(s,m,at)
 run(0);send(delta(2,at+115,12),120);send(delta(3,at+195,48),210);run(230)
 s.finish(m,0,m.end*1000+11)
 c.reset('socket');c.run(m.end*1000+500)
 const risk=new TradeSpot(()=>{},()=>{})
 risk.read({s:'BTCUSDT',e:'trade',p:'47001',T:at,t:5},at+1)
 risk.read({s:'BTCUSDT',e:'trade',p:'47002',T:at+2,t:7},at+3)
 const g=new MarketGate(()=>at,async()=>({ok:true,status:200,headers:{get:()=>null},json:async()=>({condition_id:condition,active:true,closed:false,accepting_orders:true})}))
 g.open(m);g.nextAudit=Infinity;await g.poll(m,at)
 const path=join(root,'zerbit-competition/recorder.mjs')
 assert.ok(existsSync(path),'B recorder missing')
 const {closeRecorder,verifyRecording}=await load('zerbit-competition/recorder')
 const status=await closeRecorder()
 assert.ok(status.lossless,JSON.stringify(status))
 const rows=[]
 verifyRecording(dir,status.runId,r=>{if(r.stream==='pulse-traders')rows.push(r)})
 for(const kind of ['book','price_change','signal','reject','place','fill','cancel','resolve','clear','gap','gate','@trade']){
  assert.ok(rows.some(x=>x.kind===kind),'missing '+kind)
 }
 assert.ok(rows.some(x=>x.kind==='price_change'&&x.rx===at+120&&x.data.message.timestamp===String(at+115)))
 assert.ok(rows.some(x=>x.kind==='fill'&&x.data.target===at+175&&x.data.observed===at+210&&x.data.q===6))
 assert.equal(rows.some(x=>x.kind==='fill'&&x.data.slug===rollback.m.slug),false)
 assert.ok(rows.some(x=>x.kind==='signal'&&x.data.candidates?.[0]?.why==='final_window'))
 assert.ok(rows.some(x=>x.kind==='reject'&&x.data.reason))
 assert.ok(rows.every(x=>Number.isSafeInteger(x.rx)))
 assert.equal(events('resolve').length,1)
})
