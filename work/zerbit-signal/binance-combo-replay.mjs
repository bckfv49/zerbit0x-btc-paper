import fs from 'node:fs';
import path from 'node:path';
import {gunzipSync} from 'node:zlib';
import assert from 'node:assert/strict';
import {readMarkets,pairAfter,observedAt,ARCHIVE, START, SPLIT, END, loadOracle, loadSpot, inputMarket, pairAt, lastIndex} from './market-input.mjs';
import {bankroll, reader, sweep, normcdf} from './strategy.mjs';

const day=n=>Date.parse(`${n}T00:00Z`)/1000;
const range={
  aug:[day('2026-08-15'),day('2026-08-22')],nov:[day('2026-11-17'),day('2026-11-20')],training:[START,SPLIT],validation:[SPLIT,END-86400],exact:[END-86400,END],previous:[END,END+86400],
  unseen:[day('2026-11-20'),START],latest:[END+86400,END+86400+8*3600+20*60],
};
const phase=process.argv[2];
assert(range[phase]);
const [from,to]=range[phase],exact=phase==='exact';
const dir=t=>t.outcome==='Up'?0:1;
const dollar=5,makerPrice=.46,clip=50;
const round=x=>Math.round(x*100)/100;
const maker=t=>t.role==='maker'&&t.side==='BUY'&&Math.abs(t.price-makerPrice)<1e-5;
const taker=t=>t.role==='taker'&&t.side==='BUY'&&t.sizeClass==='5 USD';
const history=JSON.parse(fs.readFileSync('work/zerbit-history/normalized-5m.json'));
const extraFile=path.join(ARCHIVE,'wallet-dec11.json');
const extra=fs.existsSync(extraFile)?JSON.parse(fs.readFileSync(extraFile)):null;
const walletCoverage=extra?extra.to:1796923844;
const actuals=new Map();
for(const t of [...history,...(extra?.rows??[])]){
  if(t.window>=from&&t.window<to)(actuals.get(t.window)??actuals.set(t.window,[]).get(t.window)).push(t);
}
const allMarkets=readMarkets().filter(m=>m.start>=from&&m.start<to);
const feed=loadSpot(from,to);
const oracle=new Map(),sales=new Map();
const usePrints=phase==='aug'&&process.argv[3]==='prints';
if(false){
  for(let start=from;start<to;start+=86400){
    const date=new Date(start*1000).toISOString().slice(0,10);
    if(usePrints){
      for(const row of fs.readFileSync(path.join(ARCHIVE,'aug',date+'-trades.csv'),'utf8').trim().split(/\r?\n/)){
        const [start,side,time,size]=row.split(',');
        const key=start+':'+(side==='yes'?0:1);
        if(!sales.has(key))sales.set(key,[]);
        sales.get(key).push([+time-start*1000,+size]);
      }
    }
    const filename=exact?path.join(ARCHIVE,'dec09','BTCUSD-twap60s-prices-'+date+'.csv.gz'):path.join(ARCHIVE,'aug',date+'-BTCUSD.csv');
    const content=exact?gunzipSync(fs.readFileSync(filename)).toString():fs.readFileSync(filename,'utf8');
    for(const row of content.trim().split(/\r?\n/).slice(exact?1:0)){
      const fields=row.split(',');
      const [obs,rx,price]=exact?[fields[0],fields[4],fields[1]]:fields;
      if(!/^\d+$/.test(obs)||!/^\d+$/.test(rx))continue;
      const scaled=exact?BigInt(Math.round(Number(price)*1e9))*1000000000n:BigInt(price);
      if(!oracle.has(+obs))oracle.set(+obs,{rx:Math.max(+obs,+rx),price:scaled});
    }
  }
}
function agrees(base,t,side){
  const anchor=oracle.get(base);
  if(!anchor||anchor.rx>t)return false;
  for(let obs=Math.floor(t/1000)*1000;obs>=t-3000;obs-=1000){
    const row=oracle.get(obs);
    if(row&&row.rx<=t)return side===0?row.price>anchor.price:row.price<anchor.price;
  }
  return false;
}
const makerBase={id:'maker-control',leg:'maker',minSec:15,maxSec:75,ttl:25000};
const takerBase={id:'taker-control',leg:'taker',minSec:155,maxSec:255,threshold:2,low:.23,high:.75};
const rtt=[];
function cell(impulse,ask,sec){
  return [impulse<3?'2-3':impulse<=4?'3-4':'>4',
    ask<.35?'23-34':ask<=.60?'35-60':'61-75',
    sec<185?'116-145':sec<=225?'75-115':'45-74'].join('|');
}
const filterPath=path.join(ARCHIVE,'binance-combo-rules.json');
const blocked=fs.existsSync(filterPath)?JSON.parse(fs.readFileSync(filterPath,'utf8')):[];
const variants=[takerBase,...(blocked.length?[{...takerBase,id:'three-factor',combo:true}]:[])];
const cells={};
const buckets={};
function bucket(name,label,win,net){
  const key=name+': '+label;
  const r=buckets[key]??={fills:0,losses:0,pnl:0};
  r.fills++;r.losses+=Number(!win);r.pnl+=net;
}
function upProbability(base,decision){
  const anchor=oracle.get(base);
  if(!anchor||anchor.rx>decision)return null;
  let obs=Math.floor(decision/1000)*1000;
  while(obs>=decision-4000&&!(oracle.get(obs)?.rx<=decision))obs-=1000;
  if(obs<decision-4000)return null;
  const current=oracle.get(obs);
  const horizon=base+300000-obs;
  let n=0,squares=0;
  for(let end=obs-15000;end-horizon>=obs-7200000;end-=Math.max(60000,horizon)){
    const after=oracle.get(end),before=oracle.get(end-horizon);
    if(!(after?.rx<=decision&&before?.rx<=decision))continue;
    const change=Number(after.price-before.price)/1e18;
    squares+=change*change;
    n++;
  }
  if(n<20||squares===0)return null;
  const distance=Number(current.price-anchor.price)/1e18;
  return normcdf(distance/Math.sqrt(squares/n));
}
const imbalance=row=>{
  const volume=levels=>levels.reduce((sum,[,qty])=>sum+qty,0);
  const bid=volume(row[4]),ask=volume(row[5]);
  return (bid-ask)/(bid+ask);
};
const coverage={archived:0,firstWindow:null,lastWindow:null,expected:(to-from)/300,first90s:0,lateBook:0,
  makerWalletWindows:0,takerWalletWindows:0,takerWithNoPreviousMakerWindows:0,makerComparableWalletWindows:0,takerComparableWalletWindows:0};
