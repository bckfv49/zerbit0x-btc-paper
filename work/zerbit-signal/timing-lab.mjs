import fs from 'node:fs';
import path from 'node:path';
import {gunzipSync} from 'node:zlib';
import assert from 'node:assert/strict';
import {ARCHIVE,START,SPLIT,END,loadSpot,loadOracle,inputMarket,pairAt} from './market-input.mjs';
import {bankroll,reader,sweep,paperPolicy,chooseIntent} from './strategy.mjs';

const day9=END-86400;
const phase=process.argv[2]??'train';
const ranges={train:[START,SPLIT],holdout:[SPLIT,day9],oracle:[day9,END],fresh:[END,END+86400]};
assert(ranges[phase]);
const [from,to]=ranges[phase];
const exact=phase==='oracle';
const feed=exact?loadOracle():loadSpot(from-86400,to);
const read=reader(feed);
const prices=feed.x,recv=feed.rx;
const marketMeta=JSON.parse(fs.readFileSync(path.join(ARCHIVE,'markets.json'))).filter(m=>m.start>=from&&m.start<to);
const wallet=JSON.parse(fs.readFileSync('work/zerbit-history/normalized-5m.json')).filter(t=>t.window>=from&&t.window<to&&t.role==='taker'&&t.side==='BUY');
const allWallet=new Map();
for(const row of wallet)(allWallet.get(row.window)??allWallet.set(row.window,[]).get(row.window)).push(row);

// Freeze the primary variants before opening the Dec 10 data.
const configs=[
  {id:'control-none'},
  {id:'current',baseline:true},
  {id:'timer-80',early:'timer',late:'none'},
  {id:'fresh-cross',early:'cross',late:'none'},
  {id:'fast-reversal',early:'reversal',late:'reversal'},
  {id:'bid-pressure',early:'pressure',late:'pressure'},
  {id:'edge-filter',early:'edge',late:'edge'},
  {id:'edge-and-lock',early:'edge',late:'lock'},
  {id:'fast-reversal-2s',early:'reversal',late:'reversal',delay:2000},
  {id:'edge-filter-2s',early:'edge',late:'edge',delay:2000},
  // Follow-up prompted by the matched-fill diagnostic. Treat all results as exploratory.
  {id:'momentum-50-only',early:'momentum',late:'none',exploratory:true},
  {id:'momentum-50-and-5',early:'momentum',late:'momentum',exploratory:true},
  {id:'momentum-50-and-5-2s',early:'momentum',late:'momentum',delay:2000,exploratory:true},
];
const models=configs.map(c=>({config:c,events:[],unfilled:0,entered:0,matches:0,closeMatches:0,matchSide:0,gaps:[]}));
const dataStats={archive:0,earlyBook:0,lateBook:0,earlyCasesWithControl:0,lateCasesWithControl:0,preciseWalletTradesUsed:0};
const tests={early:{},late:{}};

