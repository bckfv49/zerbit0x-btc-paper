import fs from 'node:fs';
import {fee} from './strategy.mjs';
const model=JSON.parse(fs.readFileSync(new URL('./zerbit-fitted.json',import.meta.url)));
export function candidate(leg,sec,closes){
 const c=model[leg].c;
 if(sec<c.lo||sec>c.hi)return;
 const move=closes.at(-1).c-closes.at(-1-c.seconds).c;
 if(!Number.isFinite(move)||Math.abs(move)+1e-8<c.usd)return;
 return {side:move>0?0:1,move,cap:c.cap};
}
// A price move is common to all variants. Their fill histories are separate.
export function allowed(leg,sec,prior){
 return !(prior.length>=(leg==='big'?1:9)||sec-prior.at(-1)<model[leg].c.cool);
}
export function signal(leg,sec,closes,prior){
 if(allowed(leg,sec,prior))return candidate(leg,sec,closes);
}
export function take(levels,rate){
 let qty=0,gross=0,f=0;
 for(const [p,size] of levels){
   if(p>.46||qty>=50)break;
   const n=Math.min(size,50-qty);
   qty+=n;gross+=p*n;f+=fee(p,n,rate);
 }
 f=Math.round(f*1e5)/1e5;
 if(qty)return {qty,gross,fee:f,cost:gross+f,price:gross/qty};
}
export {passive} from '../../zerbit-competition/prints.mjs'
