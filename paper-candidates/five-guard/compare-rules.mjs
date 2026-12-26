// Differential test. Only inputs in this file are used. No sockets or ledgers.
import {pathToFileURL} from 'node:url'
import {resolve} from 'node:path'
import assert from 'node:assert/strict'
const [before,after]=process.argv.slice(2)
const load=async path=>Promise.all(['pulse-ab/rules','pulse-ab/tape','pulse-five/rules','pulse-traders/rules'].map(file=>import(pathToFileURL(resolve(path,file+'.mjs')))))
const old=await load(before),next=await load(after)
for(const [i,names] of [[0,['profiles','all']],[2,['delay','initial','takers','names','routes']],[3,['deposit','delay','cap','daily','specs']]]){
 for(const name of names)assert.deepEqual(old[i][name],next[i][name],name)
}
const summary={}
function same(key,a,b,active){
 assert.deepEqual(b,a,key)
 const r=summary[key]??={checked:0,proposed:0}
 r.checked++
 if(active(a))r.proposed++
}
const start=1797991200,used={spent:0,last:0,count:0,waiting:0},p={...used,qty:[0,0],basis:[0,0]}
const prices=[.195,.2,.23,.45,.46,.49,.5,.55,.64,.75,.80,.85,.9,.95,.985,.99,.995,.999]
for(const sec of [0,15,59,60,149,150,155,205,239,240,255,285,297,299.9,300,301,319,320,3500,86340]){
 const now=Math.round((start+sec)*1000)
 for(const price of prices)for(const step of [.001,.01])for(const count of [2,48,100]){
  const m={start,end:start+300,period:300,rate:.05,tickSize:step,min:5}
  const upMath=x=>+x.toFixed(5)
  const books=[{ask:price,bid:upMath(price-step)},{ask:upMath(1-price+step),bid:upMath(1-price)}]
  for(const z of books)z.SELL=new Map([[z.ask,count]])
  const levels=[[price,count]]
  for(const prob of [.001,.6,.98,.994,.995,.99999]){
   const f={sec,p:prob,up:prob,exact:true,K:60000,spot:60015,s300:.0001,threshold:.00005,final:0,z:2,accepting:true}
   const context={m,sec,frame:()=>f,gap:15}
   const test=(key,fn,active=x=>!!x?.order)=>same(key,fn(old),fn(next),active)
   for(const id of ['fav','adaptive'])test('AB '+id,mods=>mods[1].decision(id,f,books,m,now,used,150))
   test('Five late',mods=>mods[2].decision('late',f,books,m,now,used))
   for(const leg of ['early','late'])test('AB vgNear '+leg,mods=>mods[0].largeOrSmall(mods[0].profiles.vgNear,leg,0,[],4,.46,context,levels))
   for(const id of ['tick','tickFair','moment'])test('AB '+id,mods=>mods[0].momentum(mods[0].profiles[id],[],{sec,move:4},0,levels,context.frame,m))
   for(const period of [300,86400])test('Sharky '+period,mods=>mods[3].propose('shark',{...m,period},f,books,p,now,()=>{}),x=>x.length)
  }
 }
}
console.log(JSON.stringify({profileCheck:'equal',total:Object.values(summary).reduce((n,r)=>n+r.checked,0),summary},null,2))
