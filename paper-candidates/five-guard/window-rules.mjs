// Compare the entire decision, including reasons and sizing near account boundaries.
const [oldRoot,newRoot]=process.argv.slice(2)
import {pathToFileURL} from 'node:url'
import {resolve} from 'node:path'
import assert from 'node:assert/strict'
const load=root=>import(pathToFileURL(resolve(root,'pulse-five/rules.mjs')))
const [a,b]=await Promise.all([load(oldRoot),load(newRoot)])
let n=0,orders=0
for(const start of [1797864900,1797865200,1797991200])
for(const id of ['fav','late','adaptive'])
for(const sec of [120,149.999,150,200,298,298.001])
for(const exact of [true,false])
for(const quiet of [true,false])
for(const count of [0,1])
for(const spent of [0,1,19.9999998,20,40,59.9999999,60])
for(const gap of [0,1499,1500,1501])
for(const waiting of [0,1]){
 const m={start,end:start+300,rate:.05,tickSize:.001,min:5}
 const at=Math.round((start+sec)*1000)
 const u={count,spent,last:at-gap,waiting}
 const f={exact,p:.9999,threshold:1,s300:quiet?.5:2}
 const q=id==='late'?.91:.60
 const books=[{ask:q,bid:q-.01},{bid:1-q,ask:1-q+.01}]
 const args=[id,f,books,m,at,u]
 const before=a.decision(...args),after=b.decision(...args)
 assert.deepEqual(after,before)
 if(before.order){orders++;assert.equal(b.windowHold(id,start,at,u),undefined)}
 n++
}
assert.ok(orders>0)
console.log(JSON.stringify({n,orders,identical:true}))
