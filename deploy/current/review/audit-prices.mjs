import assert from 'node:assert/strict'
import {propose,takerEntry} from '../opt/pulse-traders/rules.mjs'
import {propose as lab} from '../opt/pulse-traders-lab/rules.mjs'
const now=100000
for(const tickSize of [.01,.001]){
 const m={start:0,end:300,period:300,rate:.05,tickSize,min:5}
 const x={sec:100,up:.8,mom:1}
 const pair=(price,ask)=>[{bid:price,ask},{bid:Math.round((1-ask)*1000)/1000,ask:Math.round((1-price)*1000)/1000}]
 const empty={qty:[0,0],basis:[0,0],spent:0}
 const orders=propose('rat',m,x,pair(.07,.08),empty,now)
 assert.deepEqual(orders.map(o=>o.px),[.07,.06,.04])
 assert.equal(propose('grid',m,x,pair(.1,.11),empty,now)[1].px,.08)
 assert.equal(propose('wex',{...m,period:900},x,pair(.07,.08),{...empty,qty:[10,0]},now)[0].px,.05)
 assert.equal(lab('turn',m,x,pair(.90,.91),{...empty,qty:[10,0]},now)[0].px,.89)
 assert.equal(takerEntry(m,x,pair(.07,.08),i=>i===0,.94).px,.09)
 assert.equal(takerEntry(m,x,pair(.07,.08),i=>i===0,.085).px,.08)
}
const m={start:0,period:300,rate:.05,tickSize:.001,min:5}
assert.deepEqual(propose('rat',m,{sec:100},[{bid:.071,ask:.072},{bid:.928,ask:.929}],{qty:[0,0]},now).map(o=>o.px),[.071,.061,.041])
console.log('PASS price grid and economic distances, both tick sizes')
