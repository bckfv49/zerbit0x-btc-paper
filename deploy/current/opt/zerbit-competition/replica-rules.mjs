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
export function passive(trade,x,token,seen){
 const t=+x.timestamp;
 if(x.asset_id!==token||x.side!=='SELL'||!(+x.price>0&&+x.price<.46&&Number.isFinite(+x.size)&&+x.size>0&&t>=trade.at&&t<trade.until))return false;
 const id=[x.transaction_hash,t,x.price,x.size].join(':');
 if(seen.has(id))return false;
 const f=trade.fill??{qty:0,gross:0,fee:0,cost:0};
 const n=Math.min(50-f.qty,+x.size);
 if(n<=0)return false;
 seen.add(id);
 f.qty+=n;f.gross+=.46*n;f.cost=f.gross+f.fee;f.price=f.gross/f.qty;
 trade.fill=f; (trade.prints??=[]).push({t,n,id});return true;
}
