import fs from 'node:fs';
import {gunzipSync} from 'node:zlib';
import path from 'node:path';
import {ARCHIVE,START,SPLIT,END,loadSpot,loadOracle,inputMarket,pairAt} from './market-input.mjs';
import {reader,cheapSide,earlySignal} from './strategy.mjs';

const mode=process.argv[2]??'train';
const day9=Date.parse('2026-12-09T00:00Z')/1000;
const marketMeta=JSON.parse(fs.readFileSync(path.join(ARCHIVE,'markets.json')));
const spot=reader(mode==='oracle'?loadOracle():loadSpot(Date.parse('2026-11-01T00:00Z')/1000,END));
const fills=JSON.parse(fs.readFileSync('work/zerbit-history/normalized-5m.json')).filter(t=>t.side==='BUY'&&t.ts>=Date.parse('2026-11-02T00:00+03:00')/1000&&t.ts<END);
const markets=new Map();
for(const r of fills)(markets.get(r.window)??markets.set(r.window,[]).get(r.window)).push(r);
const subset=marketMeta.filter(m=>mode==='train'?m.start>=START&&m.start<SPLIT:mode==='test'?m.start>=SPLIT&&m.start<END:m.start>=day9&&m.start<END);
const starts=[5,10,15,20,30];
const stats={};
function hit(group,key,pred,target){
  if(pred==null||(typeof pred==='number'&&!Number.isFinite(pred)))return;
  const o=(stats[group]??={});const x=(o[key]??={n:0,correct:0});x.n++;x.correct+=Number(pred===target);
}
const pct=(x,y)=>y?Math.round(1000*x/y)/10:null;
const timing=Object.fromEntries(starts.map(s=>[s,{marketTriggered:0,marketMatched:0,matchedSide:0,within10Seconds:0,delta:[]}]));
const exactCover={markets:0,withWallet:0,withWallet50:0,firstBy12:0,after150:0,validChecks:0,candidateLate:0};
const lag=3000;
const examples=[];
for(const m of subset){
  let data;
  if(mode==='oracle'){
    const f=path.join(ARCHIVE,'dec09','compact',`${m.start}.json.gz`);
    if(fs.existsSync(f))data=JSON.parse(gunzipSync(fs.readFileSync(f)));
  }else data=inputMarket(m);
  if(!data?.book?.every(b=>b.length)) continue;
  const feature=spot.window(m.start),timeBase=m.start*1000;
  exactCover.markets++;
  exactCover.firstBy12+=Number(Math.max(...data.book.map(q=>q[0][0]))<=12000);
  const historical=markets.get(m.start)??[];
  const entry=historical.find(t=>t.role==='taker'&&t.sizeClass==='50 shares');
  exactCover.withWallet+=Number(historical.length>0);
  exactCover.withWallet50+=Number(Boolean(entry));
  const opening={};
  let last=0;
  for(let second=5;second<150;second++){
    const book=pairAt(data.book,second*1000);
    if(!book)continue;
    const t=earlySignal(book,null,m.fee,'cheap');
    if(!t)continue;
    for(const s of starts)if(second>=s&&!opening[s])opening[s]=[second,t.side];
    if(second>30)last=second;
  }
  for(const s of starts){
    const x=timing[s],t=opening[s];
    if(!t)continue;
    x.marketTriggered++;
    if(!entry)continue;
    x.marketMatched++;
    x.matchedSide+=Number(t[1]===(entry.outcome==='Up'?0:1));
    const observed=mode==='oracle'&&data.walletTimes[entry.tx]!=null?data.walletTimes[entry.tx]/1000:entry.elapsed;
    const delta=observed-t[0];
    x.delta.push(delta);
    x.within10Seconds+=Number(Math.abs(delta)<=10);
  }
  if(last&&entry&&examples.length<6)examples.push([m.start,entry.elapsed,entry.outcome,opening[10]]);

  for(const r of historical){
    const cls=r.role==='maker'?'maker46':r.sizeClass==='50 shares'?'taker50':r.sizeClass==='5 USD'?'taker5':null;
    if(!cls)continue;
    const exact=mode==='oracle'?data.walletTimes[r.tx]:undefined;
    const before=exact!=null?exact-250:r.elapsed*1000-lag;
    const b=pairAt(data.book,before);
    const f=feature(timeBase+before);
    const outcome=r.outcome==='Up'?0:1;
    if(f){
      hit(cls,'BTC above opening TWAP',f.moveBps>=0?0:1,outcome);
      hit(cls,'BTC move over prior 15s',Number.isFinite(f.m15)?f.m15>=0?0:1:null,outcome);
      hit(cls,'BTC move over prior 30s',Number.isFinite(f.m30)?f.m30>=0?0:1:null,outcome);
      hit(cls,'TWAP fair favourite',f.p>=.5?0:1,outcome);
    }
    const beforeFills=historical.filter(x=>x.ts<r.ts);
    const net=beforeFills.reduce((acc,x)=>acc+x.qty*(x.outcome==='Up'?1:-1),0);
    if(net!==0)hit(cls,'smaller existing position (hedge)',net<0?0:1,outcome);
    if(b){
      const cheaper=cheapSide(b);
      hit(cls,'cheaper ask',cheaper,outcome);
      if(cheaper!=null)hit(cls,'more expensive ask',1-cheaper,outcome);
      if(f){
        const prices=b.map(q=>q[3][0][0]);
        const ef=[f.p-prices[0]*(1+m.fee*(1-prices[0])),1-f.p-prices[1]*(1+m.fee*(1-prices[1]))];
        hit(cls,'largest TWAP model edge after fee',ef[0]>=ef[1]?0:1,outcome);
      }
    }
  }

  // Timing discrimination: compare polling instants immediately before a $5 purchase to other available instants.
  for(let sec=150;sec<=285;sec+=5){
    const b=pairAt(data.book,sec*1000);
    const f=feature(timeBase+sec*1000);
    if(!b||!f)continue;
    const did=historical.some(r=>r.role==='taker'&&r.sizeClass==='5 USD'&&r.elapsed>=sec+1&&r.elapsed<=sec+6);
    const p0=b[0][3][0][0],p1=b[1][3][0][0];
    const edge=Math.max(f.p-p0*(1+m.fee*(1-p0)),1-f.p-p1*(1+m.fee*(1-p1)));
    const label=edge>=.05?'edge>=5c':edge>=0?'edge 0..5c':'edge negative';
    const o=(stats['late timing: next 1–6 seconds']??={});const row=(o[label]??={n:0,correct:0});row.n++;row.correct+=Number(did);
  }
}
const walletSpot={};
if(mode!=='oracle')for(const [s,rows] of markets){
  if(mode==='train'?s>=SPLIT:s<SPLIT)continue;
  const f=spot.window(s);
  for(const r of rows){
    if(r.role!=='taker'||!['50 shares','5 USD'].includes(r.sizeClass))continue;
    for(const lag of [1,3,5,10]){
      const x=f((r.ts-lag)*1000); if(!x)continue;
      const k=`${r.sizeClass} / ${lag}s before block`;
      const g=walletSpot[k]??={n:0,spotLeadMatches:0,momentum15Matches:0,fairLeadMatches:0};
      g.n++;const up=r.outcome==='Up';
      g.spotLeadMatches+=Number(up===(x.moveBps>=0));g.momentum15Matches+=Number(up===(x.m15>=0));g.fairLeadMatches+=Number(up===(x.p>=.5));
    }
  }
}
for(const [group,keys] of Object.entries(stats))for(const x of Object.values(keys))x.percent=pct(x.correct,x.n);
for(const v of Object.values(timing)){
  const d=v.delta.sort((a,b)=>a-b);
  v.medianObservedMinusSignalSec=d[Math.floor(d.length/2)]??null;
  v.medianAbsoluteGapSec=d.map(Math.abs).sort((a,b)=>a-b)[Math.floor(d.length/2)]??null;
  delete v.delta;
}
const output={period:mode,coverage:exactCover,source:mode==='oracle'?'Outcometick & Chainlink': 'MogBot & Binance',
  researchLagMs:lag,stats,opening:timing,walletSpot,examples};
fs.writeFileSync(path.join(ARCHIVE,`research-${mode}.json`),JSON.stringify(output,null,2));
console.log(JSON.stringify({period:mode,coverage:exactCover,stats,opening:timing,walletSpot},null,2));
