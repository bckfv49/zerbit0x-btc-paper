import {sweep} from './strategy.mjs';
export const cash=4114, maxAge=500;
export function payout(result,batch){
  const p=result.payouts;
  return batch.includes(result.condition_id)&&result.status==='resolved'&&Array.isArray(p)&&p.length===2&&
    p.every(x=>Number.isSafeInteger(x)&&x>=0)&&p[0]+p[1]===1e6?p:null;
}
export function firstOnly(rows,key){
  const seen=new Set();
  return rows.filter(r=>{
    if(!r[key]?.fill||seen.has(r.start))return false;
    seen.add(r.start);return true;
  });
}
// Worst capital loss if held to the binary payout, including entry fees.
export function risk(fills){
  const qty=[0,0];let cost=0;
  for(const [side,f] of fills){qty[side]+=f.qty;cost+=f.cost}
  return Math.max(0,cost-Math.min(...qty));
}
// A secondary paper-only ledger. The original decision stream stays identical.
// For a second purchase, require improvement even at the limit price.
export function guarded(rows,key){
  const selected=[],held=new Map();
  for(const r of rows){
    const fills=held.get(r.start)??[];
    if(fills.length){
      const {dollars,maxPrice}=r.order;
      const worst={qty:dollars/maxPrice,cost:dollars*(1+r.rate*(1-maxPrice))+.00001};
      if(risk([...fills,[r.side,worst]])>=risk(fills))continue;
    }
    if(!r[key]?.fill)continue;
    selected.push(r);fills.push([r.side,r[key].fill]);held.set(r.start,fills);
  }
  return selected;
}
export function qualify(sec,move,prior){
  return sec>=155&&sec<=255&&Number.isFinite(move)&&Math.abs(move)>=2&&prior.length<2&&(!prior.length||sec-prior.at(-1)>=20);
}
export function inBand(ask){return ask>=.23&&ask<=.75;}
export function intent(levels){
  const ask=levels?.[0]?.[0];
  return inBand(ask)?{dollars:5,maxPrice:Math.min(.75,ask+.02)}:null;
}
export function probe(levels,order,rate,min){
  if(!levels?.length)return {reason:'no_fresh_book'};
  const ask=levels[0][0];
  const q=sweep(levels,order,rate);
  if(!q||q.qty+1e-8<min)return {ask,reason:'cap_or_depth',uncapped:sweep(levels,{...order,maxPrice:1},rate)?.price??null};
  const fee=Math.round(q.fee*1e5)/1e5;
  return {ask,fill:{...q,fee,cost:q.gross+fee}};
}
export function stats(rows,key){
  let high=cash, balance=cash, dd=0, spend=0, open=0, fills=0,wins=0, fees=0;
  const settled=new Map();
  for(const row of rows){
    const f=row[key]?.fill;
    if(!f)continue;
    fills++;fees+=f.fee;spend+=f.cost;
    if(!row.payouts){open+=f.cost;continue}
    const pnl=f.qty*row.payouts[row.side]/1e6-f.cost;
    if(pnl>0)wins++;
    const group=settled.get(row.start)??{ts:row.settledMs,pnl:0};
    group.pnl+=pnl;settled.set(row.start,group);
  }
  for(const g of [...settled.values()].sort((a,b)=>a.ts-b.ts)){
    balance+=g.pnl;high=Math.max(high,balance);dd=Math.max(dd,high-balance);
  }
  return {fills,wins,settled:settled.size,spend,fees,open,available:balance-open,realized:balance-cash,dd};
}
