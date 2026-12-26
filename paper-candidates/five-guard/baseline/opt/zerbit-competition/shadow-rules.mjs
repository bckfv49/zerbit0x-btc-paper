import {probe,intent,inBand,qualify,stats,firstOnly,guarded,risk} from './paired-core.mjs';
export const lags=[0,50,100,150,175,250,500,750];
export const legs=['early','late'];
export function marketFilters(row){
  const bid=row.bid?.[0],ask=row.ask?.[0];
  if(!bid||!ask||bid[0]>=ask[0])return {};
  return {tight:ask[0]-bid[0]<=.020000001,bidHeavy:bid[1]>ask[1]};
}
export function select(sec,move){
  if(!Number.isFinite(move)||Math.abs(move)<2)return null;
  if(sec>=15&&sec<150)return 'early';
  return qualify(sec,move,[])?'late':null;
}
const earlyCap=.46;
export function possiblePrice(leg,ask){return leg==='early'?ask<=earlyCap:inBand(ask);}
export function canPlan(leg,sec,prior){
  return leg==='early'?prior.length===0:qualify(sec,2,prior);
}
export function plan(leg,sec,prior,levels,rate,min){
  if(!canPlan(leg,sec,prior))return {reason:'cooldown_or_limit'};
  if(!levels?.length)return {reason:'no_fresh_book'};
  const order=leg==='early'?{shares:50,maxPrice:earlyCap}:intent(levels);
  if(!order||levels[0][0]>order.maxPrice)return {reason:'price_band'};
  const instant=probe(levels,order,rate,min);
  return instant.fill?{order,instant}:{reason:'depth'};
}
// Recompute in decision order. Only payouts already recorded at the decision are available.
// Day boundaries are Moscow time. Stop latches until the next day.
export function budget(rows,key,limit=50){
  const day=ms=>Math.floor((ms+10800000)/86400000);
  const accepted=[],pending=[],stopped=new Set();
  const realized=new Map();
  for(const row of rows){
    if(!row[key]?.fill)continue;
    const d=day(row.at);
    const resolved=pending.filter(x=>x.settledMs&&x.settledMs<=row.at);
    const grouped=new Map();
    for(const x of resolved){
      const f=x[key].fill;
      grouped.set(x.settledMs,(grouped.get(x.settledMs)??0)+f.qty*x.payouts[x.side]/1e6-f.cost);
      pending.splice(pending.indexOf(x),1);
    }
    for(const [ms,pnl] of [...grouped].sort((a,b)=>a[0]-b[0])){
      const dt=day(ms);
      realized.set(dt,(realized.get(dt)??0)+pnl);
      if(realized.get(dt)<=-limit)stopped.add(dt);
    }
    if(stopped.has(d))continue;
    const orders=new Map();
    for(const p of pending){
      if(!orders.has(p.start))orders.set(p.start,[]);
      orders.get(p.start).push([p.side,p[key].fill]);
    }
    // Reserve conservatively before seeing the fill. Bound the total including fees.
    const extra=row.order.shares?row.order.shares*row.order.maxPrice*(1+row.rate*(1-row.order.maxPrice)):row.order.dollars*(1+row.rate);
    const outstanding=[...orders.values()].reduce((s,q)=>s+risk(q),0);
    if(outstanding+extra+.00001>limit+(realized.get(d)??0))continue;
    accepted.push(row);pending.push(row);
  }
  return accepted;
}
export function summarize(rows){
  const out={};
  for(const leg of legs){
    const group=rows.filter(x=>x.leg===leg);
    const tight=group.filter(r=>marketFilters(r).tight),heavy=group.filter(r=>marketFilters(r).bidHeavy);
    const ledger=out[leg]={};
    for(const lag of lags){
      const s=stats(group,lag),reasons={};
      const duration=[];
      for(const row of group){
        const r=row[lag],k=r?.reason??(r?.fill?'filled':'pending');
        reasons[k]=(reasons[k]??0)+1;
        if(Number.isFinite(r?.ms))duration.push(r.ms);
      }
      duration.sort((a,b)=>a-b);
      ledger[lag]={...s,reasons,ms50:duration[Math.floor(duration.length*.5)],ms95:duration[Math.ceil(duration.length*.95)-1],
        stop50:stats(budget(group,lag),lag),tight:stats(tight,lag),bidHeavy:stats(heavy,lag)};
      if(leg==='late')Object.assign(ledger[lag],{first:stats(firstOnly(group,lag),lag),guarded:stats(guarded(group,lag),lag)});
    }
  }
  return out;
}
