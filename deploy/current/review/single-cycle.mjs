import assert from 'node:assert/strict'
import {propose} from '../opt/pulse-traders/rules.mjs'
import {tick,printFill,initial,check,resolve} from '../opt/pulse-traders/engine.mjs'

const start=1797844200
const meta={slug:'btc-updown-5m-'+start,condition:'single',start,end:start+300,period:300,rate:.05,tickSize:.01,min:5}
const book=(u,d)=>({cursors:[{seq:5},{seq:5}],books:[u,d].map(bid=>({bid,ask:bid+.01,BUY:new Map([[bid,5]]),SELL:new Map([[bid+.01,20]])}))})
const plan=(id,qty,basis,u,d,up=.9,ts=start,spent=10)=>propose(id,{...meta,start:ts,end:ts+300},{sec:65,up},book(u,d).books,{spent,qty,basis},(ts+65)*1000)
assert.equal(plan('purple',[15,0],[10.5,0],.38,.61).length,0,'must not lock 70+61 cents')
assert.equal(plan('purple',[15,0],[10.5,0],.68,.31).length,0,'no pyramiding')
assert.equal(plan('purple',[0,0],[0,0],.65,.34).length,0,'no reopening')
assert.equal(plan('purple',[15,0],[14.25,0],.87,.12).length,0,'expensive hedge')
assert.equal(plan('purple',[0,10],[0,9.5],.04,.95)[0].px,.04,'safe reverse')
assert.equal(plan('purple',[0,0],[0,0],.65,.34,.9,start,0)[0].qty,15)
assert.equal(plan('dust',[0,0],[0,0],.61,.38).length,0,'merged')
assert.equal(plan('dust',[15,0],[6.3,0],.61,.38).length,0,'no add')
const hedge=plan('dust',[6,0],[2.52,0],.36,.63)
assert(hedge.length===1&&hedge[0].qty===6&&hedge[0].px<=.57&&hedge[0].side===1)
assert.equal(plan('dust',[3,0],[1.26,0],.36,.63).length,0)
assert.equal(plan('purple',[15,0],[10.5,0],.38,.61,.9,start-300)[0].why,'favorite')
assert.equal(plan('dust',[0,0],[0,0],.61,.38,.9,start-300)[0].why,'middle')
for(const id of ['dust','purple']){
 const a=initial(),t=(start+25)*1000,rec=()=>{}
 const bid=id==='dust'?.42:.7
 function act(ms,u,d){tick(a,id,meta,{sec:25+ms/1000,up:.9},book(u,d),t+ms,rec);check(a,id)}
 function fill(ms,i,price){assert(printFill(a,id,meta,{ms:t+ms,i,price,q:30,uid:String(ms)},t+ms,rec));check(a,id)}
 act(0,bid,.99-bid);act(175,bid,.99-bid);fill(200,0,bid)
 const p=a.markets[meta.slug]
 assert.equal(p.qty[0],15)
 act(20000,.33,.66)
 if(id==='purple'){assert.equal(p.orders.length,0);act(30000,.89,.10);act(30175,.89,.10);fill(30200,1,.10);assert.equal(p.qty[0],10)}
 else{act(20175,.33,.66);fill(20200,1,.56);assert.equal(p.qty[0],5)}
 act(50000,.65,.34)
 assert.equal(p.orders.length,0)
 assert.equal(p.net+p.qty[1],resolve(a,meta.slug,1,(start+302)*1000,rec)[1])
}
console.log('PASS single cycle, new window, partial, reverse, post-merge and settlement')
