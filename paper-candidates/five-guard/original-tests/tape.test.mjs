import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {setImmediate as next} from 'node:timers/promises'

const services=['pulse-ab','pulse-five','pulse-traders']
const file=name=>resolve(process.env.PULSE_TEST_ROOT,name+'.mjs')
const load=name=>import(pathToFileURL(file(name)))
const type=service=>load(service+(service==='pulse-five'?'/rules':'/tape'))
const start=1797991200,open=start*1000,end=open+210000
const feed='0x0002ee6757e8822c00d273bc340fc24c9cafe123a4ff2ea1dbdb31944bc7d95f'
const twap=(time,price=60000)=>JSON.stringify({event:'price',feed_id:feed,observed_at_ms:time,
  vpsMs:time+10,price,unused:'exclude-this-field'})+'\n'
const rest=(at=end,price=60000)=>[at-1000,0,0,0,String(price),0,at-1]
const ws=(at=end,price=60060,final=true)=>({data:JSON.stringify({k:{
  x:final,s:'BTCUSDT',i:'1s',T:at-1,t:at-1000,c:String(price)}})})
function sandbox(t){
  const dir=fs.mkdtempSync(join(tmpdir(),'pulse-tape-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  return dir
}
function harness(t){
  const state={now:end+20,rows:[rest()]}
  t.mock.method(Date,'now',()=>state.now)
  t.mock.method(globalThis,'fetch',async url=>({ok:true,
    json:async()=>url.endsWith('endTime='+(end-1))?state.rows:[]}))
  const old=globalThis.WebSocket
  globalThis.WebSocket=class{constructor(){state.socket=this}close(){}}
  t.after(()=>{globalThis.WebSocket=old})
  return state
}
function redirectOracle(t,path){
  for(const key of ['statSync','openSync']){
    const orig=fs[key]
    t.mock.method(fs,key,(arg,...args)=>orig(arg==='/opt/zerbit-competition/twap60.jsonl'?path:arg,...args))
  }
}
async function connect(service,h){
  const [{Tape},{candles}]=await Promise.all([type(service),load(service+'/inputs')])
  const tape=new Tape(),signals=[],faults=[]
  const spot=candles(tape,reason=>faults.push(reason),(time,at)=>signals.push([time,at]))
  h.now=end+20
  spot.tick(h.now)
  await next()
  assert.equal(tape.candles.get(end),60000)
  h.now=end+30
  h.socket.onmessage(ws(end,60090,false))
  assert.equal(tape.candles.get(end),60000)
  h.now=end+40
  h.socket.onmessage(ws())
  h.socket.onmessage(ws())
  h.socket.onmessage(ws(end,60080))
  assert.deepEqual(faults,[])
  spot.close()
  return {tape,signals}
}

test('B tape | read back REST, WS, repeated finals and TWAP timing in all four services',async t=>{
  const dir=sandbox(t),path=join(dir,'twap.jsonl')
  fs.writeFileSync(path,twap(end)+twap(end,60015))
  const old=process.env.PULSE_RECORD_DIR
  process.env.PULSE_RECORD_DIR=dir
  t.after(()=>{if(old==null)delete process.env.PULSE_RECORD_DIR;else process.env.PULSE_RECORD_DIR=old})
  const h=harness(t)
  redirectOracle(t,path)
  for(const service of services){
    const {tape}=await connect(service,h)
    const {Oracle}=await load(service+'/inputs')
    h.now=end+60
    new Oracle(path,tape).poll(end+50)
  }
  const g=await load('zerbit-competition/gravia-gate')
  h.now=end+20
  await g.warmGravia(h.now)
  h.now=end+40
  g.closeForGravia(end,60060,h.now)
  h.now=end+60
  g.health(end+50)
  assert.ok(fs.existsSync(file('zerbit-competition/recorder')),'B: missing REST, WS and TWAP recording')
  const {closeRecorder,verifyRecording}=await load('zerbit-competition/recorder')
  const status=await closeRecorder(),rows=[]
  assert.equal(status.error,null)
  assert.equal(verifyRecording(dir,status.runId,r=>rows.push(r)).lossless,true)
  for(const stream of [...services,'zerbit-competition']){
    const events=rows.filter(r=>r.stream===stream)
    const closes=events.filter(r=>r.kind==='candle')
    assert.deepEqual(closes.slice(0,2).map(({rx,data:d})=>[rx,d.appliedMs,d.source,d.endMs,d.close,d.accepted,d.version]),[
      [end+20,end+20,'rest',end,60000,true,1],[end+40,end+40,'ws',end,60060,true,2]
    ])
    if(stream!=='zerbit-competition')assert.deepEqual(closes.slice(2).map(r=>[r.data.close,r.data.accepted,r.data.version]),
      [[60060,false,2],[60080,false,2]])
    assert.deepEqual(events.filter(r=>r.kind==='twap').map(({rx,data:d})=>
      [rx,d.observedMs,d.price,d.vpsMs,d.pollMs,d.readMs,d.appliedMs,d.accepted,d.version]),[
      [end+60,end,60000,end+10,end+50,end+60,end+60,true,3],
      [end+60,end,60015,end+10,end+50,end+60,end+60,false,3]
    ])
  }
  assert.ok(!JSON.stringify(rows).includes('exclude-this-field'))
})

for(const service of services){
  test('C1 '+service+' | REST first, final WS replaces it once, later REST cannot roll it back',async t=>{
    const {tape,signals}=await connect(service,harness(t))
    assert.equal(tape.candles.get(end),60060,'early REST close survived final WS')
    assert.deepEqual(signals,service==='pulse-ab'?[[end,end+40]]:[])
    const version=tape.version
    assert.equal(tape.put(end,60100,end+80,'rest'),false)
    assert.equal(tape.candles.get(end),60060)
    assert.equal(tape.version,version)
  })

  test('C1 '+service+' | WS wins an in-flight REST race, duplicate final cannot renew freshness or signal twice',async t=>{
    const h=harness(t),{Tape}=await type(service),{candles}=await load(service+'/inputs')
    const tape=new Tape(),signals=[],faults=[]
    const spot=candles(tape,k=>faults.push(k),(time,at)=>signals.push([time,at]))
    t.after(()=>spot.close())
    spot.tick(h.now)
    h.socket.onmessage(ws())
    h.now=end+300
    h.socket.onmessage(ws())
    await next()
    assert.deepEqual(faults,[])
    assert.equal(tape.candles.get(end),60060)
    assert.deepEqual(signals,service==='pulse-ab'?[[end,end+20]]:[])
    assert.equal(spot.live(end+2320),true)
    assert.equal(spot.live(end+2321),false,'duplicate WS renewed freshness of an old close')
  })

  test('C2 '+service+' | late correction of an older second invalidates rolling volatility and changes only the next frame',async()=>{
    const {Tape}=await type(service)
    const {frame}=await load(service+'/rules')
    const tape=new Tape(),fresh=new Tape()
    const read=x=>service==='pulse-traders'?frame({start,end:start+300,period:300},x,end+50):x.frame(start,end+50)
    for(let i=0;i<=3900;i++){
      tape.put(end-1000*i,60000,end+5,'rest')
      fresh.put(end-1000*i,i===1?60060:60000,end+5,'ws')
    }
    for(const a of [tape,fresh]){
      a.oracle(open,60000,open+10)
      a.oracle(end,60000,end+10)
    }
    const before=read(tape),saved=structuredClone(before),prior=tape.volatility(end)
    assert.equal(before.avg,60000)
    assert.equal(prior.s60,0)
    assert.ok(prior.threshold)
    tape.put(end-1000,60060,end+50,'ws')
    const after=read(tape)
    assert.equal(tape.newest,end)
    assert.ok(tape.volatility(end).s60>0,'s60 still reflects provisional REST candle')
    assert.deepEqual(tape.volatility(end),fresh.volatility(end))
    assert.equal(after.avg,59999)
    assert.deepEqual(after,read(fresh))
    assert.deepEqual(before,saved)
  })

  test('C2 '+service+' | each accepted input changes version, duplicate or invalid input does not',async()=>{
    const {Tape}=await type(service),tape=new Tape()
    tape.put(end,60000,end+1,'rest')
    assert.equal(tape.version,1,'no version for accepted candle')
    tape.put(end,60000,end+1,'ws')
    assert.equal(tape.version,2)
    tape.put(end,60000,end+1,'ws')
    tape.put(end+1000,60002,end+1,'ws')
    tape.put(end-1000,0,end+1,'ws')
    tape.oracle(end,60002,end-1)
    assert.equal(tape.version,2)
    tape.oracle(end,60002,end+1)
    tape.oracle(end,60003,end+1)
    assert.equal(tape.version,3)
    assert.equal(tape.reports.get(end).p,60002)
    tape.trim(end+1000)
    assert.equal(tape.version,3)
    tape.trim(end+4501000)
    assert.ok(tape.version>3)
    assert.equal(tape.candles.size+tape.reports.size,0)
    assert.ok(tape.put(end,60001,end+4501001,'rest'))
    assert.ok(tape.put(end,60002,end+4501002,'ws'))
  })

  test('C2 '+service+' | trimming one required second evicts cached threshold without advancing newest',async()=>{
    const {Tape}=await type(service),tape=new Tape()
    for(let i=0;i<=3900;i++)tape.put(end-1000*i,60000,end)
    assert.ok(tape.volatility(end).threshold)
    tape.trim(end+601000)
    assert.equal(tape.candles.size,3900)
    assert.equal(tape.newest,end)
    assert.equal(tape.volatility(end).threshold,null,'stale threshold survived eviction of a required close')
    tape.put(end-3900000,60000,end+601000,'rest')
    assert.ok(tape.volatility(end).threshold)
  })

  test('B '+service+' | TWAP cannot be used before this consumer applies the line',async t=>{
    const {Tape}=await type(service),{Oracle}=await load(service+'/inputs')
    const tape=new Tape(),path=join(sandbox(t),'twap.jsonl')
    for(let i=0;i<=300;i++)tape.put(end-1000*i,60000,end+5)
    tape.oracle(open,60000,open+5)
    fs.writeFileSync(path,twap(end,60002))
    let ms=end+100
    t.mock.method(Date,'now',()=>ms++)
    new Oracle(path,tape).poll(end+80)
    const {frame}=await load(service+'/rules')
    const read=at=>service==='pulse-traders'?frame({start,end:start+300,period:300},tape,at):tape.frame(start,at)
    assert.equal(read(end+100).avg,undefined,'TWAP visible before poll completed')
    assert.equal(read(end+101).avg,60002)
  })
}

test('B Gravia | anchor invisible until the line is applied locally',async t=>{
  const path=join(sandbox(t),'twap.jsonl'),h=harness(t)
  fs.writeFileSync(path,twap(open))
  redirectOracle(t,path)
  const gate=await import(pathToFileURL(file('zerbit-competition/gravia-gate')).href+'?oracle')
  assert.equal(gate.health(h.now-1).anchorReady,false,'TWAP ready before local read')
  assert.equal(gate.health(h.now).anchorReady,true)
})

test('C1 Gravia | independent REST warmup then final WS close',async t=>{
  const path=join(sandbox(t),'twap.jsonl'),h=harness(t)
  fs.writeFileSync(path,twap(open)+twap(end))
  redirectOracle(t,path)
  const gate=await import(pathToFileURL(file('zerbit-competition/gravia-gate')).href+'?gravia')
  h.rows=Array.from({length:301},(_,i)=>rest(end-i*1000))
  await gate.warmGravia(h.now)
  gate.health(h.now)
  const before={start,at:h.now,side:0},fill={cost:.1,qty:1}
  assert.equal(gate.oracleDecision(before,fill),'pass')
  assert.equal(before.twap.spot,60000)
  h.now=end+40
  gate.closeForGravia(end,60060,h.now)
  const after={start,at:h.now,side:0}
  assert.equal(gate.oracleDecision(after,fill),'pass')
  assert.equal(after.twap.spot,60059,'Gravia ignored WS final')
  assert.equal(before.twap.spot,60000)
})
