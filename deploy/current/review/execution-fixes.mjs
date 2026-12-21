import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setImmediate as flush} from 'node:timers/promises'
import {Ledger} from '../opt/pulse-ab/ledger.mjs'
import {profiles,largeOrSmall,momentum,priceGate} from '../opt/pulse-ab/rules.mjs'
import {confirmed,recover,settleDue} from '../opt/pulse-ab/settlement.mjs'
import {Tape} from '../opt/pulse-ab/tape.mjs'
import {frame,propose,takerEntry} from '../opt/pulse-traders/rules.mjs'
import {propose as lab} from '../opt/pulse-traders-lab/rules.mjs'
import {tick,printFill,initial,risk} from '../opt/pulse-traders/engine.mjs'
import {guarded,TradeSpot,watchOrders} from '../opt/pulse-traders/protection.mjs'
import {closingSide} from '../opt/pulse-traders/quality.mjs'
import {MarketGate} from '../opt/pulse-traders/market-gate.mjs'
import {fee,normcdf} from '../opt/pulse-traders/strategy.mjs'
const k=1797793800,start=k*1000,end=start+300000
const m={start:k,end:k+300,period:300,slug:'btc-updown-5m-'+k,condition:'market',tokens:['01','02'],min:5,rate:.05,tickSize:.01}
const r={market_slug:m.slug,condition_id:m.condition,closed:true,accepting_orders:false,
 tokens:[{token_id:'02',outcome:'Down',winner:false,price:0},{token_id:'01',outcome:'Up',winner:true,price:1}]}
const g={slug:m.slug,conditionId:m.condition,endDate:new Date(end).toISOString(),closed:true,acceptingOrders:false,resolutionStatus:'resolved',
 clobTokenIds:JSON.stringify(m.tokens),outcomes:'["Up","Down"]',outcomePrices:'["1","0"]'}
const resp=(v,age=0)=>new Response(JSON.stringify(v),{headers:{Age:String(age)}})
assert.equal(confirmed(m,r,'clob'),0)
assert.equal(confirmed(m,g,'gamma'),0)
for(const v of [{market_slug:'wrong'},{condition_id:'wrong'},{closed:false},{accepting_orders:true},{tokens:r.tokens.slice(0,1)},
 {tokens:[r.tokens[0],{...r.tokens[1],token_id:'wrong'}]},{tokens:[{...r.tokens[0],winner:true},r.tokens[1]]},
 {tokens:[{...r.tokens[0],price:null},r.tokens[1]]}])assert.equal(confirmed(m,{...r,...v},'clob'),null)
for(const v of [{closed:false},{resolutionStatus:'disputed'},{outcomePrices:'[1,1]'},{outcomePrices:'[.5,.5]'},{outcomes:'[]'},
 {clobTokenIds:'["02","01"]'},{acceptingOrders:true},{endDate:'invalid'}])assert.equal(confirmed(m,{...g,...v},'gamma'),null)
