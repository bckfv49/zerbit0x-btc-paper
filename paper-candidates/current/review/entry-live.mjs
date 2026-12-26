// Drive the production decision loop with synthetic public feed events and a fake clock.
// SQLite lives only in a temporary directory. The test never contacts a market.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {openingAt,routes,isV3,project} from '../opt/zerbit-competition/common.mjs'
import {lags} from '../opt/zerbit-competition/shadow-rules.mjs'

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'common-engine-'))
const start=1797865200,base=start*1000,tokens=['1','2'],condition='0x'+'1'.repeat(64)
const main=async()=>{
  process.env.STATE_DIRECTORY=dir
  delete process.env.RUNTIME_DIRECTORY
  process.env.PAPER_CHANNEL=process.platform==='win32'?'\\\\.\\pipe\\engine-'+process.pid:path.join(dir,'engine.sock')
  let now=base,tick,market,spot,fast
  const jobs=new Set()
  Date.now=()=>now
  globalThis.setInterval=fn=>{tick=fn}
  globalThis.setTimeout=(fn,ms,...args)=>{
    const job={at:now+ms,run:()=>fn(...args)}
    jobs.add(job);return job
  }
  globalThis.clearTimeout=j=>jobs.delete(j)
  function advance(t){
    for(;;){
      const next=[...jobs].filter(j=>j.at<=t).sort((a,b)=>a.at-b.at)[0]
      if(!next)break
      jobs.delete(next);now=next.at;next.run()
    }
    now=t
  }
  globalThis.WebSocket=class{
    constructor(url){
      if(url.endsWith('kline_1s'))spot=this
      else if(url.endsWith('@trade'))fast=this
      else market=this
    }
    close(){}
    emit(x){this.onmessage({data:JSON.stringify(x)})}
  }
  globalThis.fetch=async url=>({ok:true,json:async()=>url.includes('/markets/'+condition)?
    {condition_id:condition,active:true,accepting_orders:true}:url.includes('resolutions')?
    {data:[{status:'resolved',condition_id:condition,payouts:[1e6,0]}]}:
    {markets:[{slug:'btc-updown-5m-'+start,conditionId:condition,acceptingOrders:true,
      positionIds:tokens,outcomes:'["Up","Down"]',feeSchedule:{rate:.05,exponent:1},orderMinSize:5}]}})
  const seed=Object.fromEntries(Object.entries(routes).map(([name,m])=>[name,
    {meta:{paper:true,started:100,version:isV3(m)?3:4},rows:[]}]))
  fs.writeFileSync(dir+'/common-opening.json',JSON.stringify(openingAt(start,seed)))
  // No real oracle records in the fixture.
  const stat=fs.statSync
  fs.statSync=(file,...args)=>{
    if(String(file).endsWith('/twap60.jsonl'))throw Error('no external input')
    return stat(file,...args)
  }
  if(process.argv[2]==='--recover'){
    now=base+300001
    for(const name of ['paper.sqlite','paper.sqlite-wal']){
      const src=path.join(process.argv[3],name)
      if(fs.existsSync(src))fs.copyFileSync(src,path.join(dir,name))
    }
  }
  await import('../opt/zerbit-competition/live.mjs')
  await new Promise(r=>setImmediate(r))
  tick()
  const db=new DatabaseSync(dir+'/paper.sqlite',{readOnly:true})
  const load=()=>db.prepare('SELECT data FROM samples').all().map(r=>JSON.parse(r.data))
  databases.push(db)
  if(process.argv[2]==='--recover'){
    const rows=load()
    assert.equal(rows.length,4)
    for(const row of rows){
      assert.deepEqual(row.payouts,[1e6,0])
      assert.equal(row.control.fill.qty,50)
    }
    const before=JSON.stringify(rows)
    advance(now+21000);tick()
    await new Promise(r=>setImmediate(r))
    assert.equal(JSON.stringify(load()),before)
    return
  }
  let seq=0,id=0
  function snapshot(){
    ++seq
    market.emit(tokens.map((token,i)=>({event_type:'book',market:condition,epoch:'test',seq,
      timestamp:now,asset_id:token,bids:[{price:i?.70:.29,size:500}],asks:[{price:i?.71:.30,size:process.argv[2]==='--thin'?70:120}]})))
  }
  function delta(){
    seq++
    market.emit({event_type:'price_change',market:condition,timestamp:now,price_changes:tokens.map((asset_id,i)=>({
      asset_id,epoch:'test',seq,price:i?.70:.30,side:i?'BUY':'SELL',size:500
    }))})
  }
  function tradeMark(){market.emit({event_type:'last_trade_price',timestamp:now,market:condition})}
  for(let sec=0;sec<=70;sec++){
    advance(base+sec*1000+10);snapshot()
    if(sec%10===8){tick();await new Promise(r=>setImmediate(r))}
    const p=sec===70?60030:60000
    spot.emit({k:{x:true,s:'BTCUSDT',i:'1s',T:base+sec*1000-1,t:base+(sec-1)*1000,c:p}})
    fast.emit({e:'trade',s:'BTCUSDT',t:++id,T:now-5,p})
  }
  const entry=now
  assert.equal(load().length,4)
  advance(entry+120);snapshot()
  advance(entry+180);tradeMark();assert(!load()[0].control);delta()
  advance(entry+290);snapshot()
  advance(entry+351);tradeMark();delta()

  for(const row of load()){
    if(process.argv[2]==='--thin'){assert.equal(row.control.reason,'cap_or_depth');assert(!row.control.fill);assert.equal(row.queue.fill.qty,50);continue}
    assert.equal(row.entryRisk.ceiling,.30)
    assert.equal(row.entryRisk.reason,undefined)
    assert.deepEqual(row.accounts,[row.model])
    assert.equal(row.control.fill.qty,50)
    assert.equal(row.queue.fill.qty,50)
    for(const k of ['thin','half','slowHalf']){
      assert(!row[k].resting)
      if(row[k].fill)assert.equal(row[k].fill.qty,50)
    }
  }
  if(process.argv[2]==='--thin'){assert.equal(load().length,4);return}
  advance(entry+6000)
  const events=load()
  assert.deepEqual(new Set(events.map(r=>r.model)),new Set(['replica','replicaFast','v3','v3Fast']))
  for(const r of events){
    assert(r.commonId)
    const main=project(r.model,r)
    assert.deepEqual(main[isV3(r.model)?175:'trade'],r.control)
    assert.equal(r.control.fill.qty,50)
    assert.equal(r.control.observedAt,entry+180)
    assert.equal(r.control.at,entry+175)
    assert.equal(r.slowHalf.at,entry+350)
    if(isV3(r.model)){
      for(const ms of [...lags,125,350])assert(main[ms])
      assert.deepEqual(r.probes['0'],{reason:'retired'})
      assert.equal(main[125].observedAt,entry+180)
      assert.equal(main[350].observedAt,entry+351)
      assert.deepEqual(main[350].fill,main[175].fill)
      assert.equal(main[50].reason,'snapshot_jump')
    }
  }
  if(process.argv[2]==='--fault'){
    // Force failure AFTER overwriting the first live row. ROLLBACK ends the
    // transaction inside SQLite, whereas ABORT leaves it to the caller.
    const action=process.argv[3]
    assert(['ROLLBACK','ABORT'].includes(action))
    databases[0].exec(`CREATE TEMP TRIGGER fail_payout BEFORE INSERT ON samples
      WHEN json_extract(new.data,'$.payouts') IS NOT NULL AND
        EXISTS(SELECT 1 FROM samples WHERE json_extract(data,'$.payouts') IS NOT NULL)
      BEGIN SELECT RAISE(${action},'payout failure'); END`)
  }
  advance(base+300001)
  tick()
  await new Promise(r=>setImmediate(r))
  assert(load().every(r=>r.payouts?.[0]===1e6))
  db.close()
  // The production process owns an open database. Close it before deleting the fixture.
  for(const db of databases)if(db.isOpen)db.close()
}
const databases=[]
const exec=DatabaseSync.prototype.exec
DatabaseSync.prototype.exec=function(...args){
  if(!databases.includes(this))databases.push(this)
  return exec.apply(this,args)
}
let code=0
try{await main();console.log('Entry 21.1 live controls match, no more Late trades')}
catch(error){console.error(error);code=1}
finally{
  for(const db of databases)if(db.isOpen)db.close()
  fs.rmSync(dir,{recursive:true,force:true})
}
process.exit(code)
