import {counters} from '../opt/pulse-book/engine.mjs'
// Isolated transport. No subscriptions, accounts, filesystem sockets or writes.
import assert from 'node:assert/strict'
import net from 'node:net'
import {MarketFeeds} from '../opt/zerbit-competition/market-feeds.mjs'
import {BookRotation} from '../opt/zerbit-competition/book-rotation.mjs'
import {publish} from '../opt/zerbit-competition/public-feed.mjs'

const start=1797900000,open=start*1000
const prev={start:start-300,condition:'previous',tokens:['x','y'],tickSize:.01}
const fresh=()=>({start,condition:'current',tokens:['u','d'],min:5,rate:.05,tickSize:.01})
let now=open-1200
Date.now=()=>now
globalThis.WebSocket=class{
  readyState=1
  send(){}
  close(){this.readyState=3}
  emit(x,bytes=false){
    const data=JSON.stringify(x)
    this.onmessage({data:bytes?Buffer.from(data):data})
  }
}
let accept
const original=net.createServer
net.createServer=fn=>{accept=fn;return {on(){},listen(){},close(){}}}
const relay=publish('mock')
net.createServer=original
function join(){
  const messages=[]
  accept({on(){},write(line){messages.push(JSON.parse(String(line)))},destroy(){this.destroyed=true}})
  return messages
}
const faults=[],noop=()=>{}
const guard={nextAudit:open+30000,blocked:()=>null}
const options={limit:500,dual:true,printsOnly:true,guard,relay,onPrint:noop,onClose:noop,fault:x=>faults.push(x)}
const change=(step,ts=now)=>({event_type:'tick_size_change',market:'current',asset_id:'u',timestamp:ts,new_tick_size:String(step)})
const pair=(seq,step,ts=now)=>['u','d'].map((asset_id,i)=>({
  event_type:'book',market:'current',asset_id,epoch:'e',seq,timestamp:ts,tick_size:step,
  bids:[{price:i?.08:.91,size:50}],asks:[{price:i?.09:.92,size:50}]
}))

// Warm messages must not touch the previous market's guard or its subscribers.
const current=new MarketFeeds(options),rot=new BookRotation(options,async()=>fresh())
const first=join()
rot.tick(prev,now)
await Promise.resolve()
now+=250;rot.tick(prev,now)
now+=250;rot.tick(prev,now)
const [primary,backup]=rot.stage.feeds.lanes
now=open-80
primary.socket.emit(pair(7,'.01'))
now+=10;primary.socket.emit(change(.001))
assert.equal(guard.nextAudit,open+30000)
assert.equal(first.length,0)
const active=fresh()
now=open+10
const live=rot.activate(current,active,now)
assert.equal(active.tickSize,.001)
assert.equal(active.tickAt,open-70)
assert.equal(guard.nextAudit,0)
assert.equal(live.primary.meta,active)
assert.equal(backup.book.meta,active)
assert.equal(primary.release.guard,guard)
const v=active.tickVersion
guard.nextAudit=now+30000
backup.socket.emit(change(.01,open-90))
primary.socket.emit({...change(.01),asset_id:'other'})
primary.socket.emit({...change(.01),market:'previous'})
primary.socket.emit(pair(6,'.01')[0])
assert.equal(live.primary.duplicates,1)
assert.equal(active.tickSize,.001)
assert.equal(active.tickVersion,v)
assert.equal(guard.nextAudit,now+30000)
assert.equal(live.primary.age(now),90)
assert.equal(first[0].length,2)
for(const side of first[0]){
  assert.equal(+side.tick_size,.001)
  assert.equal(+side.timestamp,open-80)
  assert.equal(side.seq,7)
}
// A late event newer than the book but older than the confirmed tick must
// not mislead a new reader. Preserve the adjacent print from the same frame.
const print={event_type:'last_trade_price',market:'current',asset_id:'u',price:'.915',timestamp:now}
primary.socket.emit([change(.01,open-75),print])
assert.deepEqual(first.at(-1),[print])

// Change arriving only on the standby updates the active market and next snapshot.
now+=5
const late=join()
backup.socket.emit(change(.0001))
assert.equal(active.tickSize,.0001)
assert.equal(guard.nextAudit,0)
assert.equal(first.at(-1).event_type,'tick_size_change')
assert.equal(+first.at(-1).new_tick_size,.0001)
assert.equal(+first.at(-1).timestamp,now)
assert.equal(late.length,0)
primary.socket.emit(pair(8,undefined))
assert.deepEqual(late[0].map(x=>+x.tick_size),[.0001,.0001])
assert.equal(live.select(now),live.primary)
now+=501
assert.equal(live.select(now),null)
live.close()

// Cover the native single-book callback contract with a JS stub when no addon is installed.
const meta=fresh(),f=new MarketFeeds(options)
f.tick(meta,now)
const lane=f.lanes[0],socket=lane.socket
const gammaOnly=join()
socket.emit(pair(8,undefined))
assert(gammaOnly[0].every(side=>side.tick_size==null))
const requireRust=process.env.PULSE_NATIVE==='required'
const beforeBytes=counters.byteBooks
if(requireRust){
  assert(lane.book.core)
  assert.equal(typeof lane.book.ingest,'function')
}
if(!lane.book.ingest)lane.book.ingest=(raw,rx)=>{
  const x=JSON.parse(raw)
  if(x.event_type!=='book')return 0
  lane.book.read(x,rx)
  return 2
}
guard.nextAudit=now+30000
for(const x of pair(9,'.001'))socket.emit(x,true)
assert.equal(meta.tickSize,.001)
if(requireRust){
  assert(lane.book.core)
  assert(counters.byteBooks>=beforeBytes+2)
  console.log('Native tick snapshots verified',counters.byteBooks-beforeBytes)
}
assert.equal(guard.nextAudit,0)
assert(f.select(now).ready(now))
now+=10
socket.emit(pair(8,'.01')[0],true)
assert.equal(meta.tickSize,.001)
socket.emit(change(.003))
assert.equal(lane.socket,null)
assert.equal(f.select(now),null)
assert.deepEqual(faults,['tick'])
now+=1000;f.tick(meta,now)
lane.socket.emit(pair(12,'.001'))
assert(f.select(now).ready(now))
f.close();relay.close()
console.log('OK: rotation, guard, relay tick, stale and foreign frames, native callback, reconnect')