const runs=variants.map(v=>({variant:v,markets:[],daily:new Map()}));
const marketReader=reader(feed);

function value(ms){
  const second=Math.floor(ms/1000);
  for(let t=second;t>=second-4;t--){
    const i=t-feed.first;
    if(feed.rx[i]<=ms&&Number.isFinite(feed.x[i]))return feed.x[i];
  }
  return NaN;
}

const bps=(a,b)=>10000*(a/b-1);
const getAsk=(book,s)=>book?.[s][3][0][0];

function simulate(m,data,timeline,v,lag){
  const base=m.start*1000;
  if(v.leg==='maker'){
    let pendingUntil=0;
    for(let sec=v.minSec;sec<=v.maxSec;sec++){
      if(sec*1000<pendingUntil)continue;
      const state=timeline[sec];
      if(!state)continue;
      const {book,f,previous}=state;
      const asks=[getAsk(book,0),getAsk(book,1)];
      if(asks[0]===asks[1])continue;
      const s=asks[0]<asks[1]?0:1,sign=s===0?1:-1;
      if(asks[s]<=makerPrice||asks[s]>.52)continue;
      if(v.reclaim&&!(getAsk(previous,s)<=makerPrice))continue;
      if(v.bounce&&!(f&&f.moveBps*sign<0&&f.m15*sign>=.5))continue;
      if(v.fair!=null&&!(f&&(s===0?f.p:1-f.p)>=v.fair))continue;
      if(v.quiet!=null&&!(f&&Math.abs(f.moveBps)<=v.quiet&&Math.abs(state.prior)<=3))continue;
      if(v.queue!=null&&(book[s][1]>makerPrice||book[s][1]===makerPrice&&book[s][2]>v.queue))continue;
      const arrival=sec*1000+lag,next=pairAfter(data.book,arrival);
      pendingUntil=next?observedAt(next):arrival+2500;
      if(!next||getAsk(next,s)<=makerPrice)continue;
      const t=pendingUntil;
      let until=Math.min(arrival+v.ttl,180000),events=[{t:base+t,kind:'post',cost:clip*makerPrice}];
      const rows=exact?data.prints[s]:data.book[s];
      let remain=clip;
      let prev=imbalance(next[s]),cancelling=false;
      for(let i=lastIndex(rows,t)+1;i<rows.length&&rows[i][0]<=until&&remain>1e-8;i++){
        const row=rows[i];
        if(v.cancel&&!cancelling){
          const current=imbalance(row);
          if(prev>=0&&current<0){until=Math.min(until,row[0]+(v.cancel==='vps'?rtt[(Math.floor(m.start/300)+i)%rtt.length]:v.cancel));cancelling=true;}
          prev=current;
        }
        if(usePrints)continue;
        const available=exact?row[2]:row[3].filter(([p])=>p<makerPrice).reduce((a,b)=>a+b[1],0);
        const qty=Math.min(remain,available);
        if(qty<=0)continue;
        events.push({t:base+row[0],side:s,qty,cost:qty*makerPrice,fee:0,kind:'fill'});
        remain-=qty;
        if(!exact)break;
      }
      if(usePrints){
        for(const [ms,size] of sales.get(m.start+':'+s)??[]){
          if(ms<=t)continue;
          if(ms>=until||remain<=1e-8)break;
          const qty=Math.min(remain,size);
          events.push({t:base+ms,side:s,qty,cost:qty*makerPrice,fee:0,kind:'fill'});
          remain-=qty;
        }
      }
      events.push({t:base+until,kind:'expire'});
      return events;
    }
    return [];
  }

  const events=[];
  let latestTry=-Infinity,latestFill=-Infinity,pendingUntil=0;
  for(let sec=v.minSec;sec<=v.maxSec&&events.length<2;sec++){
    if(sec*1000<pendingUntil||sec-latestTry<2||sec-latestFill<20)continue;
    const state=timeline[sec];
    if(!state||!Number.isFinite(state.impulse)||Math.abs(state.impulse)<v.threshold)continue;
    const s=state.impulse>0?0:1,sign=s===0?1:-1;
    const ask=getAsk(state.book,s),spread=ask-(state.book[s][1]??0);
    if(v.combo&&blocked.includes(cell(Math.abs(state.impulse),ask,sec)))continue;
    if(v.skipMid&&Math.abs(state.impulse)>=3&&Math.abs(state.impulse)<=4)continue;
    if(ask<v.low||ask>v.high||Math.abs(state.impulse)>(v.maxImpulse??Infinity)||spread>(v.maxSpread??Infinity)+1e-8)continue;
    if(v.twap&&!agrees(base,base+sec*1000,s))continue;
    if(v.reverse&&!(state.prior*sign<=-.5))continue;
    if(v.prior!=null&&!(state.prior*sign>=v.prior))continue;
    if(v.stable&&!(getAsk(state.previous,s)<=ask+.01&&ask-(state.book[s][1]??0)<=.02+1e-9))continue;
    const intent={dollars:dollar,maxPrice:Math.min(v.matchedLimit?takerBase.high:v.high,ask+.02)};
    const quote=sweep(state.book[s][3],intent,m.fee);
    if(!quote||quote.qty+1e-8<m.minShares)continue;
    const prob=v.distance?upProbability(base,base+sec*1000):state.f?.p;
    if(v.distance&&prob==null)continue;
    const p=s===0?prob:1-prob;
    if(v.edge!=null&&!(p-quote.cost/quote.qty>=v.edge))continue;
    latestTry=sec;
    const arrival=sec*1000+lag,next=pairAfter(data.book,arrival);
    pendingUntil=next?observedAt(next):arrival+2500;
    const q=next&&sweep(next[s][3],intent,m.fee);
    if(!q||q.qty+1e-8<m.minShares)continue;
    events.push({t:base+pendingUntil,side:s,...q,kind:'fill',ask,sec,impulse:Math.abs(state.impulse),spread});
    latestFill=sec;
  }
  return events;
}

