import test from 'node:test'
import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
const {propose}=await import(pathToFileURL(resolve(process.env.PULSE_TEST_ROOT,'pulse-traders/rules.mjs')))
const start=1797991200
function run({sec=290,period=300,up=.99999,accepting=true,z=2,ask=.99,bid=.989,n=40,spent=0,final=0}={}){
 const b=[{ask,bid,SELL:new Map([[ask,n]])},{ask:1-bid,bid:1-ask,SELL:new Map([[1-bid,n]])}]
 const why=[]
 const orders=propose('shark',{period,start,min:5,tickSize:.001,rate:.05},{sec,accepting,z,final,up},b,{spent,qty:[0,0],basis:[0,0]},
  start*1000+Math.round(sec*1000),reason=>why.push(reason))
 return {why,orders}
}
for(const [name,input] of [['window',{sec:284}],['acceptance',{accepting:false}],['spent',{spent:5}],
 ['probability',{up:.99}],['price_band',{ask:.96}],['edge',{up:.995,ask:.995}],
 ['thin',{n:0}],['deadline',{sec:299.9}],['close_twap',{sec:301,final:null}],
 ['distance',{period:86400,z:1.8}],['day_edge',{period:86400,up:.990}]]){
 test('B Sharky | explicit reason '+name,()=>{
  const {why,orders}=run(input)
  assert.deepEqual(orders,[])
  assert.deepEqual(why,[name])
 })
}
test('B Sharky | three accepted branches keep price and size, close is a diagnostic proposal',()=>{
 for(const [input,leg,px] of [[{},'final_window',.99],[{sec:302},'close_twap',.99],[{period:86400},'day_far',.989]]){
  const {why,orders}=run(input)
  assert.equal(orders.length,1)
  assert.equal(orders[0].why,leg)
  assert.equal(orders[0].px,px)
  assert.equal(orders[0].qty,10)
  assert.deepEqual(why,[])
 }
})
