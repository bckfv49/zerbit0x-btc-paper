// Based on supplied five-offtick-e2e.mjs. Only external inputs and timers isolated.
import {readFileSync,mkdtempSync,rmSync} from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
const root=resolve(process.env.PULSE_TEST_ROOT),load=p=>import(pathToFileURL(join(root,p+'.mjs')))
const {Ledger}=await load('pulse-five/ledger'), R=await load('pulse-five/rules')
const {Releases}=await load('pulse-five/base/release'), {Books,failure}=await load('pulse-five/base/nex-book')
const {MarketGate}=await load('pulse-five/base/market-gate'), {probe,maxAge}=await load('pulse-five/base/paired-core')
const depth=await load('zerbit-competition/depth'), {applyTick}=await load('zerbit-competition/tick-rules')
const {gridReason}=await load('zerbit-competition/execution-clock')
const src=readFileSync(root+'/pulse-five/live.mjs','utf8')
const cut=w=>src.slice(src.indexOf(w)).match(/^[\s\S]*?^}/m)[0]
const start=1797991200, t0=(start+200)*1000, cond='0x'+'b'.repeat(64), tok=['u','d']
function run(t,{id='late',bookLevel=null,proof='snapshot',p=.9957,ms=60,extraBid=false,otherSell=false}={}){
 const dir=mkdtempSync(join(tmpdir(),'off-tick-')), file=join(dir,'paper.sqlite'), cfg={paper:true,version:1,start,after:0}
 let now=t0, sock
 const ledger=new Ledger(file,cfg), rel=new Releases({blocked:()=>null},{wait:5000,clock:true})
 t.after(()=>{for(const j of rel.pending)clearTimeout(j.timer);if(ledger.db.isOpen)ledger.close();rmSync(dir,{recursive:true,force:true})})
 const ctx={ledger,rel,Books,failure,applyTick,gridReason,probe,maxAge,decision:R.decision,delay:R.delay,
  preview:depth.preview,executeDepth:depth.execute,recordingEnabled:false,trace(){},inc(){},fault(){},tape:{version:0},
  Date:{now:()=>now},gate:{blocked:()=>null},follow:()=>sock={send(){},close(){},source:'x'}}
 const api=Function(...Object.keys(ctx),`let meta,book,sock,next=0,ping=0,opened=0,nowMarket=${start},frame
  const holds={},reasons={},visits={},usage={}
  ${cut('function disconnect(')}
  ${cut('function connect(')}
  ${cut('function decide(')}
  return {open(m,f){meta=m;frame=f;connect(m)},decide,reasons,holds,disconnect}`)(...Object.values(ctx))
 const meta={start,end:start+300,condition:cond,tokens:[...tok],tickSize:.001,min:5,rate:.05}
 api.open(meta,{exact:true,p,s300:1,threshold:.5})
 const send=(msg,at)=>{now=at;sock.onmessage({data:JSON.stringify(msg)})}
 const [bid,ask,inverseBid,inverseAsk]=id==='late'?[.89,.90,.10,.11]:[.59,.60,.40,.41]
 const snap=(ts,seq=1,extra=null)=>tok.map((asset_id,i)=>({event_type:'book',market:cond,asset_id,epoch:'E',seq,timestamp:ts,
   bids:[{price:i?inverseBid:bid,size:500},...(extraBid&&i?[{price:.095,size:30}]:[])],asks:[{price:i?inverseAsk:ask,size:500},...(otherSell&&i?[{price:.115,size:32}]:[]),...(extra&&!i?[{price:extra,size:500}]:[])]}))
 const delta=(seq,ts)=>({event_type:'price_change',market:cond,timestamp:ts,price_changes:tok.map((asset_id,i)=>({asset_id,epoch:'E',seq,price:i?inverseBid:bid,size:400,side:'BUY'}))})
 send(snap(t0-10,1,bookLevel),t0)
 now=t0; api.decide(id,t0)
 const row=()=>ledger.db.prepare("select state,reason,hold,detail from trades where model=? order by at").all(id)
 const limit=JSON.parse(row()[0]?.detail??'{}').order?.maxPrice
 send({event_type:'tick_size_change',market:cond,asset_id:'u',timestamp:t0+50,old_tick_size:'.001',new_tick_size:'.01'},t0+ms)
 if(proof==='snapshot')send(snap(t0+200,1,bookLevel),t0+210)
 if(proof==='delta')send(delta(2,t0+200),t0+210)
 if(proof==='gap')send(delta(9,t0+200),t0+210)
 const a=row()[0], av1=ledger.state(id).available

 // Unconfirmed snapshot must not turn into a miss on the next signal.
 if(proof!=='gap'){
  if(proof==='snapshot')send(delta(2,t0+225),t0+235)
  send(snap(t0+1690,2,null),t0+1695)
  now=t0+1700;api.decide(id,now)
 }
 const rows=row()
 const detail=JSON.parse(rows[0].detail)
 for(const j of rel.pending)clearTimeout(j.timer)
 ledger.close()
 const reopens=[]
 for(let k=0;k<2;k++){
  const l=new Ledger(file,cfg)
  try{
   const first=l.db.prepare('select * from trades order by at limit 1').get()
   reopens.push({state:first.state,hold:first.hold,proof:JSON.parse(first.detail).tr?.offTickProof})
  }finally{l.close()}
 }
 return {a,limit,av1,rows,detail,reopens}
}
for(const [label,params,valid] of [
 ['A snapshot only',{},false],
 ['B sequential delta',{proof:'delta'},true],
 ['C snapshot bad ask',{bookLevel:.905},false],
 ['D aligned limit bad ask',{bookLevel:.905,p:.99362},false],
 ['E gap',{proof:'gap'},false],
 ['F delta bad ask',{bookLevel:.905,proof:'delta'},false],
 ['G opposite BUY invalid',{extraBid:true,proof:'delta'},false],
 ['H opposite SELL invalid',{otherSell:true,proof:'delta'},false],
 ['I step received target minus 1',{ms:174,proof:'delta'},true],
 ['J step received target plus 1',{ms:176,proof:'delta'},false],
 ['K step received exactly at target',{ms:175,proof:'delta'},true]
]){
 test('Five decide | '+label,t=>{
  const {a,limit,av1,rows,detail,reopens}=run(t,params)
  assert.equal(limit,params.p===.99362 ? .94 : .945)
  if(valid){
   assert.equal(a.state,'miss')
   assert.equal(av1,4114)
   assert.equal(detail.tr.offTickProof?.limit,limit)
   assert.equal(rows.length,2)
  }else{
   assert.equal(a.hold,21.0001)
   assert.equal(av1,4092.9999)
   assert.equal(rows.length,1)
   assert.equal(rows[0].state,'unknown')
  }
  for(const reopened of reopens){
   assert.equal(reopened.state,valid?'miss':'unknown')
   assert.equal(reopened.hold,valid?0:21.0001)
   assert.deepEqual(reopened.proof,detail.tr?.offTickProof)
  }
 })
}

for(const id of ['fav','adaptive']){
 for(const bad of [false,true]){
  test('Five decide | '+id+' '+(bad?'off-grid book':'verified delta'),t=>{
   const {limit,a,rows,detail,reopens}=run(t,{id,p:.766,proof:'delta',extraBid:bad})
   assert.ok(limit>.60&&Math.abs(limit/.01-Math.round(limit/.01))>1e-6,'distinct step '+limit)
   assert.equal(a.state,bad?'unknown':'miss')
   assert.equal(a.hold,bad?detail.reserve:0)
   if(bad)assert.equal(rows.length,1)
   else assert.equal(detail.tr.offTickProof?.limit,limit)
   assert.equal(reopens[1].state,a.state)
  })
 }
}
