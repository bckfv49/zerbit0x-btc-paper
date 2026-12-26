import assert from 'node:assert/strict'
import {Quality,wsWinner,closingSide,clobWinner} from '../opt/pulse-traders/quality.mjs'
import {Store} from '../opt/pulse-traders-lab/store.mjs'
import {issue,tick,printFill} from '../opt/pulse-traders-lab/engine.mjs'
// Public market outcome. Only fields used by the verifier are retained.
const v={"event_type":"market_resolved","market":"0x0119db0a6512d3efcda13746e24c88ee52000000000000000000000000000000","timestamp":"1797791729686","assets_ids":["497995787896426599817654235917195103382558877901436668955949474202316177408","497995787896426599817654235917195103382558877901436668955949474202316177409"],"winning_asset_id":"497995787896426599817654235917195103382558877901436668955949474202316177409","winning_outcome":"Down"}
const s=1797791400,t=s*1000
const m={slug:'btc-updown-5m-'+s,period:300,start:s,end:s+300,tokens:v.assets_ids,rate:.05,tickSize:.01,min:5,condition:v.market}
const cfg={paper:true,version:1,start:s-600,deposit:4114,delay:175}
const time=+v.timestamp+10
assert.equal(wsWinner(m,v,time),1)
for(const obj of [{winning_asset_id:'xxx'},{winning_outcome:'Up'},{market:'bad'},{timestamp:t}]){
 assert.equal(wsWinner(m,{...v,...obj},time),null)
}
const snap={market_slug:m.slug,condition_id:m.condition,closed:true,accepting_orders:false,tokens:[{outcome:'Down',winner:true,price:1},{outcome:'Up',winner:false,price:0}]}
assert.equal(clobWinner(m,snap,time),1)
assert.equal(clobWinner(m,{...snap,closed:false},time),null)
const tape={reports:new Map([[t,{p:110,at:t+100}],[t+300000,{p:109,at:t+301000}]])}
assert.equal(closingSide(tape,m,t+300999),null)
assert.equal(closingSide(tape,m,t+301000),1)
tape.reports.get(t+300000).p=110
assert.equal(closingSide(tape,m,t+303000),0)
tape.reports.delete(t);m.official=110
assert.equal(closingSide(tape,m,t+303000),null)
const db=new Store(':memory:',cfg,t-410000)
const book={ready:()=>true,age:()=>1,books:[]}
const channels=new Map([[m.slug,{req:m,book}]])
const record=(tm,p)=>book.books=[{t:tm,rx:tm,bid:p-.01,ask:p+.01}]
const q=new Quality(db,channels,t)
record(t,.5)
for(const [id,sell]of [['z46',false],['turn',true]])q.observe(id,m,t,'fill',{price:sell?.51:.49,maker:true,side:0,q:5,sell})
q.measure(t+5000)
assert(!q.report('turn',t).marks[5].n)
record(t+5100,.46);q.measure(t+5150)
const x=q.report('z46',t).marks[5]
assert.deepEqual([x.n,x.mark,x.move,x.bad],[1,-3,-4,100])
assert.equal(q.report('turn',t).marks[5].move,4)
q.measure(t+15501)
assert.equal(q.report('turn',t).marks[15].miss,1)
db.flush(t+15800)
const q2=new Quality(db,channels,t+15888)
record(t+30020,.55);q2.measure(t+30050)
assert.equal(q2.report('z46',t).marks[30].move,5)
assert.equal(q2.report('z46',t).marks[15].n,0)
assert(issue(db.a.split,m,t-400000,db.rec('split')))
const b={cursors:[{seq:5},{seq:5}],books:[{bid:.46,ask:.47,SELL:new Map(),BUY:new Map()},{bid:.53,ask:.54,SELL:new Map(),BUY:new Map()}]}
for(const n of [10,10.2])for(const id of ['turn','split']){
 if(id==='turn'){b.books[0].SELL.set(.47,50);b.books[1].SELL.set(.54,50)}
 for(const side of b.books)side.t=side.rx=t+n*1000-5
 tick(db.a[id],id,m,{sec:n,up:.64},b,t+n*1000,db.rec(id))
}
printFill(db.a.split,'split',m,{i:1,q:55,ms:t+11000,price:.53,uid:'u'},t+11000,db.rec('split'))
db.flush(t+11100)
assert.equal(db.status('turn',t+11100).pending,1)
assert(q2.confirm(m,1,'ws',time));q2.release(time)
assert.equal(db.status('turn',time).pending,0)
assert.equal(db.status('split',time).locked,50)
const q3=new Quality(db,channels,time+100)
q3.release(time+4999);assert.equal(db.status('split',time).locked,50)
q3.release(time+5000)
assert.equal(db.status('split',time).locked,0)
let c=q3.report('split',time).capital
assert.equal(c.closed,1);assert.equal(c.oneSide,1);assert.equal(c.sold,5)
assert.equal(c.net,2.35);assert.equal(c.roi,4.7)
assert.equal(q3.s.releases.ws,1)
assert(!q3.confirm(m,1,'clob',time+6000))
assert.deepEqual(new Quality(db,channels,time+6001).s.payouts,{})
db.db.close()
console.log('PASS WS replay, bad identity, tie, TWAP timing, buy and sell markouts, missing quotes, persistence, split one leg, redemption lock, double settlement')
