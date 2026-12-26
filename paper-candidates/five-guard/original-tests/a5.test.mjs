// Real feed, local publisher and Five order path. Only transport and time are stubbed.
import test from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import {EventEmitter} from 'node:events'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
const load=name=>import(pathToFileURL(resolve(process.env.PULSE_TEST_ROOT,name+'.mjs')))
const {MarketFeeds}=await load('zerbit-competition/market-feeds')
const {publish}=await load('zerbit-competition/public-feed')
const {follow}=await load('pulse-five/base/public-feed')
const {Books}=await load('pulse-five/base/nex-book')
const {decision,delay}=await load('pulse-five/rules')
const {Releases}=await load('pulse-five/base/release')
const {probe}=await load('pulse-five/base/paired-core')
const {execute}=await load('zerbit-competition/depth')

const start=1797991200,at=start*1000+200000
const meta=()=>({start,condition:'btc',tokens:['u','d'],tickSize:.01,min:5,rate:.05})
const snap=(seq,ts,size=100,epoch='e')=>['u','d'].map((asset_id,i)=>({
 event_type:'book',market:'btc',asset_id,epoch,seq,timestamp:String(ts),
 bids:[{price:i?'.09':'.90',size:String(size)}],asks:[{price:i?'.10':'.91',size:String(size)}]
}))
const delta=(seq,ts,size=100,epoch='e')=>({event_type:'price_change',market:'btc',timestamp:String(ts),
 price_changes:['u','d'].map((asset_id,i)=>({asset_id,price:i?'.09':'.91',size:String(size),side:i?'BUY':'SELL',epoch,seq}))})

function rig(t,{third=false,missing=false,offline=false}={}){
 const endpoints=new Map(),ws=[],faults=[],m=meta()
 const prior=globalThis.WebSocket
 globalThis.WebSocket=class{constructor(){ws.push(this)}readyState=1;send(){}close(){}}
 t.after(()=>{globalThis.WebSocket=prior})
 t.mock.timers.enable({apis:['Date','setTimeout'],now:at})
 t.mock.method(net,'createServer',cb=>Object.assign(new EventEmitter(),{
   listen(path){if(path.endsWith('.paired')&&offline)this.emit('error',{code:'EADDRINUSE'});else endpoints.set(path,cb)},
   close(){}
 }))
 t.mock.method(net,'createConnection',path=>{
   const server=endpoints.get(path),client=Object.assign(new EventEmitter(),{
     setEncoding(){},destroy(){if(!this.destroyed){this.destroyed=true;this.emit('close')}}
   })
   if(server)server(Object.assign(new EventEmitter(),{
     writableLength:0,write(raw){if(!client.destroyed)client.emit('data',String(raw))},
     destroy(){client.destroy();this.destroyed=true;this.emit('close')}
   }))
   else setTimeout(()=>client.destroy(),1)
   return client
 })
 const relay=missing?null:publish('mem')
 const feeds=new MarketFeeds({limit:500,relay,onPrint(){},onClose(){},fault:x=>faults.push(x),third,dual:true,printsOnly:true,proofWait:5000})
 feeds.meta=m
 for(const l of feeds.lanes)feeds.connect(l,m,at)
 const send=(i,data)=>ws[i].onmessage({data:JSON.stringify(data)})
 const client=(verified=true)=>{
   const s=follow(m,'unused','mem',verified)
   const b=new Books(m,500),rel=new Releases(null,{wait:5000}),results=[]
   s.onmessage=e=>{
     const x=JSON.parse(e.data)
     for(const v of Array.isArray(x)?x:[x])rel.read(b,v,Date.now())
   }
   s.onclose=()=>rel.cancel(Date.now(),'book_reconnect')
   t.after(()=>s.close())
   function submit(){
     const now=Date.now()
     assert.ok(b.ready(now),'snapshot unavailable')
     const r=decision('late',{exact:true,p:.999},b.books,m,now,{last:0,count:0,waiting:0,spent:0})
     assert.ok(probe(b.levels(r.side,now),r.order,m.rate,m.min).fill)
     rel.add(b,r.side,now,delay,false,x=>{
       const out=x.reason?x:execute({model:'late',start,side:r.side},[],x.levels,v=>probe(v,r.order,m.rate,m.min))
       results.push(out.fill?.cost??out.reason)
     })
   }
   return {b,s,submit,results}
 }
 return {feeds,relay,ws,faults,m,client,send,advance:ms=>t.mock.timers.tick(ms)}
}

