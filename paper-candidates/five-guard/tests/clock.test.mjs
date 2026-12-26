import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync,existsSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
const root=resolve(process.env.PULSE_TEST_ROOT)
const load=file=>import(pathToFileURL(join(root,file+'.mjs')))
const z='zerbit-competition/'
const depth=await load(z+'depth'),{budget,execute}=depth
const {Releases}=await load(z+'release'),{Books}=await load(z+'nex-book')
const {probe}=await load(z+'paired-core')
const clock=existsSync(join(root,z+'execution-clock.mjs'))?await load(z+'execution-clock'):{}
const start=1797991200,at=start*1000+200000,condition='btc',tokens=['u','d']
const meta=()=>({start,end:start+300,condition,tokens,tickSize:.01,min:5,rate:.05})
const snap=(seq,ts,size=100,epoch='e')=>tokens.map((asset_id,i)=>({
 event_type:'book',market:condition,asset_id,epoch,seq,timestamp:String(ts),
 bids:[{price:i?'.09':'.90',size:String(size)}],asks:[{price:i?'.10':'.91',size:String(size)}]
}))
const delta=(seq,ts,size=100)=>({event_type:'price_change',market:condition,timestamp:String(ts),
 price_changes:tokens.map((asset_id,i)=>({asset_id,price:i?'.09':'.91',size:String(size),side:i?'BUY':'SELL',epoch:'e',seq}))})
