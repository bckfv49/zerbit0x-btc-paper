import fs from 'node:fs';
import path from 'node:path';
import {gunzipSync} from 'node:zlib';
import assert from 'node:assert/strict';
import {readMarkets,pairAfter,observedAt,ARCHIVE,START,SPLIT,END,loadSpot,loadOracle,inputMarket,pairAt} from './market-input.mjs';
import {bankroll,reader,paperPolicy,chooseIntent,makerIntent,sweep} from './strategy.mjs';

const phase=process.argv[2]??'train';
assert(['train','test','fullbook-spot','fullbook-oracle'].includes(phase));
const single=phase.startsWith('fullbook');
const exactOracle=phase==='fullbook-oracle';
const fullDay=Date.parse('2026-12-09T00:00Z')/1000;
const start=phase==='train'?START:single?fullDay:SPLIT;
const stop=phase==='train'?SPLIT:single?END:fullDay;
const source=exactOracle?loadOracle():loadSpot();
const price=reader(source);
const markets=readMarkets().filter(m=>m.start>=start&&m.start<stop);
const copies=single?[false,true]:[false];
const variants=[
  {...paperPolicy,maker:false},
  {...paperPolicy,id:'cheapest-no-bounce',early:'cheap',late:'cheap'},
  {...paperPolicy,id:'cheapest-opening-only',early:'cheap',late:'none'},
  {...paperPolicy,id:'TWAP-value',early:'fair',late:'fair'},
  {...paperPolicy,id:'spot-favourite',early:'follow',late:'follow'},
  {...paperPolicy,id:'hybrid-hedge',early:'bounce',late:'hedge'},
  {...paperPolicy,id:'cheap-bounce-delay-2s',delayMs:2000},
];
if(single)for(const enabled of copies)if(enabled)variants.push({...paperPolicy,id:'cheap-bounce-with-passive',maker:true});

const history=JSON.parse(fs.readFileSync('work/zerbit-history/normalized-5m.json')).filter(t=>t.side==='BUY'&&t.ts>=start&&t.ts<stop);
const byStart=new Map();
for(const h of history)(byStart.get(h.window)??byStart.set(h.window,[]).get(h.window)).push(h);

const output=new Map(variants.map(v=>[v.id,{policy:v,events:[],unfilled:0,sameEarly:0,compareEarly:0,sameLate:0,compareLate:0,absoluteEarlyGap:[],makerPosts:0}]));
const coverage={archivedMarkets:0,availableEarly:0,availableLate:0,walletMarkets:0,walletPnlUSD:0};
function unfold(qty){return Math.round(qty*1e6)/1e6;}
function syntheticFill({filled,t,side,kind}){return {t,side,kind,...filled,qty:unfold(filled.qty)};}

for(const m of markets){
  let data;
  if(single){const file=path.join(ARCHIVE,'dec09','compact',`${m.start}.json.gz`);if(fs.existsSync(file))data=JSON.parse(gunzipSync(fs.readFileSync(file)));}
  else data=inputMarket(m);
  if(!data?.book?.every(b=>b.length))continue;
  coverage.archivedMarkets++;
  const f=price.window(m.start),base=m.start*1000;
  const timeline=Array.from({length:300},(_,i)=>({book:pairAt(data.book,i*1000),feature:null,stamped:false}));
  if(timeline.slice(10,150).some(x=>x.book))coverage.availableEarly++;
  if(timeline.slice(150,291).some(x=>x.book))coverage.availableLate++;
  const actual=byStart.get(m.start)??[];
  if(actual.length){coverage.walletMarkets++;coverage.walletPnlUSD+=actual.reduce((s,t)=>s+(t.outcome===(m.winner===0?'Up':'Down')?t.qty:0)-t.net,0);}

  for(const policy of variants){
    const result=output.get(policy.id);
    let opening=false,adds=0,lastAdd=-Infinity,lastAttempt=-Infinity,rest=null,pendingUntil=0;
    const pos=[0,0],fills=[];
    const onFill=(filled,t,side,kind)=>{const x=syntheticFill({filled,t,side,kind});pos[side]+=x.qty;fills.push(x);};
    const tape=policy.maker?data.prints.map(q=>q.slice()):[[],[]];
    const indices=[0,0];
    for(let sec=policy.first;sec<=policy.last;sec++){
      const {book}=timeline[sec];
      if(sec*1000<pendingUntil)continue;
      if(rest){
        const q=tape[rest.side];
        for(let i=indices[rest.side];i<q.length&&q[i][0]<=sec*1000;i=++indices[rest.side]){
          const [ms,p,n]=q[i];
          if(ms<=rest.since||ms>rest.until||rest.remaining<=1e-8||p>=rest.price)continue;
          // A sell strictly through our limit is a conservative proxy. This is still paper, with unknown queue state.
          const qty=Math.min(rest.remaining,n);
          const cost=rest.price*qty;
          onFill({qty,gross:cost,fee:0,cost,price:rest.price},base+ms,rest.side,'maker');
          rest.remaining-=qty;opening=true;
        }
        if(sec*1000>=rest.until||rest.remaining<=1e-8||!book)rest=null;
      }
      if(!book||sec-lastAttempt<2)continue;
      if(!timeline[sec].stamped){timeline[sec].feature=f(base+sec*1000);timeline[sec].stamped=true;}
      const features=timeline[sec].feature;
      if(!features&&policy.early!=='cheap')continue;
      const state={book,features,sec,rates:m.fee,position:pos,opened:opening,lastAdd,adds};
      if(rest&&rest.remaining<50)continue;
      const intent=chooseIntent(state,policy);
      if(intent){
        const t=sec*1000+policy.delayMs;
        const next=pairAfter(data.book,t);
        pendingUntil=next?observedAt(next):t+2500;
        const filled=next?sweep(next[intent.side][3],intent,m.fee):null;
        lastAttempt=sec;
        if(!filled){result.unfilled++;continue;}
        if(intent.kind==='opening'){opening=true;rest=null;}
        else {adds++;lastAdd=sec;}
        onFill(filled,base+pendingUntil,intent.side,intent.kind);
      }else if(policy.maker&&!rest){
        const limit=makerIntent(state,policy);
        if(!limit)continue;
        const arrival=sec*1000+policy.delayMs,working=pairAfter(data.book,arrival);
        pendingUntil=working?observedAt(working):arrival+2500;
        if(!working||working[limit.side][3][0][0]<=limit.price)continue;
        rest={...limit,since:pendingUntil,until:Math.min(sec*1000+policy.makerTtlMs,policy.earlyEnd*1000)};
        result.makerPosts++;
      }
    }
    if(fills.length){
      for(const row of fills)result.events.push({...row,start:m.start,type:'fill'});
      result.events.push({t:m.settledMs,start:m.start,winner:m.winner,type:'settle'});
    }
    const expected=actual.find(x=>x.role==='taker'&&x.sizeClass==='50 shares');
    const ours=fills.find(x=>x.kind==='opening');
    if(expected&&ours){result.compareEarly++;result.sameEarly+=Number(ours.side===(expected.outcome==='Up'?0:1));result.absoluteEarlyGap.push(Math.abs(ours.t/1000-expected.ts));}
    for(const entry of fills.filter(x=>x.kind==='addition')){
      const candidates=actual.filter(x=>x.role==='taker'&&x.sizeClass==='5 USD'&&Math.abs(x.ts-entry.t/1000)<=8).sort((a,b)=>Math.abs(a.ts-entry.t/1000)-Math.abs(b.ts-entry.t/1000));
      if(candidates.length){result.compareLate++;result.sameLate+=Number(entry.side===(candidates[0].outcome==='Up'?0:1));}
    }
  }
}

