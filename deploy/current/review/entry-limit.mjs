// Run actual legacy paper loops in temporary state directories with a virtual
// clock, a stub relay and synthetic public quotes. No network or order API.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {EventEmitter} from 'node:events'
import {freshSignal,waitForQuote} from '../opt/zerbit-paper-filters/paper-filters.mjs'
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'pulse-limit-'))
const output=console.log
console.log=()=>{}
let clock=0,jobs,spot,book,relay,seq,call,problem
const start=1797865200,base=start*1000,tokens=['1','2'],condition='0x'+'7'.repeat(64)
const read=f=>JSON.parse(fs.readFileSync(path.join(process.env.STATE_DIRECTORY,f+'.json')))
Date.now=()=>clock
globalThis.performance={now:()=>clock}
const settle=async()=>{await new Promise(r=>setImmediate(r));if(problem)throw problem}
async function advance(t){
  while(true){
    const j=[...jobs].filter(j=>j.t<=t).sort((a,b)=>a.t-b.t)[0]
    if(!j)break
    jobs.delete(j)
    clock=j.t
    if(j.interval){j.t+=j.interval;jobs.add(j)}
    j.fn()
    await settle()
  }
  clock=t
}
globalThis.setTimeout=(fn,ms)=>{const j={fn,t:clock+ms,unref(){return this}};jobs.add(j);return j}
globalThis.clearTimeout=globalThis.clearInterval=j=>jobs.delete(j)
globalThis.setInterval=(fn,ms)=>{const j=setTimeout(fn,ms);j.interval=ms;return j}
globalThis.WebSocket=class{
  static OPEN=1
  constructor(url){
    this.readyState=1
    if(url.endsWith('kline_1s'))spot=this
    else book=this
    queueMicrotask(()=>this.onopen?.())
  }
  send(){}
  close(){this.readyState=3}
}
net.createConnection=()=>{
  relay=new EventEmitter()
  relay.destroy=relay.setEncoding=()=>{}
  return relay
}
globalThis.fetch=async url=>({ok:true,json:async()=>url.includes('gamma-api.')?
 {markets:[{slug:'btc-updown-5m-'+start,conditionId:condition,acceptingOrders:true,
  positionIds:tokens,outcomes:'["Up","Down"]',feeSchedule:{rate:.05,exponent:1},orderMinSize:5}]}:[]})
function quotes(age=0){
  ++seq
  const data=JSON.stringify(tokens.map((asset_id,i)=>({event_type:'book',market:condition,asset_id,
    epoch:'test',timestamp:clock-age,seq,bids:[{price:i?.49:.50,size:100}],asks:[{price:i?.50:.51,size:100}]})))
  if(relay)relay.emit('data',data+'\n')
  else book.onmessage({data})
}
let revision=0
async function startBot(kind,sec){
  const pair=kind==='pair'
  const dir=process.env.STATE_DIRECTORY=path.join(tmp,kind)
  fs.mkdirSync(dir,{recursive:true})
  delete process.env.PULSE_LEGACY_SHARED
  process.argv=['node','fixture','--policy','taker','--entry-delay',kind,'--continuous']
  jobs=new Set();spot=book=relay=null;seq=0
  clock=base+(sec-4)*1000
  const spec=pair?'zerbit-paired-v2/paired-live':kind.startsWith('filter')?'zerbit-paper-filters/live-paper':'zerbit-paper-filters/taker-latency-live'
  call=import('../opt/'+spec+'.mjs?fixture='+(++revision)).catch(e=>{problem=e})
  for(let i=0;i<5000&&!spot;i++)await settle()
  assert(spot,'spot stream')
  await settle()
  await advance(clock+600)
  assert(relay||book,'book stream')
}
async function impulse(sec,sign,age=0,refresh=true){
  for(let i=sec-3;i<=sec;i++){
    const end=base+i*1000
    await advance(end+10)
    quotes(i===sec?age:0)
    spot.onmessage({data:JSON.stringify({E:clock,k:{x:true,s:'BTCUSDT',i:'1s',c:60000+(i===sec?sign*32:0),t:end-1000,T:end-1}})})
  }
  if(refresh){await advance(base+sec*1000+430);quotes()}
  await advance(base+sec*1000+1450)
}
try{
  for(const ms of [-1,501,null,NaN])assert(!freshSignal(ms))
  assert(freshSignal(0)&&freshSignal(500))
  jobs=new Set()
  const check=waitForQuote(0,750)
  const first=[...jobs][0]
  first.t=749
  await advance(749)
  assert.equal(jobs.size,1)
  await advance(750)
  assert.equal(await check,750)
  for(const kind of ['0','750','filter','pair','filter-stale']){
    await startBot(kind,165)
    const pair=kind==='pair',stale=kind==='filter-stale'
    const count=()=>pair?read('experiment').rows.length:read('wallet').fillCount
    await impulse(165,1,stale?700:0,kind!=='pair')
    assert.equal(count(),stale?0:1,kind+' initial')
    if(pair)assert(!read('experiment').rows[0].lag750.fill)
    if(stale)assert.equal(read('wallet').staleMarket,start)
    if(!pair){
      const w=read('wallet')
      assert.equal(w.cash+Object.values(w.positions).reduce((s,p)=>s+p.cost,0),4114000000)
      const events=fs.readFileSync(path.join(process.env.STATE_DIRECTORY,'journal.jsonl'),'utf8').trim().split('\n').map(s=>JSON.parse(s))
      if(stale){
        const rejected=events.filter(e=>e.type==='entry_skip'&&e.reason==='signal_age')
        assert.equal(rejected.length,1)
        assert(rejected[0].bookAgeMs>=700)
        assert(!events.some(e=>e.type==='virtual_attempt'))
      }
      const q=events.find(e=>e.type==='fill')
      if(q&&kind!=='0')assert(q.timing.decisionToEvaluationMs>=750)
      if(kind==='0')assert.equal(q.timing.decisionToEvaluationMs,0)
    }
    await startBot(kind,200)
    await impulse(200,-1)
    if(pair){
      // Keep both feeds alive without new impulses between the two probes.
      for(let sec=202;sec<227;sec++){
        const end=base+sec*1000
        await advance(end+10)
        quotes()
        spot.onmessage({data:JSON.stringify({E:clock,k:{x:true,s:'BTCUSDT',i:'1s',c:60000,t:end-1000,T:end-1}})})
      }
    }
    await impulse(230,1)
    if(pair){
      const skipped=fs.readFileSync(path.join(process.env.STATE_DIRECTORY,'skips.jsonl'),'utf8').trim().split('\n').map(s=>JSON.parse(s))
      for(const sec of [200,230])assert(skipped.some(s=>s.sec===sec&&s.reason==='single_entry'))
    }
    assert.equal(count(),stale?0:1,kind+' duplicate after restart')
    const status=read('status')
    assert.equal(status.entryPolicy,'one-entry-21.2')
    assert.equal(status.maxEntries,1)
    if(!pair)assert.equal(status.configuredEvaluationDelayMs,kind==='0'?0:750)
  }
  output('Paper entry cap, delayed book, timers, stale veto, restart and balance checked')
}finally{
  fs.rmSync(tmp,{recursive:true,force:true})
}
