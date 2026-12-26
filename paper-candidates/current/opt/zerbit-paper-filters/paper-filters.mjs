import {sweep} from './strategy.mjs';

// The storage id stays stable across rule changes: existing paper cash,
// open positions and settlements belong to the same ledger.
export const entryPolicy='one-entry-21.2';
export const maxSignalAge=500;
export function freshSignal(age){
  return Number.isFinite(age)&&age>=0&&age<=maxSignalAge;
}
// Node may truncate a fractional timeout. Never read the delayed quote early.
export async function waitForQuote(start,ms){
  let elapsed=performance.now()-start;
  while(elapsed<ms){
    await new Promise(resolve=>setTimeout(resolve,Math.ceil(ms-elapsed)));
    elapsed=performance.now()-start;
  }
  return elapsed;
}
export const filteredPolicies={
  maker:{id:'m-15to75-25s',delayMs:750,minSec:15,maxSec:75,ttlMs:25000,shares:50,limit:.46,maximumAsk:.52},
  taker:{id:'t-2bp-priceband',delayMs:750,minSec:155,maxSec:255,thresholdBps:2,dollars:5,minimumAsk:.23,maximumAsk:.75,cooldown:20,maxAdds:1},
};

function closeAt(feed,ms){
  const second=Math.floor(ms/1000);
  for(let t=second;t>=second-4;t--){
    const i=t-feed.first;
    if(feed.rx[i]<=ms&&Number.isFinite(feed.x[i]))return feed.x[i];
  }
  return NaN;
}

export function impulseBps(feed,ms){
  return (closeAt(feed,ms)/closeAt(feed,ms-3000)-1)*10000;
}

export function makerFilter(book,sec,posted,policy=filteredPolicies.maker){
  if(posted||sec<policy.minSec||sec>policy.maxSec)return null;
  const up=book[0][3][0][0],down=book[1][3][0][0];
  if(up===down)return null;
  const side=up<down?0:1,ask=Math.min(up,down);
  return ask>policy.limit&&ask<=policy.maximumAsk?{side,remaining:policy.shares,price:policy.limit}:null;
}

export function takerFilter(book,sec,move,progress,minShares,rate,policy=filteredPolicies.taker){
  if(sec<policy.minSec||sec>policy.maxSec||progress.adds>=policy.maxAdds||sec-progress.lastAdd<policy.cooldown||
      !Number.isFinite(move)||Math.abs(move)<policy.thresholdBps)return null;
  const side=move>0?0:1,ask=book[side][3][0][0];
  if(ask<policy.minimumAsk||ask>policy.maximumAsk)return null;
  const intent={side,kind:'addition',dollars:policy.dollars,maxPrice:Math.min(policy.maximumAsk,ask+.02)};
  const q=sweep(book[side][3],intent,rate);
  return q&&q.qty+1e-8>=minShares?intent:null;
}

const latencyBounds=[5,10,20,30,50,75,100,150,200,300,450,600,750,800,900,1000,1250,1500,2000,2500,3500,5000,10000,30000];

export function addLatency(state,key,value){
  if(!Number.isFinite(value))return;
  const record=state[key]??={buckets:Array(latencyBounds.length+1).fill(0),n:0,max:0,negative:0};
  if(value<0){record.negative++;return;}
  const index=latencyBounds.findIndex(x=>value<=x);
  record.buckets[index<0?latencyBounds.length:index]++;
  record.n++;record.max=Math.max(record.max,value);
}

export function latencySummary(state){
  const summaries={};
  for(const [key,record] of Object.entries(state)){
    const percentile=q=>{
      if(!record.n)return null;
      let n=0;
      for(const [i,count] of record.buckets.entries()){
        n+=count;
        if(n>=Math.ceil(record.n*q))return Math.min(latencyBounds[i]??record.max,record.max);
      }
      return null;
    };
    summaries[key]={samples:record.n,p50UpperBoundMs:percentile(.5),p95UpperBoundMs:percentile(.95),
      maxMs:record.n?Math.round(record.max):null,negativeClockSamples:record.negative};
  }
  return summaries;
}