for(const m of allMarkets){
  const compact=path.join(ARCHIVE,'dec09','compact',`${m.start}.json.gz`);
  const data=exact?(fs.existsSync(compact)?JSON.parse(gunzipSync(fs.readFileSync(compact))):null):inputMarket(m);
  if(!data?.book?.every(b=>b.length))continue;
  coverage.archived++;
  coverage.firstWindow??=m.start;coverage.lastWindow=m.start;
  const base=m.start*1000,feature=marketReader.window(m.start),d=new Date(base).toISOString().slice(0,10);
  const timeline=Array.from({length:291},(_,sec)=>{
    const t=sec*1000,book=pairAt(data.book,t);
    if(!book)return null;
    const now=value(base+t),prior=value(base+t-3000);
    return {book,f:feature(base+t),previous:pairAt(data.book,t-5000),impulse:bps(now,prior),prior:bps(prior,value(base+t-15000))};
  });
  const early=timeline.slice(0,91).some(Boolean),late=timeline.slice(150).some(Boolean);
  coverage.first90s+=Number(early);coverage.lateBook+=Number(late);
  const rows=actuals.get(m.start)??[];
  const actualTime=t=>exact&&data.walletTimes?.[t.tx]!=null?data.walletTimes[t.tx]:t.elapsed*1000;
  const normalize=t=>({t:base+actualTime(t),side:dir(t)});
  const makers=rows.filter(maker).map(normalize).sort((a,b)=>a.t-b.t);
  const allTakers=rows.filter(taker);
  const takers=(makers.length?[]:allTakers).map(normalize).sort((a,b)=>a.t-b.t);
  coverage.makerWalletWindows+=Number(makers.length>0);
  coverage.takerWalletWindows+=Number(takers.length>0);
  coverage.takerWithNoPreviousMakerWindows+=Number(allTakers.some(t=>!makers.some(u=>u.t<=base+actualTime(t))));
  coverage.makerComparableWalletWindows+=Number(makers.length>0&&early);
  coverage.takerComparableWalletWindows+=Number(takers.length>0&&late);

  for(const run of runs){
    const v=run.variant,target=v.leg==='maker'?makers:takers;
    const events=simulate(m,data,timeline,v,750),stress=simulate(m,data,timeline,v,2000);
    const fills=events.filter(e=>e.kind==='fill');
    if(v.id===takerBase.id)for(const e of fills){
      const win=m.winner===e.side, net=(win?e.qty:0)-e.cost;
      const key=cell(e.impulse,e.ask,e.sec);
      const group=cells[key]??={fills:0,losses:0,pnl:0,days:{}};
      group.fills++;group.losses+=Number(!win);group.pnl+=net;
      const daily=group.days[d]??={fills:0,pnl:0};
      daily.fills++;daily.pnl+=net;
      bucket('ask',e.ask<.35?'23-34c':e.ask<=.60?'35-60c':'61-75c',win,net);
      bucket('time',e.sec<185?'155-184s':e.sec<=225?'185-225s':'226-255s',win,net);
      bucket('impulse',e.impulse<3?'2-3 bp':e.impulse<=4?'3-4 bp':'>4 bp',win,net);
      bucket('spread',e.spread<=.02000001?'<=2c':'>2c',win,net);
    }
    const assessed=(m.start+300<=walletCoverage);
    const stats=run.daily.get(d)??{posts:0,windows:0,fills:0,wallet:0,overlap:0,timeSide:0,extra:0};
    stats.posts+=events.filter(e=>e.kind==='post').length;
    stats.windows+=Number(fills.length>0);stats.fills+=fills.length;
    if(assessed){
      stats.wallet+=Number(target.length>0);
      stats.overlap+=Number(fills.length>0&&target.length>0);
      const matched=fills.length&&target.some(t=>t.side===fills[0].side&&Math.abs(t.t-fills[0].t)<=15000);
      stats.timeSide+=Number(Boolean(matched));
      stats.extra+=Number(fills.length>0&&!matched);
    }
    run.daily.set(d,stats);
    if(events.length||stress.length)run.markets.push({m,events,stress});
  }
}

