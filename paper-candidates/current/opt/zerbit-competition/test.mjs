import assert from 'node:assert/strict'
import {cross,onPrint} from './competition.mjs'
let r={at:0,order:{shares:50,maxPrice:.46},leg:'big',rate:.05,min:5}
let t=cross(r,'half',[[.45,20],[.47,90]],60,175)
assert.equal(t.fill.qty,10)
let seen=new Set()
function trade(size,time,price=.46){
 return onPrint('half',t,{asset_id:'up',side:'SELL',price,size,timestamp:time},'up',seen)
}
trade(50,176)
assert.equal(t.ahead,10)
assert(!trade(50,176))
trade(15,200)
assert.equal(t.fill.qty,15)
assert(!trade(500,3175))
trade(100,300,.45)
assert.equal(t.fill.qty,50)
assert(Math.abs(t.fill.cost-23.02375)<1e-8)
r={...r,leg:'small',order:{dollars:5,maxPrice:.5}}
assert.equal(cross(r,'thin',[[.5,20]],0,175).reason,'cap_or_depth')
assert.equal(cross(r,'control',[[.5,20]],0,175).fill.qty,10)
assert(!cross(r,'half',[[.51,20]],0,175).fill)
assert.equal(cross(r,'queue',[[.4,5],[.5,12]],0,175).fill.qty,11)
assert(!cross(r,'queue',null,0,175).fill)
console.log('OK')

