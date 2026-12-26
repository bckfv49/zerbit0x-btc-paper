import fs from 'node:fs'
import {join} from 'node:path'
import {gunzipSync,gzipSync} from 'node:zlib'
import assert from 'node:assert/strict'
import {replay} from './replay.mjs'
const folder=process.argv[2]
if(!folder)throw Error('Usage: node historical.mjs DATA_DIR')
const files=fs.readdirSync(folder)
const binary=name=>{
 const b=fs.readFileSync(join(folder,name))
 return new Float64Array(b.buffer,b.byteOffset,b.length/8)
}
const rows=name=>JSON.parse(gunzipSync(fs.readFileSync(join(folder,name))))
const tapes=new Map(),reports=new Map()
for(const name of files){
 if(name.endsWith('.tape')){
  const a=binary(name)
  assert.equal(a.length%7,0)
  tapes.set((a[0]-1)/86400,a)
 }
 if(name.endsWith('.oracle')){
  const a=binary(name)
  assert.equal(a.length%3,0)
  for(let i=0;i<a.length;i+=3){
   const t=a[i]/1000,rx=a[i+1],p=a[i+2]
   if(!reports.has(t)||rx<reports.get(t).rx)reports.set(t,{rx,p})
  }
 }
}
function sample(s,j){
 const k=Math.floor((s-1)/86400),a=tapes.get(k),i=(s-k*86400-1)*7
 return a?.[i]===s?a[i+j]:NaN
}
const feed={spot:s=>sample(s,1),flow:(s,k)=>sample(s,[2,3,5][k]),report:s=>reports.get(s)}
const fills=[],signals=[]
const old=f=>/^archive-08-(0[89]|1[0-3])\.gz$/.test(f)
for(const src of ['older','archive','signals']){
 const input=(src!=='signals'?files.filter(f=>/^archive-\d\d-\d\d\.gz$/.test(f)&&old(f)===(src==='older')).flatMap(rows)
  .filter(r=>src!=='older'||['replica','v3'].includes(r.model)):rows('signals.gz')).sort((a,b)=>a.at-b.at)
 const record=(r,k,s,result)=>{
  const f=result?.fill
  const ceiling=['original','skip60'].includes(k)?r.order.maxPrice:r.initial[0][0]
  // Old 46c orders could partially execute before their unfilled remainder expired.
  const partial=['original','skip60'].includes(k)&&result.until&&r.order.shares===50
  if(f)assert(f.price<=ceiling+1e-8&&f.cost>=f.fee&&f.qty>0&&(partial||f.qty>=r.min-1e-8))
  const pnl=f?f.qty*r.payouts[r.side]/1e6-f.cost:0
  fills.push([src,r.model,r.start,r.at,r.leg,r.side,k,s,+!!f,pnl,f?.fee??0,f?.cost??0,f?.price??0,f?.qty??0])
 }
 for(const r of input){
  assert(r.rate===.05&&r.min===5&&Number.isFinite(r.reserve))
  assert((r.order.shares===50||r.order.dollars===5)&&r.payouts?.length===2)
  if(src==='signals'){
   assert(!r.cashSkips?.length)
   record(r,'original',1,r.control)
   if(!(r.sec<60&&r.order.shares))record(r,'skip60',1,r.control)
  }
 }
 let frames=0
 // 8-13 August used a different settlement window. No 60-second projections.
 replay(input,src==='older'?{...feed,report:()=>null}:feed,(v,k,s,res,r)=>{
  record(r,k,s,res)
  if(src==='signals'&&s===1&&res.fill)assert(Math.abs(res.fill.cost-r.control.fill.cost)<.00005)
 },(v,mask,f)=>{
  frames+=+!!f
  signals.push([src,v.model,v.start,v.at,v.leg,v.side,v.sec,v.initial[0][0],v.refGap,f?.anchor,f?.basis,f?.prob,f?.normal,f?.plain,f?.vr,f?.cash,f?.um,f?.by,!!mask.withBook,!!mask.withPair,v.bid?.[0]?.[0],!!mask.flipAvailable])
 })
 console.log(src,input.length,frames)
}
for(const [name,out] of Object.entries({fills,signalsAudit:signals}))
 fs.writeFileSync(join(folder,name+'.json.gz'),gzipSync(JSON.stringify(out),{level:3}))