for(const variant of ['primary','backup','third','catchup','batch']){
 test('A5 conflict before S1 release / '+variant,t=>{
   const {client,send,advance,feeds}=rig(t,{third:variant==='third'})
   const five=client(),legacy=client(false)
   for(const l of feeds.lanes)send(l.id,snap(1,at))
   five.submit()
   advance(1)
   const big=delta(2,at+1,100),small=delta(2,at+1,12),after=delta(3,at+179)
   if(variant==='batch'){
     advance(178)
     send(0,[big,after]);send(1,[small,after])
   }else{
     if(variant==='backup')send(1,small)
     send(0,big)
     if(variant==='third'){send(1,big);send(2,small)}
     if(variant==='primary')send(1,small)
     advance(178)
     send(0,after)
     if(variant==='catchup')send(1,small)
     send(1,after)
     if(variant==='third')send(2,after)
   }
   assert.deepEqual(five.results,['book_reconnect'],'conflict must revoke pending S1 before a fill')
   assert.ok(feeds.health.pairedConflicts>0)
   assert.equal(legacy.b.cursors[0].seq,3,'ordinary relay is independent')
   const recovered=client()
   advance(20)
   for(const l of feeds.lanes)send(l.id,delta(4,at+199))
   assert.equal(recovered.b.cursors[0]?.seq,4)
   recovered.submit()
   advance(180)
   for(const l of feeds.lanes)send(l.id,delta(5,at+379))
   assert.deepEqual(recovered.results,[20.09])
 })
}
test('A5 matching depth and sequenced watermark allow a single purchase',t=>{
 const {client,send,advance}=rig(t)
 const five=client()
 send(0,snap(1,at));send(1,snap(1,at))
 five.submit()
 advance(180);send(0,delta(2,at+180));send(1,delta(2,at+180))
 assert.deepEqual(five.results,[20.09])
})
test('A5 insufficient confirmed volume stays a miss',t=>{
 const {client,send,advance}=rig(t)
 const five=client()
 send(0,snap(1,at));send(1,snap(1,at))
 five.submit()
 advance(1);send(0,delta(2,at+1,12));send(1,delta(2,at+1,12))
 advance(178);send(0,delta(3,at+179));send(1,delta(3,at+179))
 assert.deepEqual(five.results,['cap_or_depth'])
})
test('A5 unconfirmed update cannot act as a proof of execution',t=>{
 const {client,send,advance}=rig(t)
 const five=client()
 send(0,snap(1,at));send(1,snap(1,at))
 five.submit()
 advance(180);send(0,delta(2,at+180))
 assert.deepEqual(five.results,[])
 advance(10);send(1,delta(2,at+180))
 assert.deepEqual(five.results,[20.09])
})
for(const mode of ['unconfirmed','missing','offline']){
 test('A5 paired Five client cannot fall back to a lone feed / '+mode,t=>{
   const {client,send,advance,ws}=rig(t,{[mode]:true})
   const five=client()
   send(0,snap(1,at))
   advance(1800)
   assert.equal(five.s.readyState,3)
   assert.equal(ws.length,2,'no direct subscription from Five')
   assert.equal(five.b.cursors[0],null)
 })
}
test('A5 same-number replacement invalidates pending S1 and leaves audit evidence',t=>{
 const {client,send,advance,feeds}=rig(t)
 const five=client()
 send(0,snap(1,at));send(1,snap(1,at))
 five.submit()
 advance(1);send(0,delta(2,at+1));send(1,delta(2,at+1))
 advance(9);send(1,snap(2,at+1,12))
 advance(169);send(0,delta(3,at+179));send(1,delta(3,at+179))
 assert.deepEqual(five.results,['book_reconnect'])
 assert.equal(feeds.health.lastPairedConflict.last.seq,2)
 assert.equal(feeds.health.lastPairedConflict.market,start)
})
test('A5 post-proof disagreement records the last published cursor without rewriting history',t=>{
 const {client,send,advance,feeds,faults}=rig(t)
 const five=client()
 send(0,snap(1,at));send(1,snap(1,at))
 five.submit()
 advance(180);send(0,delta(2,at+180));send(1,delta(2,at+180))
 assert.deepEqual(five.results,[20.09])
 advance(1);send(1,snap(2,at+180,12))
 assert.ok(faults.includes('paired_conflict'))
 assert.equal(feeds.health.lastPairedConflict.last.seq,2)
 assert.equal(five.s.readyState,3)
 assert.deepEqual(five.results,[20.09])
})
test('A5 lagging peer with matching path preserves the original pre-target depth',t=>{
 const {client,send,advance}=rig(t)
 const five=client()
 send(0,snap(1,at));send(1,snap(1,at))
 five.submit()
 advance(1);send(0,delta(2,at+1,12))
 advance(178);send(0,delta(3,at+179))
 advance(1);send(1,[delta(2,at+1,12),delta(3,at+179)])
 assert.deepEqual(five.results,['cap_or_depth'])
})
test('A5 backup sequence gap cancels pending S1 and keeps the ordinary channel independent',t=>{
 const {client,send,advance}=rig(t)
 const five=client(),legacy=client(false)
 send(0,snap(1,at));send(1,snap(1,at))
 five.submit()
 advance(1);send(1,delta(3,at+1))
 advance(178);send(0,delta(2,at+179))
 assert.deepEqual(five.results,['book_reconnect'])
 assert.equal(legacy.b.cursors[0].seq,2)
})
test('A5 failed paired listener does not disable ordinary snapshots',t=>{
 const {client,send}=rig(t,{offline:true})
 const legacy=client(false)
 send(0,snap(1,at))
 assert.equal(legacy.b.cursors[0].seq,1)
})
for(const variant of ['deep','epoch']){
 test('A5 inconsistent initial snapshot stays unavailable / '+variant,t=>{
   const {client,send}=rig(t)
   const five=client()
   const backup=snap(1,at,100,variant==='epoch'?'wrong':'e')
   if(variant==='deep')backup[0].asks.push({price:'.92',size:'15'})
   send(0,snap(1,at));send(1,backup)
   assert.equal(five.b.cursors[0],null)
 })
}
