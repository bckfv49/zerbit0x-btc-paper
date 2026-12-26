import assert from 'node:assert/strict';
import {normcdf} from './strategy.mjs';
export function features(oracle,row,fast){
 const base=row.start*1000,t=base+row.at;
 function get(ts){
  const rec=oracle.get(ts);
  if(!rec||(fast?ts+200:rec.rx)>t)return null;
  assert(ts<=t);return rec.p;
 }
 const anchor=get(base);
 if(anchor===null)return {};
 let obs=Math.floor(t/1000)*1000;
 while(obs>=t-4000&&get(obs)==null)obs-=1000;
 if(obs<t-4000)return {};
 const current=get(obs),signed=(current-anchor)*(row.side===0?1:-1);
 const result={agree:signed>0,age:t-obs};
 const horizon=base+300000-obs;
 let sum=0,n=0;
 for(let end=obs-15000;end-horizon>=obs-7200000;end-=Math.max(60000,horizon)){
  const a=get(end-horizon),b=get(end);
  if(a==null||b==null)continue;
  sum+=(b-a)**2;n++;
 }
 if(n>=20&&sum>0){
  const f=row[0].fill;
  result.ev=normcdf(signed/Math.sqrt(sum/n))-f.cost/f.qty;
  result.edge=result.ev>=.03;
 }
 return result;
}