function value(ms){
  const second=Math.floor(ms/1000);
  for(let t=second;t>=second-4;t--){
    const i=t-feed.first;
    if(i>=0&&i<prices.length&&recv[i]<=ms&&Number.isFinite(prices[i]))return prices[i];
  }
  return NaN;
}
const move=(a,b)=>10000*(a/b-1);
function currentStats(m,book,f,offset,lag5){
  const at=m.start*1000+offset;
  const current=value(at),s3=move(current,value(at-3000)),s12=move(value(at-3000),value(at-15000));
  return book.map((q,side)=>{
    const ask=q[3][0][0],bid=q[1]??0,qAsk=q[3][0][1],qBid=q[2];
    const prev=lag5?.[side][3][0][0]??null;
    const edge=f?(side===0?f.p:1-f.p)-ask-m.fee*ask*(1-ask):NaN;
    const direction=side===0?1:-1;
    return {ask,bid,edge,fav:ask<=book[1-side][3][0][0],prev,fast:s3*direction,prior:s12*direction,
      imbalance:qAsk+qBid>0?qBid/(qAsk+qBid):NaN,contra:f?f.moveBps*direction<0:false};
  });
}
const testsFor={
  early:{
    'crossed 46c in 5s':x=>x.prev==null?null:x.prev>.46&&x.ask<=.46,
    'price went down >= 3c in 5s':x=>x.prev==null?null:x.prev-x.ask>=.03-1e-8,
    'fast BTC >= 1 bp toward side':x=>Number.isFinite(x.fast)?x.fast>=1:null,
    'reversal after contrary 12s':x=>Number.isFinite(x.fast+x.prior)?x.fast>=1&&x.prior<=-.5:null,
    'top bid depth >= 65%':x=>x.imbalance>=.65,
    'model edge >= 4c':x=>Number.isFinite(x.edge)?x.edge>=.04:null,
  },
  late:{
    'price went down >= 3c in 5s':x=>x.prev==null?null:x.prev-x.ask>=.03-1e-8,
    'fast BTC >= 1 bp toward side':x=>Number.isFinite(x.fast)?x.fast>=1:null,
    'reversal after contrary 12s':x=>Number.isFinite(x.fast+x.prior)?x.fast>=1&&x.prior<=-.5:null,
    'top bid depth >= 65%':x=>x.imbalance>=.65,
    'model edge >= 4c':x=>Number.isFinite(x.edge)?x.edge>=.04:null,
  },
};
function offsetOf(data,row){
  const stamp=exact?data.walletTimes?.[row.tx]:null;
  return stamp!=null?stamp-250:row.elapsed*1000-3000;
}

