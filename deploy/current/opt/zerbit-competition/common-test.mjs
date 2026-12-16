// Exercise the actual local channel and independent SQLite projections. No market traffic.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {spawn} from 'node:child_process'
import {DatabaseSync} from 'node:sqlite'
import {once} from 'node:events'
import {setTimeout as sleep} from 'node:timers/promises'
import {feed} from './decision-feed.mjs'
import {routes,openingAt,variants,Reserves,signalId,isV3,project} from './common.mjs'
import {lags} from './shadow-rules.mjs'
import {scenarios,cross} from './competition.mjs'

const root=fs.mkdtempSync(path.join(os.tmpdir(),'paper-test-'))
const socket=process.platform==='win32'?'\\\\.\\pipe\\paper-test-'+process.pid:path.join(root,'paper.sock')
const start=1797354000,ledgers={},dbs={},children={},rows=[]
let revision=0,channel
const fill={cost:10.4,gross:10,fee:.4,price:.2,qty:50}
const old={start:start-300,condition:'old',side:1,leg:'big',trade:{fill}}
const spawnReader=name=>{
  const child=spawn(process.execPath,[fileURLToPath(new URL('./follow-ledger.mjs',import.meta.url)),name],{
    env:{...process.env,STATE_DIRECTORY:path.join(root,name),PAPER_CHANNEL:socket},stdio:['ignore','ignore','inherit']})
  children[name]=child
}
const read=name=>dbs[name].prepare('SELECT data FROM samples ORDER BY id').all().map(r=>JSON.parse(r.data))
async function waitFor(predicate){
  for(let i=0;i<240;i++){
    for(const [k,c] of Object.entries(children))if(c.exitCode!==null)throw Error('reader stopped '+k)
    if(predicate())return
    await sleep(50)
  }
  throw Error('paper sync timeout')
}
async function stop(k){
  const c=children[k]
  delete children[k]
  if(c.exitCode===null){const ended=once(c,'exit');c.kill();await ended}
}
try{
  for(const [name,m] of Object.entries(routes)){
    const dir=path.join(root,name)
    fs.mkdirSync(dir)
    const db=dbs[name]=new DatabaseSync(path.join(dir,'paper.sqlite'))
    // Readers can still be switching journal modes when the fixture polls.
    db.exec('PRAGMA busy_timeout=2000')
    db.exec('CREATE TABLE samples(id TEXT PRIMARY KEY,data TEXT);CREATE TABLE meta(id INTEGER PRIMARY KEY,data TEXT)')
    const meta={paper:true,version:isV3(m)?3:4,started:100,skips:{},faults:{}}
    ledgers[name]={meta,rows:name==='replica'?[old]:[]}
    db.prepare('INSERT INTO meta VALUES(1,?)').run(JSON.stringify(meta))
    if(name==='replica')db.prepare('INSERT INTO samples VALUES(?,?)').run('0',JSON.stringify(old))
  }
  const opening=openingAt(start,ledgers)
  assert.equal(opening.cash.replica,4103.6)
  const risk=new Reserves(opening,Object.keys(scenarios))
  function decision(model,leg,accounts,dollars){
    const order=dollars?{dollars,maxPrice:.05}:{shares:50,maxPrice:.46}
    const r={start,at:start*1000+11001,condition:'new',side:0,sec:11,model,leg,order,
      nex:{age:30,seq:123,epoch:"test"},initial:[[.2,50]],rate:.05,min:5,reserve:24,accounts,rev:++revision}
    r.commonId=signalId(r)
    assert(risk.canPlace(r))
    if(isV3(model))r.probes=Object.fromEntries(lags.filter(ms=>ms!==175).map(ms=>[ms,{fill}]))
    for(const key in scenarios)r[key]=cross(r,key,dollars?[[.03,250]]:[[.2,50]],0,r.at+scenarios[key].delay)
    if(dollars)r.gate=dollars===5?'pass':'below_edge'
    rows.push(r);risk.update(r)
    return r
  }
  const ordinary=decision('replica','big',['replica',...Object.keys(variants)])
  assert.equal(risk.balance.replica,4103.6-ordinary.control.fill.cost)
  assert.notEqual(ordinary.control.fill.qty,ordinary.thin.fill.qty)
  assert.throws(()=>project('replica',ordinary,old))
  for(const m of Object.values(routes))if(!['late','replica'].includes(m))decision(m,isV3(m)?'early':'big',[m])
  decision('extra','late',['late5','lateGravia5'],5)
  decision('extra','late',['late6'],6)
  channel=feed(rows,opening,socket,null)
  await once(channel.server,'listening')
  function flush(){
    channel.broadcast({time:Date.now(),paper:true,oracle:{}},revision,{candle:[],fast:[]})
  }
  flush()
  for(const name in routes)spawnReader(name)
  const caughtUp=()=>Object.values(dbs).every(db=>JSON.parse(db.prepare('SELECT data FROM meta').get().data).common?.after===revision)
  await waitFor(caughtUp)
  for(const [name,m] of Object.entries(routes)){
    const r=read(name).find(r=>r.model!=='extra'&&r.condition==='new'&&r.leg!=='late')
    assert.deepEqual(r[isV3(m)?175:'trade'],rows.find(source=>source.commonId===r.commonId).control)
    if(isV3(m))for(const lag of lags)assert(r[lag])
  }
  const extra=read('late').find(r=>r.leg==='late')
  assert(extra.plain5&&extra.gravia5&&extra.plain6&&!extra.gravia6)
  assert.equal(read('late').length,2)
  await stop('replica')
  risk.resolve('old',[0,1e6],123)
  risk.resolve('old',[0,1e6],123)
  ordinary.payouts=[1e6,0];ordinary.settledMs=456;ordinary.rev=++revision;risk.update(ordinary)
  assert(Math.abs(risk.balance.replica-(4103.6+100-ordinary.control.fill.cost))<1e-7)
  // Reconnect with a missed settlement and more than one page of decisions.
  for(let n=1;n<=110;n++){
    const r={...ordinary,start:start+n*300,rev:++revision,control:{reason:'watermark_timeout'}}
    r.commonId=signalId(r);rows.push(r)
  }
  flush();spawnReader('replica')
  await waitFor(caughtUp)
  flush()
  assert.equal(read('replica').length,112)
  assert.deepEqual(read('replica')[0],{...old,...opening.paid.old})
  assert.equal(read('replica')[1].settledMs,456)
  assert.equal(read('replica').at(-1).trade.reason,'watermark_timeout')
  assert.equal(read('late').length,112)
  console.log('11 ordinary accounts, independent balances, 5 execution scenarios, replay and settlement OK')
}finally{
  await Promise.all(Object.keys(children).map(stop))
  channel?.close()
  for(const db of Object.values(dbs))db.close()
  fs.rmSync(root,{recursive:true,force:true})
}
