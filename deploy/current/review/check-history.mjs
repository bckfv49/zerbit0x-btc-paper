import fs from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {stats} from '../opt/zerbit-competition/paired-core.mjs'
import {Settled,makeReplay} from '../opt/zerbit-competition/settled.mjs'
import {scenarios} from '../opt/zerbit-competition/competition.mjs'
import {walletTrade,Reserves,signalId} from '../opt/zerbit-competition/common.mjs'
import assert from 'node:assert/strict'
// Run against an offline copy. Reference calculations use the full records
// and are independent of the incremental window fold used by the paper engine.
const root=process.argv[2]
if(!root||root.startsWith('/var/lib'))throw Error('Use an offline snapshot')
function check(before,after,ctx){
  for(const field in before)assert(Math.abs(before[field]-after[field])<1e-6,
    ctx+' '+field+' expected '+before[field]+' got '+after[field])
}
function open(sub,file='paper'){
 const path=root+'/zerbit-'+sub+'/'
 const db=new DatabaseSync(path+file+'.sqlite',{readOnly:true})
 const state=JSON.parse(db.prepare('SELECT data FROM meta').get().data)
 const rows=Array.from(db.prepare('SELECT data FROM samples').iterate(),x=>JSON.parse(x.data)).sort((a,b)=>a.at-b.at)
 return {db,rows,state,status:JSON.parse(fs.readFileSync(path+'status.json','utf8'))}
}
const {db,rows,state,status}=open('competition')
const keys=Object.keys(scenarios)
const reserves=new Reserves(state.common,keys)
const fold=new Settled((r,add)=>{
 for(const m of r.accounts)for(const k of keys)add(m+'/'+k,r,walletTrade(r,m+'/'+k,r[k]))
})
const replay=makeReplay(db)
const active=fold.load(db,(r,id)=>{reserves.update(r);replay.note(r,id)})
const read=fold.snapshot(active)
assert.equal(rows.length,fold.count+active.length)
assert.equal(status.rows,rows.length)
let checks=0
for(const model in status.summary)for(const k of keys){
 const id=model+'/'+k
 const list=rows.filter(r=>r.accounts.includes(model)).map(r=>({...r,tr:walletTrade(r,id,r[k])}))
 const old=stats(list,'tr')
 check(old,read(id),id)
 check(old,status.summary[model][k],id)
 if(!list.some(r=>!r.tr||r.tr.resting))assert(Math.abs(old.available-reserves.balance[id])<1e-6,id)
 checks++
}
assert.equal(checks,55)
let restored=0
for(const model of ['replica','v3','v3Fast','replicaFast','v3Gravia','replicaGravia','extra']){
 let rev=0
 const expected=rows.filter(r=>r.commonId&&r.model===model).sort((a,b)=>a.rev-b.rev)
 for(;;){
   const next=replay.page(model,rev,Number.MAX_SAFE_INTEGER)
   if(!next.length)break
   for(const r of next){
     assert(r.rev>rev)
     assert.equal(r.commonId,signalId(r));assert.deepEqual(r,expected.shift())
     rev=r.rev;restored++
   }
 }
 assert(!expected.length)
}
db.close()
for(const [m,file] of [['replica-twap','confirmed'],['replica-twap','retry'],['down'],['vega-paper']]){
 const {rows,db,status}=open(m,file)
 const actual=file?status.models[file]:status
 assert.equal(rows.length,actual.rows)
 check(stats(rows,'trade'),actual.summary,m)
 db.close()
}
console.log('Verified',checks,'scenarios plus four stand-alone accounts,',restored,'replayed decisions;',rows.length,'rows,',active.length,'in active window')