assert.equal(await recover(m,async()=>resp(r,20)),null)
assert.deepEqual(await recover(m,async url=>url.includes('gamma-api')?resp(g):Promise.reject(Error('offline'))),{source:'gamma',side:0})
const cfg={paper:true,start:k,deposit:4114}
function ledger(file){
 const l=new Ledger(file,cfg)
 const o=l.post(profiles.rg,m,start+70000,70,{order:{shares:10,maxPrice:.5},side:0})
 l.hit(o,{qty:10,cost:5.125,gross:5,fee:.125});l.end(o,'taken')
 return l
}
const make=()=>({start:k,m,end,clear(){},disconnect(){this.disconnected=true}})
const directory=mkdtempSync(join(tmpdir(),'pulse-recovery-'))
try{
 const file=join(directory,'copy.db')
 let l=ledger(file),c=make(),n=0,t=end+44999
 const tape=new Tape(),channels=new Map([[k,c]]),counts=[],faults=[]
 const env={ledger:l,tape,channels,clock:()=>t,count:s=>counts.push(s),fault:s=>faults.push(s),
  lookup:async meta=>{n++;return recover(meta,async()=>resp({...r,closed:false}))}}
 settleDue(t,env);assert.equal(n,0)
 t++;settleDue(t,env);settleDue(t+1,env);assert.equal(n,1)
 await flush()
 t+=14000;settleDue(t,env);assert.equal(n,1)
 t=end+180001;settleDue(t,env);await flush()
 assert.equal(n,2);assert(c.restOnly&&c.disconnected&&channels.has(k))
 assert.equal(l.state(profiles.rg).available,4114-5.125)
 l.db.close()
 // Restart with a missed WS and no open socket. Resolve from a later REST poll.
 env.ledger=l=new Ledger(file,cfg);c=make();channels.set(k,c)
 env.lookup=m=>recover(m,async()=>resp(r))
 t+=20000;settleDue(t,env);await flush();settleDue(t,env);settleDue(t+1,env)
 assert.equal(channels.size,0);assert.deepEqual(counts,['clob'])
 assert.equal(l.state(profiles.rg).balance,4118.875)
 assert.equal(l.state(profiles.rg).pending,0);l.db.close()
 l=new Ledger(file,cfg);assert.equal(l.state(profiles.rg).balance,4118.875)
 assert.equal(l.db.prepare('select count(*) n from outcomes').get().n,1);l.db.close()
 // In-flight REST loses to an already verified WebSocket message.
 env.ledger=l=ledger(':memory:');c=make();channels.set(k,c)
 let release
 env.lookup=()=>new Promise(resolve=>{release=resolve})
 settleDue(t,env);c.winner={ms:t,side:1};settleDue(t,env)
 release({source:'clob',side:0});await flush();settleDue(t,env)
 assert.equal(l.state(profiles.rg).balance,4108.875);l.db.close()
 env.ledger=l=ledger(':memory:');c=make();channels.set(k,c)
 tape.oracle(start,50000,start);tape.oracle(end,50000,end)
 c.winner={ms:t,side:1}
 env.lookup=async()=>null;settleDue(t,env);await flush()
 assert(faults.includes('conflict'));assert.equal(l.state(profiles.rg).pending,1)
 tape.trim(end+900000)
 c.winner={ms:t,side:1,source:'clob'};settleDue(t,env);assert.equal(l.state(profiles.rg).pending,1)
 c.winner={ms:t,side:0,source:'gamma'};settleDue(t,env);assert.equal(l.state(profiles.rg).pending,0)
 l.db.close()
}finally{rmSync(directory,{recursive:true,force:true})}
const levels=[[.40,100]]
const context={sec:75,m,gap:0,gate:{market:k,decided:k-1,samples:10,edge:1},frame:()=>({p:.435,exact:true})}
for(const [id,leg]of [['rg','big'],['vg','early']]){
 const run=(a,c=context)=>largeOrSmall(profiles[a],leg,0,[],30,.46,c,levels)
 assert.equal(run(id).order.maxPrice,.41)
 assert.equal(run(id).margin,.02)
 assert.equal(run(id,{...context,frame:()=>({p:.431,exact:true})}).hold,'edge')
 for(const v of [id+'20',id+'rx15',id+'rx20',...(id==='vg'?['vgNear']:[])]){
  assert.equal(run(v).hold,'edge')
  const z=run(v,{...context,frame:()=>({p:.7,exact:true})})
  assert.equal(z.margin,.045);assert.equal(z.order.maxPrice,.4)
 }
}
const move={sec:160,move:3}
const mom=p=>momentum(profiles.tickFair,[],move,0,levels,()=>({p,exact:true}),m)
assert.equal(mom(.421).hold,'edge');assert.equal(mom(.423).margin,.01)
assert.equal(mom(.60).order.maxPrice,.42)
for(const tickSize of [.01,.005,.0025,.001,.0001])for(const rate of [0,.01,.05,.1]){
 const z=priceGate({side:1,order:{shares:10,maxPrice:.46}},levels,{...m,tickSize,rate},{p:.543,exact:true},.02,true)
 const px=z.order.maxPrice
 assert(px<=.46&&Math.abs(px/tickSize-Math.round(px/tickSize))<1e-8)
 assert(.457-px-fee(px,1,rate)>=.005-1e-9)
}
const tape=new Tape()
for(let sec=-320;sec<=299;sec++){
 const t=start+sec*1000,p=sec<280?70000:69990
 tape.put(t,p,t)
 tape.oracle(t,tape.mean(t,60)||70000,t)
 if([185,240,241,262,285,296,299].includes(sec)){
  const a=frame(m,tape,t+20),b=tape.frame(k,t+20)
  assert.equal(a.up,b.p);assert.equal(a.avg,b.avg)
  assert.equal(frame({...m,period:900,end:k+900},tape,t+20,true).up,
   normcdf((p+tape.reports.get(t).p-tape.mean(t,60)-70000)/(tape.volatility(t).sigma*p*Math.sqrt(900-sec))))
 }
}
assert.equal(frame(m,tape,end).up,null)
assert.equal(frame(m,tape,end-9000),null)
assert.equal(frame(m,tape,end-200).final,null)
tape.oracle(end,70000,end+1)
assert.equal(closingSide(tape,m,end),null);assert.equal(closingSide(tape,m,end+1),0)
tape.candles.delete(end-21000)
assert.equal(frame(m,tape,end-200),null)
const pos={qty:[0,0],basis:[0,0],spent:0}
const book=(ask=.50)=>({cursors:[{seq:2},{seq:2}],books:[ask,+(1.01-ask).toFixed(3)].map(ask=>{
 const bid=+(ask-.01).toFixed(3)
 return {bid,ask,BUY:new Map([[bid,0]]),SELL:new Map([[ask,40]])}
})})
const b=book()
for(const [id,fn]of [['bone',propose],['gridT',propose],['turn',lab]]){
 const plan=up=>fn(id,m,{sec:45,up},b.books,pos,start+45000)
 for(const p of [null,undefined,NaN,.5,.5274,1.1])assert.equal(plan(p).length,0,id)
 assert.equal(plan(.5275)[0].px,.50)
 for(const p of [.2,.7]){
  const choices=plan(p)
  assert.equal(choices.length,1);assert.equal(choices[0].side,p>.5?0:1)
  assert.equal(choices[0].passive,false)
 }
}
assert.equal(takerEntry({...m,rate:.1},{up:.53,sec:40},b.books,()=>true,.93),null)
assert(lab('turn',m,{up:null,sec:35},b.books,{...pos,qty:[8,0]},start+35000)[0].sell)
const plan=(sec,up,final=null,accepting=true,ask=.99)=>{
 const z=book(ask)
 return propose('shark',m,{sec,up,final,accepting},z.books,pos,start+sec*1000)
}
for(const sec of [284.99,299.9,300,320])assert.equal(plan(sec,1).length,0)
assert.equal(plan(285,.99499).length,0)
assert.equal(plan(285,.995)[0].px,.99)
assert.equal(plan(295,.997,null,false).length,0)
assert.equal(plan(295,.995,null,true,.999).length,0)
assert.equal(plan(295,1,null,true,1).length,0)
assert.equal(plan(300.4,null,0)[0].side,0)
assert.equal(plan(308,null,0,false).length,0)
assert.equal(plan(320,null,0).length,0)
const gate=new MarketGate(()=>start+290000,async()=>resp({condition_id:m.condition,accepting_orders:true,active:true},30))
gate.open(m);gate.nextAudit=Infinity;await gate.poll(m,start+290000)
assert.equal(gate.acceptedAt,0)
const log=[],rec=(p,ms,k,v)=>log.push([k,v])
assert.deepEqual([...guarded].sort(),['grid','mo','tms'])
for(const id of guarded){
 const a=initial(),t=start+45000,ctx={sec:45,up:.5,refSpot:10000}
 tick(a,id,m,ctx,b,t,rec);tick(a,id,m,ctx,b,t+180,rec)
 const p=a.markets[m.slug]
 assert(p.orders.every(o=>o.live&&o.refSpot===10000))
 assert(p.orders.some(o=>o.side===0)&&p.orders.some(o=>o.side===1))
 watchOrders(a,p,9997.51,t+200,rec);assert(!p.orders.some(o=>o.cancelAt))
 watchOrders(a,p,9997.5,t+220,rec)
 assert(p.orders.filter(o=>o.side===0).every(o=>o.cancelAt===t+270))
 assert(!p.orders.some(o=>o.side===1&&o.cancelAt))
 const e={ms:t+269,price:.4,i:0,q:5,uid:'before'}
 assert(printFill(a,id,m,e,t+285,rec))
 assert(!printFill(a,id,m,{...e,ms:t+270,uid:'after'},t+289,rec))
 const cash=risk(a).free
 tick(a,id,m,ctx,b,t+1771,rec)
 assert(!p.orders.some(o=>o.side===0));assert(risk(a).free>cash)
}
const ask={side:0,sell:true,deadline:end,refSpot:10000,passive:true}
watchOrders({}, {orders:[ask]},10002.5,start,rec);assert.equal(ask.cancelAt,start+50)
const feed=[],spot=new TradeSpot(p=>feed.push(p),()=>{})
for(const id of [1,1,2,4])spot.read({s:'BTCUSDT',e:'trade',p:'70000',t:id,T:start+id},start+10)
assert.equal(spot.price(start+500),70000);assert.equal(spot.price(start+1510),null)
assert(feed.includes(null))
// A quiet book for 1.5s invalidates the quote, not the healthy transport.
let reconnects=0
spot.socket={onclose(){reconnects++}}
spot.opened=start-30000
spot.tick(start+1600)
assert.equal(spot.price(start+1600),null)
assert.equal(reconnects,0)
spot.tick(start+12011)
assert.equal(reconnects,1)
console.log('PASS missed WS, REST retry/restart/race, conflict, caps, frozen controls, TWAP, takers, Sharky, maker latency')

