import assert from 'node:assert/strict'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import fs from 'node:fs'
import {Store} from '../opt/pulse-traders/store.mjs'
import {day,tick,initial,cancel,risk,trade,printFill,resolve,check} from '../opt/pulse-traders/engine.mjs'
import {propose,ids,frame} from '../opt/pulse-traders/rules.mjs'
import {targets,resolved} from '../opt/pulse-traders/markets.mjs'
const t=1797789600, t0=t*1000
const m={slug:'btc-updown-5m-'+t,period:300,start:t,end:t+300,tokens:['up','down'],rate:.05,tickSize:.01,min:5,condition:'yes'}
const ctx=(s=60)=>({sec:s,up:.64,mom:1,z:2,final:null})
function market(b=.43,a=.44,vol=20){
 const sides=[[b,a],[+(1-a).toFixed(3),+(1-b).toFixed(3)]]
 return {cursors:[{seq:5},{seq:5}],books:sides.map(([bid,ask])=>({bid,ask,BUY:new Map([[bid,vol]]),SELL:new Map([[ask,vol]])}))}
}
const pos={qty:[0,0],basis:[0,0],spent:0}
const plan=(id,s,b,a,p=300,more={},state=pos)=>propose(id,{...m,period:p,end:t+p,...(s>300&&p===300?{tickSize:.001}:{})},{...ctx(s),...more},market(b,a).books,state,t0+s*1000)
for(const [id,s,b,a,p=300,x={}]of [['mo',55,.47,.48],['rat',70,.14,.15],['egh',601,.48,.49,900],['shark',310,.998,.999,300,{final:0,accepting:true}],['grid',45,.46,.47],['gridT',74,.46,.47],['wex',-35,.48,.49,900],['dust',12,.42,.43],['purple',85,.7,.71],['tms',30,.46,.47],['bone',43,.49,.5],['pre',-49,.48,.49],['zer',60,.43,.44]]){
 const z=plan(id,s,b,a,p,x)
 assert(z.length>0,id)
 assert(z.every(o=>o.qty>=m.min))
}
assert(!plan('shark',310,.998,.999).length)
assert(!plan('shark',308,.998,.999,300,{final:0}).length)
assert(!plan('shark',310,.998,.999,300,{final:null,accepting:true}).length)
assert(plan('shark',308,.998,.999,300,{final:0,accepting:true}).length)
assert(!plan('bone',-43,.49,.5).length)
assert(!plan('rat',225,.1,.11).length)
assert(!plan('zer',121,.42,.43).length)
assert(!plan('bone',-53,.49,.5).length)
assert(!plan('pre',0,.49,.5).length)
assert(plan('wex',471,.15,.16,900,{}, {...pos,qty:[20,0]})[0].sell)
assert(plan('egh',689,.41,.42,900,{}, {...pos,qty:[10,0],basis:[4.7,0]})[0].px<=.5)
assert.equal(targets(t0,t).size,4)
const rec=()=>{},at=t0+60000
const book=market()
const start=(id='zer')=>{let a=initial();tick(a,id,m,ctx(),book,at,rec);return a}
const fire=(a,n,b=book,id='zer')=>tick(a,id,m,ctx(),b,at+n,rec)
const seen=(n,q,i=0)=>({ms:at+n,q,i,price:.43,uid:'tx'+n})
const z=start();fire(z,174);assert.equal(z.markets[m.slug].orders[0].live,0)
fire(z,175);const p=z.markets[m.slug]
assert.equal(p.orders[0].ahead,20)
assert(!printFill(z,'zer',m,seen(172,100),at+181,rec))
assert(!printFill(z,'zer',m,seen(182,10),at+182,rec))
assert.equal(p.orders[0].ahead,10)
assert(printFill(z,'zer',m,seen(192,13),at+192,rec))
assert.equal(p.qty[0],3);assert.equal(p.spent,1.29)
assert(printFill(z,'zer',m,seen(201,200),at+201,rec))
assert.equal(p.qty[0],50);assert.equal(z.filled,1);assert.equal(z.fees,0);assert.equal(risk(z).free,4092.5)
assert.deepEqual(resolve(z,m.slug,0,t0+320000,rec),[t+300,28.5,1])
assert.equal(z.total,28.5)
assert.throws(()=>resolve(z,m.slug,0,t0+340000,rec))
const e={market:m.condition,asset_id:'up',timestamp:at,price:.43,size:10,side:'SELL',event_type:'last_trade_price'}
assert.equal(trade(m,e,at).uid,trade(m,{...e,asset_id:'down',side:'BUY',price:.57},at).uid)
assert(!trade(m,e,at+5000));assert(!trade(m,{...e,market:'no'},at))
const o=start()
fire(o,190,market(.42,.43))
assert.equal(o.miss,1);assert.equal(o.filled,0);assert.equal(risk(o).free,4114)
let r=start();cancel(r,r.markets[m.slug],'disconnect',at+23,rec);assert.equal(risk(r).free,4114)
r=initial();r.total=-205;r.day=day(at);r.dayNet=-205
fire(r,0);assert.equal(r.attempts,0);assert.equal(r.reason,'daily')
const fresh=market(.43,.44,12)
for(const side of [...fresh.books,...book.books]){side.t=at+141;side.rx=at+163}
let v=start('gridT');fire(v,175,fresh,'gridT')
assert.deepEqual(v.markets[m.slug].qty,[6,0])
assert.equal(v.taker,1);assert.equal(v.fees,.07392)
const payout=resolve(v,m.slug,1,t0+330000,rec)[1]
assert(Math.abs(payout+v.fees+6*.44)<1e-6)
const cfg={paper:true,deposit:4114,delay:175,start:t,version:1}
const dir=fs.mkdtempSync(join(tmpdir(),'pulse-ledger-'))
const sql=join(dir,'paper.sqlite')
let db=new Store(sql,cfg,t0)
for(const id of ['gridT','zer']){
 tick(db.a[id],id,m,ctx(),book,at,db.rec(id))
 tick(db.a[id],id,m,ctx(),book,at+175,db.rec(id))
 if(id==='gridT')assert.equal(db.a[id].taker,1)
}
db.flush();db.db.close()
db=new Store(sql,cfg,at+5000)
assert.equal(db.status('zer',at+5000).orders,0);assert.equal(db.status('gridT',at+5000).pending,1)
db.finish(m,0,t0+320000);db.db.close()
db=new Store(sql,cfg,t0+320001)
assert.equal(db.series.gridT.get(m.end)[2],1);assert.equal(db.a.gridT.filled,1)
assert.equal(db.db.prepare('pragma quick_check').get().quick_check,'ok')
db.db.close()
for(const x of ['paper.sqlite','paper.sqlite-shm','paper.sqlite-wal'])if(fs.existsSync(join(dir,x)))fs.unlinkSync(join(dir,x))
fs.rmdirSync(dir)
assert.equal(resolved(m,{slug:m.slug,conditionId:'yes',closed:false}),null)
console.log('PASS',ids.length,'policies, times, postOnly, queue, partial, cash, risk, timeouts, mirrored print, fees, restart, outcome')
