import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {Ledger} from './ledger.mjs'
import {verdict} from './rules.mjs'
import {Oracle} from './oracle.mjs'
const t=1797356100
const config={paper:true,start:t,after:0,version:1}
function row(x={}){
 const at=(t+60)*1000+135
 return {commonId:'one',start:t,at,sec:60,leg:'big',side:0,order:{shares:50,maxPrice:.46},reserve:24.1501,
 condition:'0x'+'b'.repeat(64),rate:.05,initial:[[.30,64]],model:'replica',...x}
}
function mirror(db,x={},rev=1,id='rep'){
 db.mirror(id,{after:rev,start:t-300,rows:[row({...x,rev})]})
}
function fill(q=50){const at=row().at+175;return {at,observedAt:at+22,resting:q<50,fill:{qty:q,cost:.3105*q,fee:.0105*q,gross:.3*q}}}
const pay={payouts:[1000000,0],settledMs:(t+320)*1000}
test('uses signal time, best ask and primary leg, never a later fill price',()=>{
 const v=x=>verdict('rep',row(x)).skip
 assert.equal(v({sec:59.999}), 'early');assert.equal(v({sec:60}),undefined)
 assert.equal(v({sec:149.999}),undefined);assert.equal(v({sec:150}),'late')
 assert.equal(v({initial:[[.1,100]],control:fill(),...pay}),'low')
 assert.equal(v({initial:[[.11,100]]}),undefined)
 assert.equal(v({leg:'small'}),'secondary');assert.equal(v({initial:[]}), 'invalid')
 for(const id of ['v3','v3Fast','v3G'])assert.deepEqual(verdict(id,row({model:id==='v3G'?'v3Gravia':id,leg:'early'})),{})
 assert.deepEqual(verdict('repFast',row({model:'replicaFast'})),{})
})
test('no prior markets, retries or duplicate settlements; preserve partial holds',()=>{
 const db=new Ledger(':memory:',config)
 mirror(db,{start:t-300});assert.equal(db.state('rep').attempts,0)
 mirror(db,{},2);assert.equal(db.state('rep').available,4089.8499)
 mirror(db,{control:fill(20)},3);assert.equal(db.state('rep').open,6.21)
 mirror(db,{control:fill()},4);assert.equal(db.state('rep').available,4098.475)
 mirror(db,{control:fill(),...pay},5);mirror(db,{control:fill(),...pay},5);mirror(db,{control:fill(),...pay},6)
 mirror(db,{control:fill(),commonId:'two',...pay},7)
 const a=db.state('rep')
 assert.deepEqual(a.points,[[t+300,34.475,1]])
 assert.equal(a.available,a.balance);assert.equal(a.skips.duplicate,1)
 assert.equal(db.state('v3').balance,4114)
 db.close()
})
test('fill and decision persist after disconnect and restart',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'focus-test-'))
 const file=path.join(dir,'paper.sqlite')
 let db=new Ledger(file,config)
 mirror(db,{control:fill()});db.close()
 db=new Ledger(file,config);assert.equal(db.after('rep'),1)
 assert.equal(db.state('rep').pending,1);mirror(db,{control:fill(),...pay},2)
 assert.equal(db.state('rep').balance,4148.475)
 db.close();for(const n of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,n));fs.rmdirSync(dir)
})
test('rollback on wrong clock, market, size or premature resolution',()=>{
 const db=new Ledger(':memory:',config)
 for(const x of [{control:{...fill(),at:0}},{control:fill(51)},{control:fill(),...pay,settledMs:t*1000},{model:'v3'}]){
  assert.throws(()=>mirror(db,x));assert.equal(db.after('rep'),0);assert.equal(db.state('rep').balance,4114)
 }
 mirror(db,{control:{reason:'restart'}});assert.equal(db.state('rep').open,0);db.close()
})
test('oracle matches receipt timeline, full 50-share depth, never backfills an excluded order',()=>{
 const z=new Map()
 for(let s=-7200;s<=60;s++)z.set(t*1000+s*1000,{rx:(t+s)*1000,p:46000+3*Math.sin(s/140)})
 z.get((t+60)*1000).p=46000
 const a=verdict('repG',row({initial:[[.3,25],[.4,25]]}),z)
 assert.ok(Math.abs(a.diag.cost-.36125)<.000001)
 assert.equal(a.skip,undefined)
 assert.equal(verdict('repG',row({initial:[[.3,25],[.48,25]]}),z).skip,'thin')
 z.get(t*1000).rx=row().at+1
 assert.equal(verdict('repG',row(),z).skip,'oracle')
 const db=new Ledger(':memory:',config,z);mirror(db,{},1,'repG');z.get(t*1000).rx=t*1000
 mirror(db,{control:fill(),...pay},2,'repG')
 assert.equal(db.state('repG').attempts,0);assert.equal(db.state('repG').balance,4114);db.close()
})
test('oracle split lines, unrelated price sources and stale observations',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'focus-input-')),file=path.join(dir,'prices')
 const book=new Oracle(file),line=JSON.stringify({event:'price',feed_id:'0x0002ee6757e8822c00d273bc340fc24c9cafe123a4ff2ea1dbdb31944bc7d95f',observed_at_ms:t*1000,vpsMs:t*1000+500,price:'46000'})
 fs.writeFileSync(file,line.slice(0,20));book.poll(t*1000+600);assert.equal(book.reports.size,0)
 fs.appendFileSync(file,line.slice(20)+'\n');book.poll(t*1000+600);assert.equal(book.reports.size,1)
 fs.writeFileSync(file,'{}\n');book.poll(t*1000+800);assert.equal(book.reports.size,0)
 fs.unlinkSync(file);fs.rmdirSync(dir)
})

