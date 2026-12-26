import fs from 'node:fs'
import {inflateSync,gunzipSync,createInflateRaw,createGunzip} from 'node:zlib'
import assert from 'node:assert/strict'
import {ARCHIVE,lastIndex,takerRate,firstAfter} from './market-input.mjs'
export async function scan(stream,cb){
 let carry=''
 for await(const buf of stream){
  let s=carry+buf.toString('utf8'),b=0,j
  while((j=s.indexOf('\n',b))>=0){
    if(j>b)cb(s.slice(b,j))
    b=j+1
  }
  carry=s.slice(b)
 }
 if(carry)cb(carry)
}
export function unzip(file){
 const h=Buffer.alloc(30),fd=fs.openSync(file,'r')
 fs.readSync(fd,h,0,30,0);fs.closeSync(fd)
 assert.equal(h.readUInt16LE(8),8)
 const pos=30+h.readUInt16LE(26)+h.readUInt16LE(28)
 return fs.createReadStream(file,{start:pos}).pipe(createInflateRaw({chunkSize:131072}))
}

export function parse(file){
 const b=inflateSync(fs.readFileSync(file))
 const size=b.readUInt32LE(0),snap=b.readUInt32LE(4),rows=b.readUInt32LE(8),head=12+size
 const [start,winner,settledMs]=JSON.parse(b.subarray(12,head))
 const cuts=[]
 let pos=head+22*rows
 for(let side=0;side<2;side++){
  const n=b.readUInt32LE(pos+snap*4),prices=pos+4*(snap+1),qty=prices+n*2
  cuts.push({index:pos,prices,qty});pos=qty+n*8
 }
 assert.equal(pos,b.length)
 function reader(){
  let cursor=head,stop=head+22*rows,prev=-Infinity,rt=-Infinity,ask=1000,bid=0,ok=false,ready=false
  const sides=[new Float64Array(1001),new Float64Array(1001)]
  function read(){
   const p=b.readInt16LE(cursor+8),q=b.readDoubleLE(cursor+14)
   prev=b.readInt32LE(cursor);rt=b.readInt32LE(cursor+4)
   if(p===0){
    ask=1000;bid=0
    for(let i=0;i<2;i++){
     const {index,prices,qty}=cuts[i],ptr=index+q*4
     sides[i].fill(0)
     for(let j=b.readUInt32LE(ptr),n=b.readUInt32LE(ptr+4);j<n;j++){
      const price=b.readUInt16LE(prices+j*2),sz=b.readDoubleLE(qty+j*8)
      if(sz>0&&price>0&&price<1000){
       sides[i][price]=sz
       if(i)bid=Math.max(bid,price);else ask=Math.min(ask,price)
      }
     }
    }
    ready=true;ok=true
   }else if(ready){
    if(p<0){
     sides[1][-p]=q
     if(q>0)bid=Math.max(bid,-p)
     else if(-p===bid)while(bid>0&&sides[1][bid]<=0)bid--
    }else{
     sides[0][p]=q
     if(q>0)ask=Math.min(ask,p)
     else if(p===ask)while(ask<1000&&sides[0][ask]<=0)ask++
    }
    ok=(ask===b.readInt16LE(cursor+10)&&bid===b.readInt16LE(cursor+12))
   }
   cursor+=22
  }
  let last=-Infinity
  return function levels(t,side,from){
   assert.ok(t>=last)
   last=t
   const exec=from!==undefined
   if(exec){
    // Separate cursor. Read the first exchange event at/after arrival and
    // finish that timestamp as one batch. Never skip an invalid execution.
    while(cursor<stop&&prev<t)read()
    while(cursor<stop&&b.readInt32LE(cursor)===prev)read()
    if(prev<t||prev<=from||prev>=300000||rt<prev||rt>t+500)return
    levels.proof=rt
    levels.snapshot=prev
    levels.ahead=sides[1-side][side?540:460]
   }else{
    while(cursor<stop&&b.readInt32LE(cursor+4)<=t)read()
    if(t-prev>500||prev>t)return
   }
   if(!ok||bid<=0||ask>=1000||bid>=ask||t>=300000)return
   const a=[];let cnt=0,usd=0
   for(let p=side?1000-bid:ask;p<1000;p++){
    const q=sides[side][side?1000-p:p]
    if(q>0){a.push([p/1000,q]);cnt+=q;usd+=q*p/1000;if(cnt>=50&&usd>=5)break}
   }
   return a
  }
 }
 return {start,winner,settledMs,reader}
}
export async function december(){
 const sales=new Map(),base=ARCHIVE+'/dec09/'
 await scan(fs.createReadStream(base+'BTC-5m-last_trade_price-2026-12-09.jsonl.gz').pipe(createGunzip()),line=>{
  const r=JSON.parse(line),a=r.payload,s=+r.slug.split('-').at(-1)
  if(!['SELL','BUY'].includes(a.side)||!(+a.price>0&&+a.price<1&&+a.size>0))return
  if((a.side==='BUY'?Math.round((1-a.price)*1e6)/1e6:+a.price)>.46)return
  if(!sales.has(s))sales.set(s,[])
  sales.get(s).push([r.event_ts_ms,r.asset_id,+a.price,+a.size,a.side])
 })
 return s=>{
  const d=JSON.parse(gunzipSync(fs.readFileSync(base+'unthinned/'+s+'.gz'))),m=d.m
  assert.ok(m.start===s&&m.feeExponent===1&&m.minShares===5)
  function reader(exec){
   const b=d.book.map(q=>exec?q.map(([rx,bid,_,a,t])=>[t,bid,rx,a,t]).sort((a,b)=>a[0]-b[0]):q)
   const top=d.tops.map(q=>exec?q.map(([rx,bid,a,t])=>[t,bid,a,t]).sort((a,b)=>a[0]-b[0]):q)
   return function levels(t,side,from){
    const pair=[]
    let proof=0
    for(const i of [0,1]){
     const q=b[i],row=exec?firstAfter(q,t):q[lastIndex(q,t)]
     if(!row||!(row[1]>0&&row[3]?.length&&row[1]<row[3][0][0])||t-row[4]>500)return
     if(exec){
      if(row[4]<=from)return
      proof=Math.max(proof,row[2])
     }else if(row[4]>t)return
     const v=top[i][lastIndex(top[i],exec?row[4]:t)]
     if(v&&v[0]>row[0]&&v[3]>=row[4]&&(row[1]!==v[1]||row[3][0][0]!==v[2]))return
     pair.push(row)
    }
    for(const i of [0,1])if(Math.abs(pair[i][1]+pair[1-i][3][0][0]-1)>1e-7)return
    if(exec){
     levels.proof=proof
     levels.snapshot=pair[side][4]
     const bids=pair[1-side][3]
     // Truncated depth may not reach 46c. In this case only a strict
     // trade-through can prove a fill, never an at-price trade.
     levels.ahead=bids.at(-1)[0]>=.54?(bids.find(([p])=>p===.54)?.[1]??0):null
    }
    return pair[side][3]
   }
  }
  return {...m,fee:takerRate(s),reader,prints:(sales.get(s)||[]).map(([t,id,p,q,side])=>[t,m.tokens.indexOf(id)===0?'yes':m.tokens.indexOf(id)===1?'no':'bad',p,q,side]).sort((a,b)=>a[0]-b[0])}
 }
}