function ledger(markets,key){
  let cash=bankroll,pnl=0,peak=bankroll,dd=0,fees=0,cost=0,qty=0,fills=0,posts=0,windows=0,blocked=0;
  const reserve=new Map(),paid=new Map(),daily={};
  const events=markets.flatMap(({m,[key]:rows})=>rows.length?[...rows,{t:m.settledMs,kind:'settle'}].map(e=>({...e,m})):[]);
  for(const e of events.sort((a,b)=>a.t-b.t)){
    const s=e.m.start;
    if(e.kind==='post'){
      if(cash+1e-8<e.cost){blocked++;reserve.set(s,-1);continue;}
      cash-=e.cost;reserve.set(s,e.cost);posts++;continue;
    }
    if(e.kind==='expire'){
      cash+=Math.max(0,reserve.get(s)??0);reserve.delete(s);continue;
    }
    if(e.kind==='fill'){
      const reserved=reserve.get(s);
      if(reserved!=null){if(reserved<0)continue;assert(reserved+1e-7>=e.cost);reserve.set(s,Math.max(0,reserved-e.cost));}
      else if(cash+1e-8>=e.cost)cash-=e.cost;
      else {blocked++;continue;}
      cost+=e.cost;fees+=e.fee;qty+=e.qty;fills++;
      const amount=(paid.get(s)??{payout:0,spent:0});
      amount.spent+=e.cost;amount.payout+=Number(e.m.winner===e.side)*e.qty;paid.set(s,amount);continue;
    }
    const pos=paid.get(s);
    if(!pos)continue;
    cash+=pos.payout;pnl+=pos.payout-pos.spent;windows++;paid.delete(s);
    peak=Math.max(peak,bankroll+pnl);dd=Math.max(dd,peak-bankroll-pnl);
    const date=new Date(s*1000).toISOString().slice(0,10);
    daily[date]=(daily[date]??0)+pos.payout-pos.spent;
  }
  assert.equal(reserve.size,0);assert.equal(paid.size,0);assert(Math.abs(cash-bankroll-pnl)<1e-5);
  return {pnl:round(pnl),endingBalance:round(cash),drawdown:round(dd),fees:round(fees),cost:round(cost),qty:round(qty),fills,posts,windows,
    blocked,daily:Object.fromEntries(Object.entries(daily).map(([k,v])=>[k,round(v)]))};
}

