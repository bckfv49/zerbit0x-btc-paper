// Use a disposable directory and only the offline feed in entry-live.
import {settleMarkets} from '../opt/zerbit-competition/settlement.mjs'
import {payout} from '../opt/zerbit-competition/paired-core.mjs'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {DatabaseSync} from 'node:sqlite'

for(const action of ['ROLLBACK','ABORT']){
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'pulse-rollback-'))
  try{
    const child=spawnSync(process.execPath,[fileURLToPath(new URL('./entry-live.mjs',import.meta.url)),'--fault',action],
      {env:{...process.env,TMPDIR:tmp,TEMP:tmp,TMP:tmp},encoding:'utf8',timeout:12000})
    assert.equal(child.status,74,action+' '+child.stderr.slice(-600))
    assert.match(child.stderr,/settlement_fatal/)
    assert.doesNotMatch(child.stderr,/UnhandledPromiseRejection/)
    const [dir]=fs.readdirSync(tmp).filter(n=>n.startsWith('common-engine-'))
    const db=new DatabaseSync(path.join(tmp,dir,'paper.sqlite'),{readOnly:true})
    try{
      const events=db.prepare('SELECT data FROM samples').all().map(row=>JSON.parse(row.data))
      assert.equal(events.length,4)
      assert(events.every(row=>!row.payouts && row.control.fill.qty===50))
      assert.equal(db.prepare('pragma integrity_check').get().integrity_check,'ok')
    }finally{db.close()}
    const recovery=spawnSync(process.execPath,[fileURLToPath(new URL('./entry-live.mjs',import.meta.url)),
      '--recover',path.join(tmp,dir)],{encoding:'utf8',timeout:12000})
    assert.equal(recovery.status,0,recovery.stderr)
  }finally{fs.rmSync(tmp,{recursive:true,force:true})}
}
console.log('PASS settlement rollback, restart from disk and no double settlement')

// SQLite can automatically end a transaction on SQLITE_FULL, even without
// a trigger. Only a failed HTTP lookup is safe to retry on the same state.
const db=new DatabaseSync(':memory:')
try{
  db.exec('PRAGMA page_size=512; CREATE TABLE samples(id TEXT PRIMARY KEY, data TEXT); PRAGMA max_page_count=3')
  const insert=db.prepare('INSERT OR REPLACE INTO samples VALUES(?,?)')
  const id='0x'+'1'.repeat(64),other='0x'+'2'.repeat(64)
  const result={condition_id:id,status:'resolved',payouts:[0,1e6]}
  let faults=0,applied=0,saved=0
  const args={db,ids:[id],rows:[{start:300,condition:id}],state:{},now:()=>670000,
    fault:reason=>{assert.equal(reason,'settlement');faults++},payout,
    json:async()=>{throw Error('offline')},
    apply(){applied++;insert.run(id,'x'.repeat(5000))},
    save(){saved++}}
  await settleMarkets(args)
  await settleMarkets({...args,json:async()=>({data:null})})
  assert.deepEqual([faults,applied,saved],[2,0,0])
  await assert.rejects(settleMarkets({...args,json:async()=>({data:[result]})}),e=>e.errcode===13)
  assert.equal(db.isTransaction,false)
  assert.equal(db.prepare('SELECT count(*) n FROM samples').get().n,0)
  assert.deepEqual([faults,applied,saved],[2,1,0])
  const pending={[id]:{start:300}}
  await settleMarkets({...args,rows:[],pending,json:async url=>{
    if(url.endsWith(id))return {data:[{...result,payouts:null}]}
    if(url.endsWith('-0'))return {markets:[{slug:'btc-updown-5m-0',conditionId:other}]}
    assert(url.endsWith(id+','+other))
    return {data:[{...result,condition_id:other},result,result]}
  },apply(rows,key,p,ms){
    assert.deepEqual([rows,key,p,ms],[[],id,[0,1e6],670000])
    delete pending[key]
  }})
  assert.deepEqual([faults,saved,args.state.groupChecks],[2,1,1])
}finally{db.close()}
console.log('PASS SQLITE_FULL, lookup retries and pending claims')

// A slow log target must not block other events, reorder rows or create
// unbounded work. An I/O error is counted separately from ledger faults.
import {timingLog} from '../opt/zerbit-competition/timing.mjs'
let release
const writes=[],errors=[]
const log=timingLog('timing.csv',e=>errors.push(e),async (file,text)=>{
  writes.push(text)
  if(writes.length===1)await new Promise(r=>{release=r})
  if(writes.length===2)throw Error('disk')
})
for(let i=0;i<122;i++)log.add([i,'',1])
assert.deepEqual(writes,['0,,1\n'])
release()
await log.flush()
assert.equal(writes[1],Array.from({length:120},(_,i)=>(i+1)+',,1\n').join(''))
assert.deepEqual(errors,['timing_backlog','timing_io'])
log.add([122,'',1])
await log.flush()
assert.equal(writes[2],'122,,1\n')
console.log('PASS ordered bounded timing log and recovery')
