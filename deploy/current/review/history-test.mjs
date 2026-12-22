// Offline, no external archives or services.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {deflateSync} from 'node:zlib'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
process.env.PULSE_WORK??=tmpdir()
const {firstAfter,takerRate}=await import('./validation-20261220/market-input.mjs')
const {parse}=await import('./validation-20261220/book.mjs')
assert.equal(takerRate(1795219199),.07)
assert.equal(takerRate(1795219200),.05)
assert.throws(()=>takerRate(1795219200000))
const quotes=[[1000,.4,1100],[1175,.3,1250],[2450,.3,2500]]
assert.equal(firstAfter(quotes,1175),quotes[1])
assert.equal(firstAfter(quotes,1176),null)
assert.equal(firstAfter(quotes,2451),null)
assert.equal(firstAfter([[1175,.4,1676]],1175),null)

// Price changed at 1180 ms, after decision (1000) and arrival (1175).
const body=Buffer.from(JSON.stringify([1795219200,0,1795219500000]))
const head=Buffer.alloc(12)
head.writeUInt32LE(body.length);head.writeUInt32LE(2,4);head.writeUInt32LE(2,8)
const snapshots=Buffer.alloc(44)
for(const [i,t] of [900,1180].entries()){
 snapshots.writeInt32LE(t,22*i);snapshots.writeInt32LE(t+20,22*i+4)
 snapshots.writeDoubleLE(i,22*i+14)
}
function ladder(p,q){
 const b=Buffer.alloc(32)
 b.writeUInt32LE(1,4);b.writeUInt32LE(2,8);b.writeUInt16LE(p,12);b.writeUInt16LE(q,14)
 b.writeDoubleLE(50,16);b.writeDoubleLE(25,24);return b
}
const folder=fs.mkdtempSync(join(tmpdir(),'pulse-history-')),file=join(folder,'window.binz')
try{
 fs.writeFileSync(file,deflateSync(Buffer.concat([head,body,snapshots,ladder(440,460),ladder(420,430)])))
 const m=parse(file),decision=m.reader(false),execution=m.reader(true)
 assert.deepEqual(decision(1000,0),[[.44,50]])
 assert.deepEqual(execution(1175,0,1000),[[.46,25]])
 assert.equal(execution.snapshot,1180)
 assert.equal(execution.proof,1200)
 assert.deepEqual(decision(1190,0),[[.44,50]])
 assert.deepEqual(execution(1180,1,1005),[[.57,25]])
 assert.equal(execution(1181,0,1006),undefined)
}finally{
 fs.unlinkSync(file);fs.rmdirSync(folder)
}
console.log('BTC 5m fee boundary, delay, depth, time of receipt and missing books verified')
