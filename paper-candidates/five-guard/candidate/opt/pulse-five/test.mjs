import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {Ledger} from './ledger.mjs'
import {names,exclude,Tape,decision} from './rules.mjs'
import {result} from './inputs.mjs'
import {Releases} from './base/release.mjs'
import {probe} from './base/paired-core.mjs'
import {Books} from './base/nex-book.mjs'
const start=1797756600,open=start*1000,condition='0x'+'b'.repeat(64),at=open+200000
const cfg={paper:true,version:1,start,after:0}
const meta={start,condition,rate:.05,tickSize:.01,min:5,tokens:['up','down']}
const free={waiting:0,last:0,spent:0,count:0}
const f={p:.98,exact:true,threshold:.00009,s300:.0001}
const book=p=>[{bid:p-.01,ask:p},{bid:1-p,ask:1-p+.01}]
const intent=decision('fav',f,book(.67),meta,at,free)
const tokens=['123','456']
const row={...intent,start,at,condition,rate:.05,tokens}
const tr={...probe([[.67,50]],row.order,.05,5),at:at+175,observedAt:at+190}
test('filters depend only on signal and initial quote',()=>{
 for(const sec of [59.99,60])assert.equal(exclude('minute',{sec,model:'v3Gravia'}),sec<60?'first_minute':null)
 for(const p of [.001,.01,.1,.101,.5]){
  const r={sec:220,model:'replicaFast',initial:[[p,50]],leg:'small',control:tr}
  assert.equal(exclude('clean',r),p<=.1?'cheap_extra':null)
  assert.equal(exclude('clean',{...r,leg:'big'}),null)
 }
})
test('fair price, volatility, exact K, final TWAP and stale input',()=>{
 const t=new Tape()
 for(let k=-4100;k<=270;k++)t.put(open+k*1000,46000+(k%2?3:0),open+270000)
 const now=open+270200
 t.oracle(open,46000,open+1300)
 t.oracle(open+269000,46010,now+1)
 assert.equal(t.frame(start,now).hold,'oracle')
 const a=t.frame(start,now+1)
 assert.equal(a.K,46000);assert.equal(a.exact,true)
 assert.equal(a.left,30);assert.ok(a.s300>.00006&&a.threshold>.00006)
 assert.ok(Math.abs(a.avg-46009.25)<.00001)
 assert.equal(t.frame(start,now+2500).hold,'spot')
 assert.equal(t.put(now+3000,44555,now),false)
 const prev=a.threshold
 for(let k=-29;k<=270;k++)t.candles.set(open+1000*k,46000+(k%2?60:0))
 t.vol=null
 const b=t.frame(start,now+1)
 assert.equal(b.threshold,prev);assert.ok(b.s300>10*a.s300)
 t.reports.delete(open);assert.equal(t.frame(start,now+1).hold,'anchor')
 t.candles.delete(open+122000);t.vol=null
 assert.equal(t.frame(start,now+1).hold,'warmup')
})
test('favorite, spread, fee-aware limit, sizing and adaptive gating',()=>{
 assert.equal(row.side,0);assert.equal(intent.order.dollars,25)
 const p=intent.order.maxPrice
 assert.ok(p<=.80&&intent.q-p-p*(1-p)*.05>=.03-1e-8)
 assert.equal(decision('fav',f,book(.47),meta,at,free).hold,'edge')
 assert.equal(decision('fav',f,book(.90),meta,at,free).hold,'band')
 assert.equal(decision('fav',{...f,p:.02},book(.50),meta,at,free).side,1)
 assert.equal(decision('fav',{...f,p:.99},book(.67),meta,at,{...free,spent:50}).order.dollars,10)
 assert.equal(decision('fav',f,book(.67),meta,at,{...free,spent:60}).hold,'window_cap')
 assert.equal(decision('fav',f,book(.67),meta,at,{...free,last:at-1499}).hold,'cooldown')
 assert.equal(decision('fav',{...f,p:.5},book(.67),meta,at,free).hold,'edge')
 assert.equal(decision('fav',{...f,p:.01},book(.34),meta,at,free).side,1)
 assert.equal(decision('adaptive',{...f,s300:.00008},book(.67),meta,at,free).hold,'quiet')
 assert.deepEqual(decision('adaptive',f,book(.67),meta,at,free),intent)
 assert.equal(decision('adaptive',{...f,threshold:null},book(.67),meta,at,free).hold,'history')
 assert.equal(decision('fav',f,[{bid:.60,ask:.67},book(.67)[1]],meta,at,free).hold,'spread')
})
test('late requires live exact K, $20 once, 150 s and 2 s limits',()=>{
 const d=(t,frame=f,r=free)=>decision('late',frame,book(.82),meta,open+t,r)
 assert.equal(d(149999).hold,'time')
 assert.equal(d(150000).order.dollars,20)
 assert.equal(d(190000,{...f,exact:false}).hold,'need_exact')
 assert.equal(d(240000,f,{...free,count:1}).hold,'window_cap')
 assert.equal(d(298001).hold,'time')
 assert.equal(probe([[.82,3]],d(150000).order,.05,5).reason,'cap_or_depth')
})
test('unfilled orders, positions and cash survive restart; one final payout only',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'five-test-')),p=path.join(dir,'paper.sqlite')
 let db=new Ledger(p,cfg)
 for(const id in names)assert.equal(db.state(id).balance,4114)
 assert.ok(db.submit('fav',row));assert.ok(db.submit('adaptive',row))
 db.complete('fav',at,tr)
 assert.equal(db.state('fav').pending,1)
 assert.equal(db.state('fav').open,+tr.fill.cost.toFixed(7))
 assert.ok(Math.abs(db.state('fav').available+db.state('fav').open-4114)<1e-6)
 db.close();db=new Ledger(p,cfg)
 assert.equal(db.state('fav').pending,1)
 const interrupted=db.state('adaptive')
 assert.equal(interrupted.unknown,1)
 assert.equal(interrupted.held,26.2501)
 assert.equal(interrupted.available,4114-26.2501)
 assert.equal(interrupted.balance,4114)
 assert.equal(db.use('fav',start).spent,25)
 assert.equal(db.outstanding(open+299999).length,0)
 assert.throws(()=>db.settle(condition,[0,0],open+360000,tokens))
 for(let i=0;i<2;i++)db.settle(condition,[1e6,0],open+360000,tokens)
 const v=db.state('fav')
 assert.equal(v.points.length,1);assert.equal(v.pending,0)
 assert.ok(Math.abs(v.balance-4114-tr.fill.qty+tr.fill.cost)<.000001)
 assert.equal(v.balance,v.available)
 db.close();for(const n of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,n));fs.rmdirSync(dir)
})
test('revision replay, late partial increase, no backdating and no double credit',()=>{
 const db=new Ledger(':memory:',cfg)
 const r={...row,sec:200,model:'replicaFast',commonId:'1',order:{shares:50,maxPrice:.46},leg:'big',reserve:24.16,initial:[[.43,50]]}
 const pass=(rev,v)=>db.mirror('clean',{start:start-300,after:rev,rows:[{...r,...v,rev}]})
 pass(1,{start:start-300})
 assert.equal(db.state('clean').attempts,0)
 pass(2,{})
 assert.equal(db.state('clean').available,4089.84)
 pass(3,{control:{fill:{qty:10,cost:4.6,gross:4.6,fee:0},resting:true}})
 assert.equal(db.state('clean').pending,1)
 const v={payouts:[0,1e6],control:{fill:{qty:50,cost:23,gross:23,fee:0}}}
 pass(4,v);pass(4,v);pass(5,v)
 assert.equal(db.state('clean').balance,4091)
 assert.equal(db.state('minute').balance,4114)
 assert.equal(db.state('clean').attempts,1)
 db.close()
})
test('official market identity and payout',()=>{
 const m={acceptingOrders:false,endDate:new Date(open+300000).toISOString(),clobTokenIds:JSON.stringify(tokens),
  slug:'btc-updown-5m-'+start,conditionId:condition,umaResolutionStatus:'resolved',closed:true,outcomes:'["Up","Down"]',outcomePrices:'["1","0"]'}
 assert.equal(result(m,start,condition),null)
 assert.deepEqual(result(m,start,condition,tokens),[1e6,0])
 for(const b of [{closed:false},{conditionId:'other'},{umaResolutionStatus:'pending'},{outcomePrices:'[".5",".5"]'}])assert.equal(result({...m,...b},start,condition,tokens),null)
})
test('book release freezes the last sequenced depth, gaps cancel',()=>{
 for(const gap of [0,1]){
  const b=new Books(meta,500),releases=new Releases()
  let out
  for(const [i,p]of [.66,.33].entries())b.read({market:condition,event_type:'book',asset_id:meta.tokens[i],timestamp:at+20,epoch:'a',seq:1,bids:[{price:p,size:60}],asks:[{price:p+.01,size:60}]},at+21)
  releases.add(b,0,at,175,false,x=>out=x)
  const ev={market:condition,event_type:'price_change',timestamp:at+180,price_changes:meta.tokens.map((token,i)=>({asset_id:token,side:i?'BUY':'SELL',epoch:'a',seq:2+gap,price:i ? .33 : .67,size:2}))}
  if(gap){
   assert.throws(()=>releases.read(b,ev,at+200))
   releases.cancel(at+200,'disconnect')
   assert.equal(out.reason,'disconnect')
  }else{
   releases.read(b,ev,at+200)
   assert.equal(out.levels[0][1],60);assert.equal(b.levels(0,at+200)[0][1],2)
  }
 }
})