function quotes(size=100){
 const m=meta(),b=new Books(m,500)
 for(const x of snap(1,at-20,size))b.read(x,at-10)
 return {m,b}
}
function fragment(service,what,context){
 const file=readFileSync(join(root,service,'live.mjs'),'utf8')
 const code=file.slice(file.indexOf(what)).match(/^[\s\S]*?^\}/m)[0]
 assert.ok(code.startsWith(what))
 return Function(...Object.keys(context),'"use strict"; return '+code)(...Object.values(context))
}
function harness(extra={}){
 const tape={version:1,frame:()=>({p:tape.version/10,K:101,exact:true})}
 const ctx={tape,Releases,MarketGate:class{blocked(){return null}},trace(){},recordingEnabled:true,service:'pulse-ab',
  ...depth,...clock,...extra}
 const C=fragment('pulse-ab','class Channel{',ctx)
 const c=new C(start)
 c.m=meta()
 return {c,tape}
}
test('C2 AB | a new candle version in one millisecond invalidates Channel.frame',()=>{
 const {c,tape}=harness()
 const prior=c.frame(at)
 tape.version++
 assert.equal(c.frame(at).p,.2)
 assert.equal(prior.p,.1)
})
test('C2 AB | changed official anchor invalidates cached frame',()=>{
 const {c}=harness()
 assert.equal(c.frame(at).hold,undefined)
 c.m.official=102
 assert.equal(c.frame(at).hold,'anchor_mismatch')
})
for(const delay of [175,750])for(const [what,rx,observed] of [
 ['at target',0,40],['before target',-1,670],['late delivery',1,25]
]){
 test('C3 AB/Five | '+delay+' '+what,()=>{
  const {m,b}=quotes(),r=new Releases(null,{wait:5000,clock:true})
  const target=at+delay
  let v
  r.add(b,0,at,delay,false,x=>v=x,undefined,'paper',.94)
  try{
   r.read(b,delta(2,target-3,60),target+rx)
   assert.equal(v,undefined)
   r.read(b,delta(3,target+3,1000),target+observed)
   assert.equal(v.at,target)
   assert.equal(v.observedAt,target+observed)
   if(rx>0){
    assert.equal(v.reason,'late_book')
    assert.equal(v.levels,null)
   }else{
    assert.deepEqual(v.levels,[[.91,60]])
    assert.equal(v.received,target+rx)
    assert.equal(v.bookTime,target-3)
    assert.equal(v.confirmationLag,observed)
    assert.equal(v.step,m.tickSize)
   }
  }finally{r.cancel(target+observed)}
 })
}
test('C3 | exact time bounds and watermark cannot be backdated',()=>{
 assert.equal(typeof clock.timeProof,'function')
 const v={placed:at,target:at+175,observed:at+750,bookTime:at+50,received:at+100}
 assert.equal(clock.timeProof(v),null)
 for(const p of [{target:at-1},{observed:at+174},{bookTime:at+101},{received:at+176},{received:NaN},
  {postSignal:true,bookTime:at},{placed:null},{observed:at+.5}])assert.ok(clock.timeProof({...v,...p}))
})
test('C4 | shrinking a level does not refill consumed shares',()=>{
 const prior=budget([[.5,100]]).use(40)
 assert.deepEqual(budget([[.5,70]],prior).levels,[])
 assert.deepEqual(budget([[.5,80]],prior).levels,[])
 assert.deepEqual(budget([[.5,120]],prior).levels,[[.5,20]])
 assert.deepEqual(prior,{'0.5':[100,40]})
})
test('C4 | complement bid shares carry the same deduction through a size decrease',()=>{
 const prior=budget([[.4,100]]).use(45)
 assert.deepEqual(budget([[.6,80]],prior,true).levels,[])
})
test('C4 | admission and execution use the same available size, model, side and window',()=>{
 assert.equal(typeof depth.preview,'function')
 const row={model:'fav',side:0,market:start},other={...row,model:'other'}
 const history=[{...row,ownDepth:{'0.5':[40,8]}}]
 const levels=[[.5,30],[.51,30]],before=structuredClone(history)
 const view=depth.preview(row,history,levels)
 assert.deepEqual(view,[[.5,7],[.51,15]])
 for(const v of [other,{...row,market:start+300},{...row,side:1}])assert.equal(depth.preview(v,history,levels)[0][1],15)
 const result=execute(row,history,levels,d=>{assert.deepEqual(d,view);return {fill:{qty:8}}})
 assert.equal(result.fill.qty,8)
 assert.equal(row.ownDepth['0.5'][1],15)
 assert.deepEqual(before,history)
})
test('C5 | bad grids, zero and nonfinite values are blocked without rounding',()=>{
 assert.equal(typeof clock.onGrid,'function')
 for(const [p,s] of [[.45,.1],[.501,.01],[.3,.03],[1,.01],[NaN,.01],[.5,0],[.5,undefined]])assert.equal(clock.onGrid(p,s),false)
 for(const [p,s] of [[.3,.1],[.5025,.0025],[.501,.001],[.51,.01]])assert.equal(clock.onGrid(p,s),true)
})
for(const [name,price,step,why] of [['cap',.915,.01,'off_tick'],['new step',.94,.1,'off_tick'],['book level',.9,.1,'off_tick_book']]){
 test('C5 AB/Five | '+name+' invalid on execution',()=>{
  const {m,b}=quotes(),r=new Releases(null,{wait:5000,clock:true})
  let v
  r.add(b,0,at,175,false,x=>v=x,undefined,1,price)
  try{
   m.tickSize=step
   r.read(b,delta(2,at+176),at+181)
   assert.equal(v.reason,why)
   assert.equal(v.levels,null)
  }finally{r.cancel(at+182)}
 })
}
function five({size=100,prior=[],maxPrice=.94,why,confirm=false}={}){
 const {m,b}=quotes(size),out=[],holds={},events=[]
 const rel=new Releases(null,{wait:5000,clock:true})
 const ledger={use:()=>({}),submit(id,v){out.push(v);return true},depthHistory(){return prior},complete(id,t,v){out.push(v)}}
 const ctx={...depth,...clock,executeDepth:execute,trace:(...e)=>events.push(e),recordingEnabled:true,service:'pulse-five',
  inc:(o,k)=>o[k]=(o[k]||0)+1,ledger,holds,visits:{},usage:{},reasons:{},frame:{p:.98},tape:{version:5},book:b,
  decision:()=>({side:0,order:{maxPrice,dollars:20}}),probe,meta:m,rel,delay:175,nowMarket:start}
 try{
  fragment('pulse-five','function decide(',ctx)('late',at,why)
  if(confirm)rel.read(b,delta(2,at+176),at+265)
 }finally{rel.cancel(at+280)}
 return {events,out,holds}
}
test('C4 Five | 30 shown shares cannot cover 20 dollars at 91 cents with 50 percent depth',()=>{
 assert.equal(five({size:30}).out.length,0)
})
test('C4 Five | consumed depth deducted before submit even after shrink',()=>{
 const prior=[{model:'late',start,side:0,ownDepth:{'0.91':[105,35]}}]
 assert.equal(five({prior}).out.length,0)
})
test('C5 Five | off-grid limit rejected before reservation',()=>{
 assert.equal(five({maxPrice:.945}).out.length,0)
})
test('B Five | log rejection before decision, submitted signal and priced event',()=>{
 const fail=five({why:'spot'})
 assert.ok(fail.events.some(([s,k,v])=>s==='pulse-five'&&k==='reject'&&v.reason==='spot'&&v.model==='late'))
 const ok=five({confirm:true})
 assert.equal(ok.out.length,2)
 assert.ok(ok.out[1].fill.qty>0)
 for(const kind of ['signal','submit','result'])assert.ok(ok.events.some(([,k])=>kind===k),kind)
})

