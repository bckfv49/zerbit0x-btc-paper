// Real local sockets. No access to the Internet, trading endpoints or ledgers.
import {strict as assert} from 'node:assert'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {publish} from '../opt/zerbit-competition/public-feed.mjs'
import {marketReader} from '../opt/zerbit-paper-filters/shared-market.mjs'
import {startPair,applyDepth,rawDepth,canQuote} from '../opt/zerbit-paper-filters/book-pair.mjs'
const t=Date.now(),key='pulse-legacy-'+process.pid+'-'+t
const file=process.platform==='win32'?'\\\\.\\pipe\\'+key:join(tmpdir(),key+'.sock')
const server=publish(file),clients=[]
const until=async f=>{for(let i=0;i<200;i++){if(f())return;await wait(5)}assert.fail('timeout')}
let direct=0
globalThis.WebSocket=class{
 constructor(){direct++}
 close(){}
}
function pair(){
 const m={condition:'m',tokens:['u','d'],start:Math.floor(t/300000)*300}
 startPair(m)
 return m
}
const owner=pair()
const snaps=owner.tokens.map((id,i)=>({market:'m',event_type:'book',timestamp:t,asset_id:id,epoch:'q',seq:7,bids:[{price:.45,size:10}],asks:[{price:.55,size:10}]}))
const update={event_type:'price_change',market:'m',timestamp:t+5,price_changes:owner.tokens.map((asset_id,i)=>({asset_id,epoch:'q',seq:8,side:i?'SELL':'BUY',price:i?.55:.45,size:21}))}
const print={event_type:'last_trade_price',market:'m',timestamp:t+7,price:.46}
function attach(m){
 const ws=marketReader(m,'wss://unused.invalid/',file),c={ws,m,closed:0,opened:0,prints:0}
 ws.onopen=()=>c.opened++
 ws.onclose=()=>c.closed++
 ws.onmessage=e=>{
  if(rawDepth(m,e.data,t+10)!==null)return
  for(const x of [].concat(JSON.parse(e.data))){
   if(x.event_type==='last_trade_price'){c.prints++;continue}
   applyDepth(m,x,t+10)
  }
 }
 clients.push(c)
 return c
}
try{
 await wait(20)
 for(const x of snaps)applyDepth(owner,x,t)
 for(let i=0;i<4;i++)attach(pair())
 await until(()=>server.count()===4)
 server.push(owner.depth,JSON.stringify(snaps),t)
 await until(()=>clients.every(c=>canQuote(c.m,t+20)))
 for(const c of clients){assert.equal(c.ws.source,'shared');assert.equal(c.opened,1)}
 applyDepth(owner,update,t+5)
 server.push(owner.depth,JSON.stringify(update),t+5)
 server.push(owner.depth,JSON.stringify(print),t+7)
 await until(()=>clients.every(c=>c.prints===1))
 for(const c of clients){
  assert.deepEqual(c.m.depth.cursors,owner.depth.cursors)
  assert.equal(c.m.books[0].bids.get(.45),21)
  assert.equal(canQuote(c.m,t+5000),false)
 }
 clients[0].ws.close();clients[0].ws.close()
 await until(()=>server.count()===3)
 server.reset()
 await until(()=>clients.every(c=>c.closed===1))
 assert.equal(direct,0)
 const early=attach(pair())
 await until(()=>server.count()===1)
 server.reset()
 await until(()=>server.count()===1)
 server.push(owner.depth,JSON.stringify(snaps),t+10)
 await until(()=>early.opened===1)
 assert.equal(early.ws.source,'shared')
 assert.equal(direct,0)
 early.ws.close()
 await until(()=>server.count()===0)
 const wrong=pair();wrong.condition='other'
 const c=attach(wrong)
 await until(()=>server.count()===1)
 server.push(owner.depth,JSON.stringify(update),t+10)
 for(let i=0;i<4;i++){
  await until(()=>server.count()===0)
  await until(()=>server.count()===1)
  server.push(owner.depth,JSON.stringify(update),t+10)
 }
 await until(()=>direct===1)
 assert.equal(c.ws.source,'direct')
 assert.equal(c.m.depth.snapshots,0)
 console.log('OK: four readers, independent cursors, expiry, prints, disconnect and mismatched market')
}finally{
 for(const c of clients)c.ws.close()
 server.close()
}
