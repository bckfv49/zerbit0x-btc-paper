// Run from a fresh isolated fixture directory prepared by the accompanying runner.
// The complete Five module is imported unchanged. All external inputs and timers are local.
import fs from 'node:fs'
import net from 'node:net'
import {EventEmitter} from 'node:events'
import {pathToFileURL} from 'node:url'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import assert from 'node:assert/strict'
const [root,scenario,mode]=process.argv.slice(2)
const seed=scenario==='seed',next=mode==='next',A=1797991200,first=A-194*300
const path=join(process.cwd(),'paper.sqlite')
const cfg={paper:true,version:1,start:first,after:0,delay:175,deposit:4114}
fs.writeFileSync('start.json',JSON.stringify(cfg))
fs.writeFileSync('twap60.jsonl','')
let clock=0,tick,spot,peer,m,step,loop=0,exit=null,reader
const events=[],checks=[],requests=new Set()
const write=console.log.bind(console)
const fakeNow=t=>{assert.ok(t>=clock,'clock reversed');clock=t}
Date.now=()=>clock
const drain=()=>new Promise(r=>setImmediate(r))
const timers=new Set()
globalThis.setInterval=(cb,ms)=>{assert.equal(ms,200);assert.ok(!tick);tick=cb;return 0}
globalThis.clearInterval=()=>{}
globalThis.setTimeout=(cb,ms)=>{const a={cb,at:clock+ms};timers.add(a);return a}
globalThis.clearTimeout=a=>timers.delete(a)
function advance(t){
 for(;;){
  const next=Array.from(timers).sort((a,b)=>a.at-b.at)[0]
  if(!next||next.at>t)break
  fakeNow(next.at);timers.delete(next);next.cb()
 }
 fakeNow(t)
}
globalThis.WebSocket=class{
 send(){}
 constructor(url){this.readyState=1;if(url.endsWith('/ws/market'))return;assert.match(url,/binance\.com.*kline_1s/);spot=this}
 close(){}
}
const listeners=new Map()
net.createServer=cb=>{
 const s=new EventEmitter()
 s.listen=path=>listeners.set(path,cb)
 s.close=()=>{}
 return s
}
net.createConnection=(socket)=>{
 const e=new EventEmitter()
 e.setEncoding=e.setTimeout=()=>e
 e.write=()=>true
 e.destroy=()=>{if(!e.destroyed){e.destroyed=true;e.emit('close')}}
 if(socket.endsWith('/public-feed.sock.paired')){
  peer=e
  const p=new EventEmitter()
  p.writableLength=0
  p.destroy=e.destroy
  p.write=data=>{const s=String(data);record('paired feed received',{data:JSON.parse(s)});e.emit('data',s);return true}
  e.on('close',()=>{record('paired socket closed');p.destroyed=true;p.emit('close')})
  listeners.get(socket)(p)
 }
 else assert.ok(socket.endsWith('/decisions.sock'))
 return e
}
net.connect=()=>{throw Error('real sockets disabled')}
net.Socket.prototype.connect=()=>{throw Error('real sockets disabled')}
const {MarketFeeds}=await import(pathToFileURL(join(root,'zerbit-competition/market-feeds.mjs')))
const {publish}=await import(pathToFileURL(join(root,'zerbit-competition/public-feed.mjs')))
const relay=publish()
const {MarketGate}=await import(pathToFileURL(join(root,'zerbit-competition/market-gate.mjs')))
const {maxAge}=await import(pathToFileURL(join(root,'zerbit-competition/paired-core.mjs')))
let producerGate,producerReply
const gateEarly=scenario.includes('ProducerEarly'),slow=scenario.includes('Slow')
let feeds,probe,deferred,initialTick
const rest=scenario.startsWith('rest'),nested=scenario.startsWith('nested'),aligned=scenario.includes('Aligned')
const cond=n=>'0x'+n.toString(16).padStart(64,'0')
function useMarket(n){
 const start=first+n*300
 step=.001
 probe=n===194
 initialTick=probe&&rest ? .0025 : probe&&nested ? .01 : .001
 m={start,id:cond(n+1),tokens:[String(80001+n*2),String(80002+n*2)],
    anchor:probe&&aligned?46986.6154:probe&&rest?46986.2439:46985.8437,
    target:start*1000+200100}
}
const candle=k=>{
 const sec=(k-m.start*1000)/1000
 return +(m.anchor+(47000-m.anchor)*Math.max(0,Math.min(1,sec/100))).toFixed(5)
}
globalThis.fetch=async url=>{
 url=String(url)
 let value
 const slug='btc-updown-5m-'+m.start
 if(url.includes('klines?')){
  const hi=+new URL(url).searchParams.get('endTime')+1
  value=Array.from({length:1000},(_,i)=>{const k=hi-1000*(999-i);return [k-1000,0,0,0,candle(k),0,k-1]})
 }else if(url.endsWith('/events/slug/'+slug)){
  value={markets:[{slug,conditionId:m.id,positionIds:m.tokens,acceptingOrders:true,outcomes:'["Up","Down"]',
    orderMinSize:5,orderPriceMinTickSize:.001,description:'60-second',feeSchedule:{takerOnly:true,exponent:1,rate:.05}}],
    eventMetadata:{priceToBeat:m.anchor}}
 }else if(url.endsWith('/clob-markets/'+m.id)){
  if(probe&&(rest||nested)&&clock===m.target){
   record('CLOB audit request')
   await new Promise(resolve=>{deferred=resolve})
  }
  record('CLOB audit value',{step})
  value={c:m.id,t:m.tokens.map((t,i)=>({t,o:i?'Down':'Up'})),mos:5,mts:step,fd:{e:1,r:.05,to:true}}
 }else if(url.endsWith('/markets/'+m.id)){
  value={condition_id:m.id,accepting_orders:true,active:true,closed:false}
 }else if(url.includes('markets?closed=true'))value=[]
 else{requests.add(url);throw Error('unexpected request')}
 return {ok:true,status:200,headers:{get:()=>null},json:async()=>value}
}
const row=(price,size=100)=>({price:String(price),size:String(size)})
const dirty=scenario.includes('Dirty')
function snapshot(rx,seq=1,ts=rx-5){
 const pair=m.tokens.map((asset_id,i)=>({market:m.id,asset_id,event_type:'book',epoch:'E'+m.start,seq,
  timestamp:String(m.target+ts),bids:[row(i?.09:.90)],asks:[row(i?.10:.91)]}))
 if(probe&&dirty&&seq===1){pair[0].asks.push(row(.9525,12));pair[1].bids.push(row(.0475,12))}
 return pair
}
function delta(seq,ts,size=96){
 return {market:m.id,event_type:'price_change',timestamp:String(m.target+ts),
   price_changes:m.tokens.map((asset_id,i)=>({asset_id,epoch:'E'+m.start,seq,side:i?'BUY':'SELL',...row(i?.09:.91,size)}))}
}
function grid(ts,s){
 const v={market:m.id,event_type:'tick_size_change',asset_id:m.tokens[0],new_tick_size:String(s)}
 if(ts!=null)v.timestamp=String(m.target+ts)
 return v
}
function record(kind,extra={}){
 if(!seed)events.push({rx:clock-m.target,start:m.start,kind,...extra})
}
function send(rx,msg){
 advance(m.target+rx)
 assert.ok(peer&&!peer.destroyed,'peer unavailable '+rx)
 if(!feeds){
  producerGate=new MarketGate(Date.now,async (url,options)=>{
   if(probe&&(rest||nested)&&url.includes('clob-markets/')){
    record('producer audit request')
    await new Promise(resolve=>{producerReply=resolve})
    record('producer audit response')
   }
   return fetch(url,options)
  })
  feeds=new MarketFeeds({limit:maxAge,guard:producerGate,relay,dual:true,third:process.env.THREE==='1',transport:'js',printsOnly:true,
   fault:k=>record('feed fault',{k}),onPrint(){},onClose(){},proofWait:5000})
  feeds.meta={condition:m.id,tokens:m.tokens,start:m.start,tickSize:.001,rate:.05,min:5}
  for(const l of feeds.lanes){feeds.connect(l,feeds.meta,clock);l.socket.onopen()}
  msg=msg.map(x=>({...x,tick_size:String(rx<0?initialTick:.001)}))
 }
 record('base input on active lanes',{lanes:feeds.lanes.length,msg})
 for(const l of feeds.lanes){
  const payload=scenario.includes('laneConflict')&&rx===110&&l.id===1?Array.from(msg).reverse():msg
  if(payload!==msg)record('lane permutation',{lane:l.id,msg:payload})
  l.socket.onmessage({data:JSON.stringify(payload)})
 }
 if(!seed)record('publisher books',{books:feeds.lanes.map(l=>l.book&&{cursors:structuredClone(l.book.cursors),duplicates:l.book.duplicates,levels:l.book.books.map(q=>q&&{buy:Array.from(q.BUY),sell:Array.from(q.SELL)})})})
 if(feeds.health.lastPairedReset?.at===clock)record('paired reset',feeds.health.lastPairedReset)
}
function close(rx){
 advance(m.target+rx);record('feed disconnected');feeds.close();feeds=null
}
function candleWS(end){
 spot.onmessage({data:JSON.stringify({k:{t:end-1000,T:end-1,x:true,s:'BTCUSDT',i:'1s',c:candle(end)}})})
}
function oracle(end,price){
 const row={event:'price',feed_id:'0x0002ee6757e8822c00d273bc340fc24c9cafe123a4ff2ea1dbdb31944bc7d95f',
  observed_at_ms:end,vpsMs:end+5,price}
 assert.ok(end+5<=clock)
 fs.appendFileSync('twap60.jsonl',JSON.stringify(row)+'\n')
}
async function run(offset){
 advance(m.target+offset);tick();loop++;await drain()
}
const round=x=>Math.round(x*1e7)/1e7
function state(tag){
 const rows=reader.prepare("SELECT start,at,state,hold,reason,spent,pnl,detail FROM trades WHERE model='late' AND start>=? ORDER BY at").all(A)
 const agg=reader.prepare("select count(*) n,coalesce(sum(hold),0) held,coalesce(sum(pnl),0) pnl,coalesce(sum(state='unknown'),0) unknown from trades where model='late'").get()
 const use=reader.prepare("SELECT coalesce(sum(state IN ('sending','unknown')),0) waiting,coalesce(sum(spent),0) spent,coalesce(sum(spent>0),0) buys from trades where model='late' and start=?").get(m.start)
 const st={tag,rx:clock-m.target,start:m.start,available:round(4114+agg.pnl-agg.held),held:round(agg.held),unknown:agg.unknown,waiting:use.waiting,buys:use.buys,spent:use.spent,
  rows:rows.map(r=>{const x=JSON.parse(r.detail);return {start:r.start,at:r.at,price:x.ask,cap:x.order.maxPrice,placedStep:x.placedStep,seq:x.seq,prob:x.frame.p,
    spreadEdge:x.edge,reason:r.reason,state:r.state,hold:r.hold,spent:r.spent,reserve:x.reserve,tr:x.tr}})}
 checks.push(st)
 return st
}
function lateRows(){return reader.prepare("select start,state,reason,hold,spent,detail from trades where model='late' and start>=? order by at").all(A)}
async function begin(index,init=false){
 if(index===195){advance((m.start+300)*1000);record('market rotation');feeds.close();feeds=null}
 useMarket(index)
 const T=m.target
 advance(T-1200)
 oracle(m.start*1000,m.anchor)
 oracle(T-2100,47000)
 if(init){
  process.exit=code=>{exit=code}
  await import(pathToFileURL(join(root,'pulse-five/live.mjs')))
  await drain()
  reader=new DatabaseSync(path,{readOnly:true})
 }else await run(-1200)
 advance(T-1050);candleWS(T-1100)
 for(let t=-1000;t<=-200;t+=200)await run(t)
 advance(T-70);candleWS(T-1100);candleWS(T-100);oracle(T-100,47000)
 send(-50,snapshot(-50))
 if(!seed)state('before_decision')
 await run(0)
 if(!seed)state('first_decision')
}
async function stop(){
 const handlers=process.listeners('SIGTERM')
 assert.equal(handlers.length,1)
 await handlers[0]()
 await drain()
 assert.equal(exit,0)
 assert.equal(requests.size,0,'unexpected network target(s) '+Array.from(requests))
 reader.close()
}
if(seed){
 for(let i=0;i<194;i++){
  await begin(i,i===0)
  close(40)
  const st=reader.prepare("select state,reason,hold,detail from trades where model='late' and start=?").get(m.start)
  if(!st){await stop();throw Error('seed '+i+' '+fs.readFileSync('status.json','utf8').slice(-940))}
  assert.equal(st?.state,'unknown','seed window '+i+' '+JSON.stringify(st))
  assert.equal(st.reason,'book_reconnect');assert.equal(st.hold,21.0001)
 }
 const outcome=state('194_previous_disconnects')
 await stop()
 write(JSON.stringify({scenario,outcome,loop}))
}else{
 await begin(194,true)
 const firstIntent=lateRows()[0]
 if(!firstIntent){await stop();throw Error(fs.readFileSync('status.json','utf8').slice(-980))}
 assert.equal(firstIntent?.state,'sending',JSON.stringify(checks))
 assert.equal(firstIntent.hold,21.0001)
 const cap=JSON.parse(firstIntent.detail).order.maxPrice
 const dust='0.00000002'
 const small=scenario.includes('dust')?dust:scenario.includes('above')?'0.00000003':scenario.includes('zero')?'0':scenario.includes('edgefull')?'43.96':scenario.includes('edgeshort')?'43.95':'20'
 const data=delta(2,100,small),full=delta(2,100,'100')
 const reversed=scenario.includes('reverse')
 const lowFirst=reversed?[full,data]:[data,full]
 let crossingSeq=3,pre=data
 if(scenario.includes('repeat'))pre=[data,data]
 if(scenario.includes('stagger')){
  const half=x=>({...x,price_changes:x.price_changes.slice(0,1)})
  send(108,half(data))
  pre=[half(full),{...full,price_changes:full.price_changes.slice(1)}]
 }
 if(scenario.includes('twins'))pre=lowFirst
 if(scenario.includes('rows'))pre={...data,price_changes:lowFirst.flatMap(d=>d.price_changes)}
 if(scenario.includes('mirror')){data.price_changes[1].size='100';if(reversed)data.price_changes[0].size='100',data.price_changes[1].size=small}
 if(scenario.includes('wronggrid')){
  let off=delta(3,104,50)
  off.price_changes.forEach((v,i)=>{v.side=i?'SELL':'BUY';v.price=i?'0.1005':'0.8995'})
  pre=[data,off];crossingSeq=4
 }
 if(scenario.includes('wrongask')){
  const bad=delta(3,104,50)
  bad.price_changes.forEach((v,i)=>{v.price=i?'0.0895':'0.9105'})
  pre=[data,bad];crossingSeq=4
 }
 if(scenario.includes('capjump')){
  const added=delta(2,100,'100')
  added.price_changes.forEach((v,i)=>v.price=i?'0.04':'0.96')
  pre=[added,delta(3,103,'0')];crossingSeq=4
 }
 if(scenario.includes('valid'))pre=full
 const preRx=scenario.includes('late')?176:scenario.includes('exact')?175:scenario.includes('early')?174:110
 send(preRx,pre)
 if(scenario.includes('split')&&!peer.destroyed)send(110,full)
 state('before_boundary')
 if(!peer.destroyed){
  const crossing=delta(crossingSeq+(scenario.includes('gap')?1:0),185,96)
  if(scenario.includes('parts')){
   const up=delta(3,scenario.includes('edge')?175:scenario.includes('ok')?177:170,96)
   const down=delta(3,scenario.includes('edge')?176:180,96)
   up.price_changes=up.price_changes.slice(0,1)
   down.price_changes=down.price_changes.slice(1)
   const both=reversed?[up,down]:[down,up]
   if(scenario.includes('separate')){send(190,both[0]);if(!peer.destroyed)send(191,both[1])}
   else send(190,both)
  }else send(190,crossing)
 }
 state('after_boundary')
 if(next){
  state('before_rotation')
  await begin(195,false)
  send(190,delta(2,185))
  state('after_second_target')
 }else{
  for(let t=200;t<=1400;t+=200){

   if(t===400&&!peer.destroyed&&!feeds.health.lastPairedReset)send(350,delta(feeds.primary.cursors[0].seq+1,345,96))
   if(t===600&&!peer.destroyed&&!feeds.health.lastPairedReset)send(550,delta(feeds.primary.cursors[0].seq+1,545,96))
   if(t===800&&!peer.destroyed&&!feeds.health.lastPairedReset)send(750,delta(feeds.primary.cursors[0].seq+1,745,96))
   if(t===1000){
    advance(m.target+950);candleWS(m.target+900);oracle(m.target+900,47000)
    if(!feeds.health.lastPairedReset)send(960,delta(feeds.primary.cursors[0].seq+1,955))

   }
   if(t===1200&&feeds.health.lastPairedReset){
    if(!feeds.primary||feeds.lanes.some(l=>!l.socket)){feeds=null;send(1160,snapshot(1160,6))}
    else send(1160,delta(feeds.primary.cursors[0].seq+1,1155))
   }
   if(t===1400)send(1350,delta(feeds.primary.cursors[0].seq+1,1345))
   await run(t)
  }
  state('before_cooldown_end')
  await run(1600)
  state('second_decision')
  send(1790,delta(feeds.primary.cursors[0].seq+1,1785,92))
  state('after_second_target')
 }

 const raw=lateRows().map(r=>({...r,detail:JSON.parse(r.detail)}))
 await stop()
 const report=JSON.parse(fs.readFileSync('status.json','utf8')),a=report.accounts['five|S1 Late']
 const {Ledger}=await import(pathToFileURL(join(root,'pulse-five/ledger.mjs')))
 let reopen=[]
 for(let i=1;i<=2;i++){
  const l=new Ledger(path,cfg)
  const value=l.state('late',clock+i*1000)
  assert.equal(a.available,value.available);assert.equal(a.unknown,value.unknown)
  const use=l.use('late',m.start)
  const stored=l.db.prepare("select start,state,reason,hold,spent from trades where model='late' and start>=? order by at").all(A)
  assert.equal(JSON.stringify(stored),JSON.stringify(raw.map(({start,state,reason,hold,spent})=>({start,state,reason,hold,spent}))))
  reopen.push({stored,available:value.available,held:value.held,open:value.open,unknown:value.unknown,waiting:use.waiting,count:use.count})
  l.close()
 }
 assert.equal(a.available,checks.at(-1).available);assert.equal(a.unknown,checks.at(-1).unknown)
 write(JSON.stringify({scenario,mode,cap,loop,events,checks,raw,entryIds:report.entryIds,holds:report.holds,faults:report.faults,gate:report.gate,account:a,reopen}))
}