for(const m of marketMeta){
  let data;
  if(exact){const file=path.join(ARCHIVE,'dec09','compact',`${m.start}.json.gz`);if(fs.existsSync(file))data=JSON.parse(gunzipSync(fs.readFileSync(file)));}
  else data=inputMarket(m);
  if(!data?.book?.every(b=>b.length))continue;
  dataStats.archive++;
  const feature=read.window(m.start),base=m.start*1000;
  const actual=allWallet.get(m.start)??[];
  const relevant=actual.filter(r=>r.sizeClass==='50 shares'||r.sizeClass==='5 USD');
  const timeFor=r=>offsetOf(data,r);

  if(phase!=='fresh')for(const row of relevant){
    const type=row.sizeClass==='50 shares'?'early':'late';
    const t=timeFor(row);
    if(type==='early'?(t<10000||t>=150000):(t<150000||t>290000))continue;
    const actualBook=pairAt(data.book,t);
    if(!actualBook)continue;
    const side=row.outcome==='Up'?0:1;
    const here=currentStats(m,actualBook,feature(base+t),t,pairAt(data.book,t-5000))[side];
    let control=null;
    // Same market, side and phase, close ask price. No wallet action nearby.
    for(const delta of [-15,15,-25,25,-35,35,-45,45,-55,55]){
      const u=t+delta*1000;
      if(type==='early'?(u<10000||u>=150000):(u<150000||u>290000))continue;
      if(relevant.some(r=>Math.abs(timeFor(r)-u)<6500))continue;
      const otherBook=pairAt(data.book,u);
      if(!otherBook||Math.abs(otherBook[side][3][0][0]-here.ask)>.04||
         type==='early'&&otherBook[side][3][0][0]>.46)continue;
      control=currentStats(m,otherBook,feature(base+u),u,pairAt(data.book,u-5000))[side];
      break;
    }
    if(!control)continue;
    dataStats[type==='early'?'earlyCasesWithControl':'lateCasesWithControl']++;
    dataStats.preciseWalletTradesUsed+=Number(exact&&data.walletTimes?.[row.tx]!=null);
    for(const [name,fn] of Object.entries(testsFor[type])){
      const a=fn(here),b=fn(control);if(a==null||b==null)continue;
      const r=tests[type][name]??={matched:0,atEntry:0,atControl:0};
      r.matched++;r.atEntry+=Number(a);r.atControl+=Number(b);
    }
  }

  const timeline=Array.from({length:291},(_,sec)=>{
    const t=sec*1000,book=pairAt(data.book,t);
    if(!book||sec<10)return null;
    const f=feature(base+t);
    return {book,f,stats:currentStats(m,book,f,t,pairAt(data.book,t-5000))};
  });
  if(timeline.slice(10,150).some(Boolean))dataStats.earlyBook++;
  if(timeline.slice(150).some(Boolean))dataStats.lateBook++;
  const target=actual.find(x=>x.sizeClass==='50 shares'&&x.elapsed<150);
  for(const model of models){
    const c=model.config;
    if(c.id==='control-none')continue;
    const delay=c.delay??750;
    let opened=false,adds=0,lastAdd=-Infinity,lastAttempt=-Infinity,first=null;
    const position=[0,0];
    const fills=[];
    for(let sec=10;sec<=290;sec++){
      const x=timeline[sec];
      if(!x||sec-lastAttempt<2)continue;
      const {book,f,stats}=x;
      let intent=null;
      if(c.baseline){
        intent=chooseIntent({book,features:f,sec,rates:m.fee,position,opened,lastAdd,adds},paperPolicy);
      }else if(sec<150&&!opened){
        for(const [side,v] of stats.entries()){
          if(!v.fav||v.ask>.46)continue;
          const enter=c.early==='timer'?sec>=80:
            c.early==='cross'?v.prev!=null&&v.prev>.46:
            c.early==='momentum'?v.fast>=1:
            c.early==='reversal'?v.contra&&v.ask>=.30&&v.fast>=1&&v.prior<=-.5:
            c.early==='pressure'?v.imbalance>=.65&&v.prev!=null&&v.prev-v.ask>=.02-1e-8:
            c.early==='edge'?v.edge>=.04:false;
          if(enter&&sweep(book[side][3],{shares:50,maxPrice:.46},m.fee)){intent={side,kind:'opening',shares:50,maxPrice:.46};break;}
        }
      }else if(sec>=150&&adds<2&&sec-lastAdd>=20){
        const choices=[];
        for(const [side,v] of stats.entries()){
          if(v.ask>.90)continue;
          const maxPrice=Math.min(.90,v.ask+.02);
          const q=sweep(book[side][3],{dollars:5,maxPrice},m.fee);
          if(!q||q.qty+1e-8<m.minShares)continue;
          const lock=Math.min(position[side]+q.qty,position[1-side])-Math.min(...position)-q.cost;
          const score=c.late==='momentum'&&v.fast>=1?v.fast:
            c.late==='reversal'&&v.fav&&v.ask>=.20&&v.fast>=1&&v.prior<=-.5?v.fast:
            c.late==='pressure'&&v.fav&&v.imbalance>=.65&&v.prev!=null&&v.prev-v.ask>=.02-1e-8?v.imbalance:
            c.late==='edge'&&f?((side===0?f.p:1-f.p)-q.cost/q.qty)>=.04?(side===0?f.p:1-f.p)-q.cost/q.qty:-Infinity:
            c.late==='lock'&&lock>=.15?lock:-Infinity;
          if(Number.isFinite(score))choices.push({side,kind:'addition',dollars:5,maxPrice,score});
        }
        intent=choices.sort((a,b)=>b.score-a.score)[0]??null;
      }
      if(!intent)continue;
      lastAttempt=sec;
      const t=sec*1000+delay;
      const next=pairAt(data.book,t);
      const q=next&&sweep(next[intent.side][3],intent,m.fee);
      if(!q||q.qty+1e-8<m.minShares){model.unfilled++;continue;}
      // Recheck the virtual hedge on the arrival ladder, alongside the price cap.
      if(c.late==='lock'&&intent.kind==='addition'&&Math.min(position[intent.side]+q.qty,position[1-intent.side])-Math.min(...position)-q.cost<.15){model.unfilled++;continue;}
      const reusedArrivalSnapshot=next[intent.side][0]===book[intent.side][0];
      fills.push({...q,t:base+t,kind:intent.kind,type:'fill',side:intent.side,market:m.start,reusedArrivalSnapshot});
      position[intent.side]+=q.qty;
      if(intent.kind==='opening'){opened=true;first={side:intent.side,t};}
      else {adds++;lastAdd=sec;}
    }
    if(first){
      model.entered++;
      if(target){
        model.matches++;
        const gap=Math.abs(first.t-timeFor(target))/1000;
        model.gaps.push(gap);
        if(first.side===(target.outcome==='Up'?0:1)){
          model.matchSide++;if(gap<=10)model.closeMatches++;
        }
      }
    }
    if(fills.length)model.events.push(...fills,{market:m.start,t:m.settledMs,type:'settled',winner:m.winner});
  }
}

