import assert from 'node:assert/strict'
import {all,name,reaction,allowLarge,visibility,priceGate,cancelRisk,makerPlan,momentum,profiles,signals,largeOrSmall} from './rules.mjs'
import {Tape,decision} from './tape.mjs'
import {Ledger} from './ledger.mjs'
import {risk,mature,sellPrint,expire} from './execution.mjs'
import {wsWinner} from './base/result.mjs'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
assert.equal(new Set(all.map(name)).size,36)
const start=1797793800,sec=70,at=(start+sec)*1000,m={start,condition:'a',tokens:['1','2'],rate:.05,min:5,tickSize:.01,end:start+300}
const gate={market:start,samples:10,edge:.0001,decided:start-1}
assert(reaction(gate,start))
for(const x of [{market:start-300},{samples:9},{edge:null},{edge:0},{edge:NaN},{decided:start},{decided:start-91}])assert(!reaction({...gate,...x},start))
for(const a of all.filter(a=>a.kind==='core'&&a.floor)){
 assert.equal(allowLarge(a,59,1,1,gate,start),'first60')
 assert(!allowLarge(a,60,1,1,gate,start))
 assert.equal(visibility(.16,a),a.floor===.15)
 assert.equal(visibility(.20,a),true)
 assert(!visibility(.14,a))
 if(a.reaction)assert.equal(allowLarge(a,80,0,1,null,start),'reaction')
}
assert.equal(allowLarge(profiles.vgNear,70,1,26,gate,start),'distance')
assert.equal(allowLarge(profiles.vgNear,70,0,-26,gate,start),'distance')
assert(!allowLarge(profiles.vgNear,70,1,25,gate,start))
const i={order:{shares:50,maxPrice:.46},side:0},levels=[[.34,25],[.38,29],[.46,30]]
const frame={p:.435,exact:true}
const v=priceGate(i,levels,m,frame,.045)
assert(v.edge>.045&&v.paid>.36&&v.paid<.373&&v.order.maxPrice===.38)
assert.equal(priceGate(i,levels,m,{p:.39,exact:true},.045).hold,'edge')
assert.equal(priceGate(i,[[.2,49]],m,frame,.045).hold,'thin')
assert.equal(priceGate(i,levels,m,{...frame,exact:false},.045).hold,'oracle')
const context={sec:70,gate,m,gap:0,frame:()=>frame}
assert.equal(largeOrSmall(profiles.rg,'big',0,[],12,.46,context,levels).paid,v.paid)
assert.equal(largeOrSmall(profiles.rep,'big',0,[50],12,.46,context,levels),undefined)
assert.equal(largeOrSmall(profiles.vg,'early',0,[],3,null,context,levels).paid,v.paid)
const op=Array.from({length:7},(_,i)=>({c:i===6?100031:100000}))
assert.equal(signals(61,op).rep[0].leg,'big')
assert.equal(signals(160,op).v3[0].leg,'late')
assert(momentum(profiles.tickFair,[],{sec:155,move:2},0,levels,()=>frame,m).edge>.045)
assert(!momentum(profiles.tick,[155],{sec:174,move:3},0,levels,()=>frame,m))
const t=new Tape()
for(let lag=0;lag<=3901;lag++)t.put(at-lag*1000,60000,at)
t.oracle(start*1000,60001,start*1000+75);t.oracle(at,60003,at+1)
assert.equal(t.frame(start,at).hold,'oracle')
const f=t.frame(start,at+10)
assert(f.exact&&f.basis===3&&f.spot===60003&&f.K===60001&&f.avg===60003)
for(let j=sec+1;j<=290;j++)t.put((start+j)*1000,60000,at+300000)
t.oracle((start+290)*1000,60002,(start+290)*1000)
assert.equal(t.frame(start,(start+290)*1000).avg,60002)
const a1={exact:true,p:.9,s300:.01,threshold:.001},free={last:0,spent:0,count:0,waiting:false},books=[{bid:.54,ask:.55},{bid:.45,ask:.46}]
for(const id of ['fav','adaptive']){
 const decide=(s,window,over={},pos=free)=>decision(id,{...a1,...over},books,m,(start+s)*1000,pos,window)
 assert.equal(decide(149,150).hold,'tight_window')
 assert.equal(decide(60,240,{exact:false}).hold,'tight_window')
 assert.equal(decide(160,240,{}, {...free,last:(start+141)*1000}).hold,'cooldown')
 assert.equal(decide(160,150,{}, {...free,last:(start+140)*1000}).order.dollars,25)
 assert.equal(decide(160,150,{p:.65}).hold,'edge')
 assert(decide(160,0,{p:.65}).order)
}
const makerBooks=[{bid:.46,ask:.48},{bid:.52,ask:.54}]
assert.equal(makerPlan(profiles.safe,makerBooks,{exact:true,p:.489},10000).hold,'unsafe')
assert.equal(cancelRisk({spot:10000,side:1},{p:.45,exact:true},10002.5),'adverse')
assert.equal(cancelRisk({spot:10000,side:0},{p:.479,exact:true},10000),'probability')
const dir=mkdtempSync(join(tmpdir(),'pulse-ab-test-'))
try{
 const file=join(dir,'unit.sqlite'),config={start,deposit:4114,paper:true}
 let l=new Ledger(file,config)
 const o=l.post(profiles.safe,m,at,70,makerPlan(profiles.safe,makerBooks,{exact:true,p:.5},10000))
 assert.equal(l.state(profiles.rep).attempts,0)
 mature(l,o,{at:at+750,levels:[[.48,100]],ahead:7,observedAt:at+790},m)
 assert.equal(o.until,at+6750)
 const trade={market:'a',side:'SELL',asset_id:'1',size:'10',price:'.46',timestamp:at+900}
 sellPrint(l,o,trade,at+910,.46)
 assert.equal(o.qty,3)
 risk(l,o,at+950,9997.5,{exact:true,p:.5})
 assert(o.cancelAt===at+1000&&o.cancelReason==='adverse')
 sellPrint(l,o,{...trade,timestamp:at+1000},at+1010,.4)
 assert.equal(o.qty,3)
 expire(l,o,at+1030)
 assert(!o.live)
 l.measure(at+6000,()=>.42)
 l.measure(at+16100,()=>null)
 l.measure(at+31000,()=>.40)
 let z=l.state(profiles.safe)
 assert(Math.abs(z.quality.marks['5'].mark+4)<1e-8)
 assert.equal(z.quality.marks['15'].miss,1)
 assert.equal(z.pending,1)
 const message={market:'a',event_type:'market_resolved',winning_asset_id:'2',winning_outcome:'Down',timestamp:m.end*1000+100,assets_ids:m.tokens}
 assert.equal(wsWinner(m,message,m.end*1000+150),1);assert.equal(wsWinner(m,message,m.end*1000-1),null)
 l.settle(m,1,m.end*1000+150,'ws')
 assert.equal(l.state(profiles.safe).balance,4114-1.38)
 l.db.close()
 l=new Ledger(file,config)
 assert.equal(l.state(profiles.safe).balance,4114-1.38)
 assert(Math.abs(l.state(profiles.safe).quality.marks['30'].mark+6)<1e-8)
 l.db.close()
}finally{rmSync(dir,{recursive:true,force:true})}
console.log('OK: 36 accounts, causality, price/fee, risk, time, TWAP, partial fill, markout, restart, settlement')

