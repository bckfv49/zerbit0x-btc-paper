import assert from 'node:assert/strict'
import {Ledger} from '../opt/pulse-ab/ledger.mjs'
import {profiles} from '../opt/pulse-ab/rules.mjs'
import {mature} from '../opt/pulse-ab/execution.mjs'
import * as standard from '../opt/pulse-traders/engine.mjs'
import * as lab from '../opt/pulse-traders-lab/engine.mjs'

const start=1797844200,at=start*1000+170000
const m={start,end:start+300,period:300,condition:'a',slug:'btc-updown-5m-'+start,tokens:['up','dn'],min:5,tickSize:.01,rate:.05}
const l=new Ledger(':memory:',{start,deposit:4114,paper:true})
const rep=Object.values(profiles).filter(a=>a.kind==='core'&&!a.v3)
assert.equal(rep.length,12)
const post=(a,big,side=0)=>l.post(a,m,at,170,{side,leg:big?'big':'small',partial:big,
 order:big?{shares:50,maxPrice:.46}:{dollars:5,maxPrice:.4}})
const release=(o,seq=8,epoch=1)=>mature(l,o,{at:o.release,observedAt:o.release+12,levels:[[.4,50]],seq,epoch,age:10},m)
for(const a of rep){
 const big=post(a,true),small=post(a,false)
 release(big);release(small)
 assert.equal(big.qty,50);assert.equal(small.qty,0)
 assert.equal(small.ended,'depth_consumed')
 for(const [side,seq,epoch] of [[1,8,1],[0,9,1],[0,9,2]]){
  const next=post(a,false,side);release(next,seq,epoch);assert.equal(next.qty,12.5)
 }
}
l.db.close()
const record=()=>{}
function snapshot(ts,rx,ask=.44){
 const bid=ask-.01
 return {cursors:[{seq:5},{seq:5}],books:[[bid,ask],[1-ask,1-bid]].map(([b,a])=>({
  t:ts,rx,ask:a,bid:b,BUY:new Map([[b,20]]),SELL:new Map([[a,20]])}))}
}
for(const [mod,id] of [[standard,'gridT'],[lab,'turn']]){
 const ctx={sec:60,up:.64,mom:1,z:2,final:null}
 const now=start*1000+60000
 for(const [ts,rx,ok] of [[-1,15,false],[0,0,false],[60,-1,false],[300,310,false],[150,173,true]]){
  const a=mod.initial()
  mod.tick(a,id,m,ctx,snapshot(now-10,now),now,record)
  assert(a.attempts>0)
  mod.tick(a,id,m,ctx,snapshot(now+ts,now+rx),now+175,record)
  assert.equal(a.taker,Number(ok))
  if(!ok)assert.equal(a.counts.pre_signal_book,1)
 }
 const a=mod.initial(),maker=mod===standard?'zer':'z46'
 const ask=mod===standard?.44:.48
 mod.tick(a,maker,m,ctx,snapshot(now-10,now,ask),now,record)
 mod.tick(a,maker,m,ctx,snapshot(now+130,now+145,ask),now+175,record)
 const p=a.markets[m.slug],o=p.orders[0]
 assert(o.live);o.ahead=100
 const print=(ms,price,q)=>mod.printFill(a,maker,m,{i:o.side,ms:now+ms,price,q,uid:String(ms)},now+350,record)
 assert(print(310,o.px-.01,1))
 assert(!print(290,o.px,9))
 assert.equal(p.qty[o.side],1)
 assert(print(320,o.px,2))
 assert.equal(p.qty[o.side],3)
}
const m2={...m,tickSize:.001},ctx={sec:300.1,up:null,final:0,accepting:true}
const end=m.end*1000
for(const [t,expected] of [[end-100,0],[end+240,1]]){
 const a=standard.initial()
 standard.tick(a,'shark',m2,ctx,snapshot(end-100,end-80,.99),end+100,record)
 assert.equal(a.attempts,1)
 standard.tick(a,'shark',m2,ctx,snapshot(t,t+10,.99),end+285,record)
 assert.equal(a.taker,expected)
}
console.log('PASS 12 independent AB accounts, stale/reordered prints, end-of-market timing and fresh fills')