function ledger(model){
  let cash=bankroll,pnl=0,peak=bankroll,dd=0,fees=0,cost=0,fills=0,windows=0,notFunded=0,reusedArrivalSnapshot=0;
  const daily={},fillsByKind={},profitsByKind={};
  const positions=new Map();
  model.events.sort((a,b)=>a.t-b.t||Number(a.type==='settled')-Number(b.type==='settled'));
  for(const e of model.events){
    if(e.type==='fill'){
      if(e.cost>cash+1e-7){notFunded++;continue;}
      cash-=e.cost;fees+=e.fee;cost+=e.cost;fills++;
      reusedArrivalSnapshot+=Number(e.reusedArrivalSnapshot);
      fillsByKind[e.kind]=(fillsByKind[e.kind]??0)+1;
      (positions.get(e.market)??positions.set(e.market,[]).get(e.market)).push(e);
    }else{
      const rows=positions.get(e.market);if(!rows)continue;
      let result=0;
      for(const row of rows){
        const payout=row.side===e.winner?row.qty:0;
        cash+=payout;result+=payout-row.cost;
        profitsByKind[row.kind]=(profitsByKind[row.kind]??0)+payout-row.cost;
      }
      pnl+=result;windows++;positions.delete(e.market);
      peak=Math.max(peak,bankroll+pnl);dd=Math.max(dd,peak-bankroll-pnl);
      const day=new Date(e.t).toISOString().slice(0,10);
      daily[day]=(daily[day]??0)+result;
    }
  }
  assert.equal(positions.size,0);
  assert(Math.abs(cash-bankroll-pnl)<1e-5);
  const gaps=model.gaps.sort((a,b)=>a-b);
  const round=x=>Math.round(x*100)/100;
  const row=Object.fromEntries(Object.entries({cash,pnl,dd,fees,cost}).map(([k,v])=>[k,round(v)]));
  return {id:model.config.id,...row,fills,windows,notFunded,unfilled:model.unfilled,reusedArrivalSnapshot,fillsByKind,profitsByKind,daily,
    timing:{entries:model.entered,walletOverlap:model.matches,sameSide:model.matchSide,within10SecAndSameSide:model.closeMatches,
      medianGapSec:gaps.length?round(gaps[Math.floor(gaps.length/2)]):null}};
}
const strategies=models.map(ledger);
const result={phase,period:[new Date(from*1000),new Date(to*1000)],dataStats,tests,configurations:configs,strategies,
  source:feed.name,bankroll,execution:'Recorded L2 snapshots only, recheck all size and limits after simulated latency, official outcome, no maker fill inference'};
fs.writeFileSync(path.join(ARCHIVE,`timing-lab-${phase}.json`),JSON.stringify(result,null,2));
console.log({phase,dataStats,tests});
console.table(strategies.map(({id,pnl,dd,fees,fills,windows,fillsByKind,timing})=>({id,pnl,dd,fees,fills,windows,
  add:fillsByKind.addition??0,near:timing.within10SecAndSameSide,matched:timing.walletOverlap})));