const rounded=x=>Math.round(x*100)/100;
const summaries=[];
const journals={};
for(const r of output.values()){
  const open=new Map(),dayPnl={},kindFills={};
  let cash=bankroll,realized=0,peak=bankroll,drawdown=0,minCash=bankroll,fees=0,cost=0,wins=0,n=0,skips=0,fills=0,maxExposure=0;
  const events=r.events.sort((a,b)=>a.t-b.t||Number(a.type==='settle')-Number(b.type==='settle')||a.start-b.start);
  const journal=[];
  for(const e of events){
    if(e.type==='fill'){
      if(e.cost>cash){skips++;continue;}
      const p=open.get(e.start)??{cost:0,shares:[0,0]};
      cash-=e.cost;minCash=Math.min(minCash,cash);p.cost+=e.cost;p.shares[e.side]+=e.qty;open.set(e.start,p);cost+=e.cost;fees+=e.fee;fills++;
      kindFills[e.kind]=(kindFills[e.kind]??0)+1;
      maxExposure=Math.max(maxExposure,[...open.values()].reduce((s,q)=>s+q.cost,0));
      journal.push({...e,cash});
    }else{
      const p=open.get(e.start);if(!p)continue;
      const payoff=p.shares[e.winner],pnl=payoff-p.cost;
      cash+=payoff;realized+=pnl;peak=Math.max(peak,bankroll+realized);drawdown=Math.max(drawdown,peak-bankroll-realized);
      open.delete(e.start);wins+=Number(pnl>0);n++;
      const d=new Date(e.t+10800000).toISOString().slice(0,10);
      dayPnl[d]=(dayPnl[d]??0)+pnl;
      journal.push({...e,cash,pnl,payoff,shares:p.shares});
    }
  }
  assert.equal(open.size,0);
  assert(Math.abs(cash-bankroll-realized)<1e-5);
  const sorted=r.absoluteEarlyGap.sort((a,b)=>a-b);
  summaries.push({id:r.policy.id,policy:r.policy,startCash:bankroll,endCash:rounded(cash),pnl:rounded(realized),drawdown:rounded(drawdown),minCash:rounded(minCash),fees:rounded(fees),
    turnover:rounded(cost),maxExposure:rounded(maxExposure),fills,badExecution:r.unfilled,skips,settled:n,wins,kindFills,makerPosts:r.makerPosts,
    earlyDirection:r.compareEarly?[r.sameEarly,r.compareEarly]:null,medianEarlyGapSec:sorted.length?rounded(sorted[Math.floor(sorted.length/2)]):null,
    lateDirection:r.compareLate?[r.sameLate,r.compareLate]:null,dayPnl:Object.fromEntries(Object.entries(dayPnl).map(([k,v])=>[k,rounded(v)]))});
  if(r.policy.id===paperPolicy.id||r.policy.maker)journals[r.policy.id]=journal;
}
const report={phase,start:new Date(start*1000).toISOString(),exclusiveEnd:new Date(stop*1000).toISOString(),
  bitcoin:source.name,book:single?'Outcometick Dec 9 public sample':'MogBot recorded CLOB snapshots',coverage,strategies:summaries};
fs.writeFileSync(path.join(ARCHIVE,`backtest-${phase}.json`),JSON.stringify(report,null,2));
fs.writeFileSync(path.join(ARCHIVE,`journal-${phase}.json`),JSON.stringify(journals));
console.log({phase,coverage});
console.table(summaries.map(({id,endCash,pnl,drawdown,fees,fills,settled,wins,kindFills,earlyDirection,medianEarlyGapSec,lateDirection})=>({id,endCash,pnl,drawdown,fees,fills,settled,wins,kinds:JSON.stringify(kindFills),earlyDirection:earlyDirection?.join('/'),medianEarlyGapSec,lateDirection:lateDirection?.join('/')})));