test('B+C4 AB | V3 admission receives reduced book, recording carries model and reason',()=>{
 const {m,b}=quotes(100),events=[],seen=[]
 const active=[{model:'vgNear',market:start,side:0,ownDepth:{'0.91':[110,20]}}]
 const c={book:b,m,usable:()=>true,submit:(a,i)=>events.push(['pulse-ab','reject',{model:a.id,reason:i.hold}])}
 const ctx={...depth,...clock,trace:(...e)=>events.push(e),recordingEnabled:true,service:'pulse-ab',
  startAt:()=>start,entered:start,config:{start},channels:new Map([[start,c]]),inc(){},regime:null,
  ledger:{active:()=>active},core:[{id:'vgNear',fast:false,v3:true}],moment:[],tape:{version:6,mean:()=>100},
  signals:()=>({move:12,rep:[],v3:[{side:0,leg:'late',move:12}]}),
  largeOrSmall:(a,l,s,p,m,cap,x,levels)=>{seen.push(levels);return {hold:'thin'}}}
 fragment('pulse-ab','function drive(',ctx)(false,Array(7).fill({c:100}),at,at)
 assert.deepEqual(seen,[[[.91,30]]])
 assert.ok(events.some(([,k,v])=>k==='signal'&&v.model==='vgNear'))
})
test('B AB | full depth rejection and accepted signal trace, including observed time',()=>{
 const events=[],faults=[],{m,b}=quotes()
 let posted
 const ledger={active:()=>[],post(a,m,t,sec,intent){posted={...intent,id:4,waiting:true};return posted},releaseBatch(rows){posted.observed=rows[0].proof.observedAt}}
 const {c}=harness({ledger,lag:[],hold:(a,k)=>faults.push(k),trace:(...e)=>events.push(e)})
 c.m=m;c.book=b
 const a={id:'tick',delay:750},i={order:{dollars:5,maxPrice:.94},side:0,leg:'moment'}
 try{
  c.submit(a,{hold:'thin'},200,at)
  c.submit(a,i,200,at)
  c.rel.read(b,delta(2,at+620,70),at+630)
  c.rel.read(b,delta(3,at+751,90),at+1360)
  assert.equal(posted.observed,at+1360)
  assert.deepEqual(faults,['thin'])
  for(const kind of ['reject','submit','result'])assert.ok(events.some(([,k])=>kind===k),kind)
 }finally{c.rel.cancel(at+1361)}
})
test('C5 AB | off-step placed limit denied before posting',()=>{
 const {m,b}=quotes()
 let count=0
 const {c}=harness({ledger:{active:()=>[],post(){count++}},hold(){}})
 c.m=m;c.book=b
 c.submit({id:'tick',delay:750},{order:{dollars:5,maxPrice:.943},side:0,leg:'moment'},200,at)
 assert.equal(count,0)
})
test('C5 AB | a persisted proof with invalid step cannot create a fill',async()=>{
 const {mature}=await load('pulse-ab/execution')
 const {m}=quotes(),o={order:{dollars:5,maxPrice:.945},placedStep:.001,side:0,at,waiting:true,release:at+750,condition,market:start,model:'tick'}
 const v={at:o.release,observedAt:o.release+20,received:at+50,bookTime:at+40,step:.01,levels:[[.91,50]]}
 const calls=[]
 mature({active:()=>[],hit(){calls.push('hit')},end(o,k){calls.push(k)}},o,v,m,execute)
 assert.deepEqual(calls,['off_tick'])
})

test('C4 | a float spelling of the same exchange price cannot reset debit',()=>{
 const prior=budget([[.3,100]]).use(45)
 assert.equal(budget([[.1+.2,100]],prior).levels[0][1],5)
})
for(const [what,seq,size] of [['same cursor with changed depth',1,200],['replacement without intervening delta',2,100]]){
 test('C3 | '+what+' cannot confirm a continuous price',()=>{
  const {b}=quotes(),r=new Releases(null,{wait:5000,clock:true})
  let v
  r.add(b,0,at,175,false,x=>v=x,undefined,1,.94)
  try{
   assert.throws(()=>r.read(b,snap(seq,at+100,size)[0],at+110),/snapshot_(conflict|jump)/)
   assert.ok(b.failed)
  }finally{r.cancel(at+120)}
  assert.equal(v.reason,'disconnect')
 })
}
test('C3 | reception clock rollback cannot turn a late event into an on-time fill',()=>{
 const {b}=quotes(),r=new Releases(null,{wait:5000,clock:true})
 let v
 r.add(b,0,at,175,false,x=>v=x,undefined,1,.94)
 try{
  r.read(b,delta(2,at+30),at+178)
  assert.throws(()=>r.read(b,delta(3,at+45),at+160),/time_regression/)
  assert.ok(b.failed)
 }finally{r.cancel(at+180)}
 assert.equal(v.reason,'disconnect')
})
test('C4 Five | skip when the displayed top has been completely used by this model',()=>{
 const {m,b}=quotes(60),orders=[],holds={}
 b.books[0].SELL.set(.92,200)
 const ctx={...depth,...clock,executeDepth:execute,trace(){},recordingEnabled:true,service:'pulse-five',
  inc:(o,k)=>o[k]=(o[k]||0)+1,ledger:{use:()=>({}),submit(id,v){orders.push(v);return false},
   depthHistory:()=>[{model:'late',start,side:0,ownDepth:{'0.91':[60,30]}}]},holds,visits:{},usage:{},reasons:{},frame:{p:.98},
  tape:{version:6},book:b,decision:()=>({side:0,ask:.91,order:{maxPrice:.94,dollars:20}}),probe,meta:m,delay:175,nowMarket:start}
 fragment('pulse-five','function decide(',ctx)('late',at)
 assert.equal(orders.length,0)
 assert.equal(holds.late?.depth_consumed,1)
})
