import fs from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';
import {gunzipSync} from 'node:zlib';

const root=path.dirname(fileURLToPath(import.meta.url));
const args=process.argv.slice(2);
const period=args[0]??'regime';
if(!['regime','30d','7d'].includes(period)||args.length>2){
  console.error('Usage: node paper-account.mjs [regime|30d|7d] [output.json]');
  process.exit(1);
}
const config=JSON.parse(await fs.readFile(path.join(root,'paper-settings.json'),'utf8'));
assert.equal(config.mode,'historical_paper');
assert.equal(config.fillSizeMultiplier,1);
const tape=JSON.parse(gunzipSync(await fs.readFile(path.join(root,'paper-tape.json.gz'))));
const from=tape.periods[period];
assert(Number.isInteger(from)&&from<=tape.through);
const integer=(n,label)=>{assert(Number.isSafeInteger(n),label);return BigInt(n);};
const min=(a,b)=>a<b?a:b;
const max=(a,b)=>a>b?a:b;
const dollars=x=>Number(x)/1e6;
const day=n=>new Date((n+10800)*1000).toISOString().slice(0,10);
const iso=n=>new Date(n*1000).toISOString();
const initial=integer(config.startingCashMicros,'starting cash in storage units');
assert(initial>0n);

const selected=tape.fills.filter(([ts])=>ts>=from&&ts<=tape.through);
const ids=new Set(selected.map(f=>f[1]));
const events=selected.map((f,i)=>({ts:f[0],sourceOrder:i,fill:f}));
for(const id of ids) {
  const resolution=tape.resolutions[id];
  assert(resolution&&resolution[1]+resolution[2]===1000000,`Payout for market ${id}`);
  events.push({ts:resolution[0],index:id,winner:[integer(resolution[1],'Up payout'),integer(resolution[2],'Down payout')]});
}
events.sort((a,b)=>a.ts-b.ts||(a.sourceOrder??Infinity)-(b.sourceOrder??Infinity)||((a.index??0)-(b.index??0)));

let cash=initial,minCash=initial,realized=0n,equityPeak=initial,maxDrawdown=0n,minRealized=0n,committed=0n,maxCommitted=0n;
let maxWorstLoss=0n,maxMarketSpend=0n,maxInDayDecline=0n,turnover=0n,payouts=0n,skipped=0,accepted=0,settled=0,maxOpenPositions=0;
let lossStreak=0,maxLossStreak=0,firstDrawdown300=null,firstDayLoss30=null,drawdownAt=null;
const open=new Map(),reports=new Map();
const sides={Up:{fills:0,cost:0n,payout:0n},Down:{fills:0,cost:0n,payout:0n}};
for(const e of events) {
  const date=day(e.ts);
  const today=reports.get(date)??{date, net:0n, fills:0, settled:0, minPnl:0n};
  reports.set(date,today);
  if(e.fill) {
    const [,id,side,costInput,sharesInput]=e.fill;
    assert(side===0||side===1, 'Outcome index');
    const cost=integer(costInput,'fill cost'),qty=integer(sharesInput,'fill quantity');
    assert(qty>0n&&cost>=0n);
    if(cost>cash) {skipped++;continue;}
    const state=open.get(id)??{cost:0n,quantities:[0n,0n],sideCost:[0n,0n]};
    state.cost+=cost;
    state.quantities[side]+=qty;
    state.sideCost[side]+=cost;
    open.set(id,state);
    const summary=sides[side===0?'Up':'Down'];
    summary.fills++;
    summary.cost+=cost;
    cash-=cost;
    committed+=cost;
    turnover+=cost;
    maxCommitted=max(maxCommitted,committed);
    maxMarketSpend=max(maxMarketSpend,state.cost);
    minCash=min(minCash,cash);
    maxOpenPositions=Math.max(maxOpenPositions,open.size);
    const exposure=[...open.values()].reduce((s,p)=>s+max(0n,p.cost-min(...p.quantities)),0n);
    maxWorstLoss=max(maxWorstLoss,exposure);
    accepted++;
    today.fills++;
  }else{
    const position=open.get(e.index);
    if(!position) continue;
    const sidePayout=position.quantities.map((shares,i)=>(shares*e.winner[i])/1000000n);
    const payout=sidePayout[0]+sidePayout[1];
    sides.Up.payout+=sidePayout[0];
    sides.Down.payout+=sidePayout[1];
    committed-=position.cost;
    cash+=payout;
    payouts+=payout;
    const pnl=payout-position.cost;
    realized+=pnl;
    today.net+=pnl;
    today.minPnl=min(today.minPnl,today.net);
    today.settled++;
    equityPeak=max(equityPeak,initial+realized);
    const dd=equityPeak-initial-realized;
    if(dd>maxDrawdown){maxDrawdown=dd;drawdownAt=iso(e.ts);}
    minRealized=min(minRealized,realized);
    maxInDayDecline=max(maxInDayDecline,-today.minPnl);
    if(firstDrawdown300===null&&dd>=300000000n) firstDrawdown300=iso(e.ts);
    if(firstDayLoss30===null&&today.net<=-30000000n) firstDayLoss30=iso(e.ts);
    lossStreak=pnl<0n?lossStreak+1:0;
    maxLossStreak=Math.max(maxLossStreak,lossStreak);
    open.delete(e.index);
    settled++;
  }
  assert(cash+committed===initial+realized,'Cash/positions ledger does not balance');
}
assert.equal(open.size,0,'Tape does not fully settle');
assert.equal(accepted+skipped,selected.length);
const days=[...reports.values()].map(({net,minPnl,...r})=>({...r,netUSD:dollars(net),intradayLowUSD:dollars(minPnl)}));
const worstDay=days.reduce((a,b)=>a.netUSD<=b.netUSD?a:b);
const sideResults=Object.fromEntries(Object.entries(sides).map(([outcome,{fills,cost,payout}])=>[outcome,{fills,costUSD:dollars(cost),payoutUSD:dollars(payout),pnlUSD:dollars(payout-cost)}]));
const report={mode:'historical_paper_at_observed_fills',period,periodStartUTC:iso(from),tradesThroughUTC:iso(tape.through),sourceWallet:tape.sourceWallet,
  startCashUSD:dollars(initial),endCashUSD:dollars(cash),pnlUSD:dollars(realized),turnoverUSD:dollars(turnover),payoutsUSD:dollars(payouts),
  drawdownUSD:dollars(maxDrawdown),drawdownPercentOfInitial:Number(maxDrawdown)*100/Number(initial),drawdownAtUTC:drawdownAt,
  worstDay,worstIntradayLossUSD:dollars(maxInDayDecline),minCashUSD:dollars(minCash),lowestSettledEquityUSD:dollars(initial+minRealized),
  maxSimultaneousFilledCostUSD:dollars(maxCommitted),maxPossibleLossOnOpenFillsUSD:dollars(maxWorstLoss),maxSpendPerMarketUSD:dollars(maxMarketSpend),
  maxOpenPositions,accepted,skippedForInsufficientCash:skipped,settled,maxLossStreak,firstDrawdown300UTC:firstDrawdown300,firstDayLoss30UTC:firstDayLoss30,
  unfilledOrdersIncluded:false, sizingMultiplier:1, officialResolutionRequired:true, datesOfDailyPnL:'Europe/Moscow',
  sideResults,days};

if(args[1]) await fs.writeFile(args[1],JSON.stringify(report,null,2)+'\n');
const {days:unused,...headline}=report;
console.log(JSON.stringify(headline,null,2));
