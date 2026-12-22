import fs from 'node:fs'
import {createHash} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {Ledger} from '../../opt/pulse-focus/ledger.mjs'
import {configs} from '../../opt/pulse-focus/rules.mjs'
import {loadTwap} from './replay.mjs'
import assert from 'node:assert/strict'
import {resolve} from 'node:path'
const dir=fileURLToPath(new URL('.',import.meta.url))
const output=resolve(process.env.PULSE_REPLAY_OUTPUT || dir+'results')+'/'
const days=JSON.parse(fs.readFileSync(dir+'audited.json')).days
const expected=JSON.parse(fs.readFileSync(dir+'audited-results.json'))
for(const d of days){
 const day=JSON.parse(fs.readFileSync(output+'day-'+d+'.json'))
 const oracle=loadTwap(d,d==='08-15'||d==='12-09'?null:'08-'+(+d.slice(-2)-1))
 const db=new Ledger(':memory:',{paper:true,version:1,start:day.eligible[0][0],after:0},oracle)
 let rev=0
 const rows=day.rows.map(r=>({...r,rev:++rev,condition:'0x'+createHash('sha256').update('fixture-'+r.start).digest('hex'),
  reserve:(r.order.dollars??23)*(1+r.rate)+.0001,commonId:'test-'+rev,payouts:r.winner?[0,1e6]:[1e6,0]}))
 for(const [id,[,,m]] of Object.entries(configs)){
  const batch=rows.filter(v=>v.model===m)
  if(batch.length){const pkt={rows:batch,after:rev,start:day.eligible[0][0]};db.mirror(id,pkt);db.mirror(id,pkt)}
  const out=db.state(id),test=expected.find(r=>r.group==='focus'&&r.model===id&&r.period===d)
  assert.ok(Math.abs(test.balance-out.balance)<.00001&&test.n===out.points.length&&test.attempts===out.attempts&&out.pending===0,id+' '+d+' '+out.balance+' '+test.balance)
 }
 db.close()
}
console.log('paper ledger parity',days.length*6)