const results=runs.map(run=>{
  const daily=Object.fromEntries(run.daily);
  const totals=Object.values(daily).reduce((p,d)=>{for(const k of Object.keys(p))p[k]+=d[k];return p;},
    {posts:0,windows:0,fills:0,wallet:0,overlap:0,timeSide:0,extra:0});
  const base=ledger(run.markets,'events'),stress=ledger(run.markets,'stress');
  if(!base.blocked){assert.equal(base.fills,totals.fills);assert.equal(base.posts,totals.posts);}
  return {variant:run.variant,base,stress,alignment:totals,daily};
});
const output={phase,period:[new Date(from*1000),new Date(to*1000)],feed:feed.name,bankroll,coverage,buckets,cells,blocked,results};
fs.writeFileSync(path.join(ARCHIVE,`binance-combo-${phase}${usePrints?'-prints':''}.json`),JSON.stringify(output,null,2));
console.log({phase,coverage});
console.table(results.map(r=>({name:r.variant.id,posts:r.base.posts,windows:r.base.windows,fills:r.base.fills,pnl:r.base.pnl,
  dd:r.base.drawdown,stress:r.stress.pnl,wallet:r.alignment.wallet,overlap:r.alignment.overlap,match:r.alignment.timeSide,extra:r.alignment.extra})));

