import {maxAge} from './paired-core.mjs';
export function candle(buf,k,now){
  if(k?.x!==true||k.i!=='1s'||k.s!=='BTCUSDT')return;
  const t=+k.T+1,c=+k.c;
  if(!Number.isSafeInteger(t)||t%1000!==0||t-1000!==+k.t||!Number.isFinite(c)||c<=0||t>now||t<=buf.at(-1)?.t)return;
  if(t-buf.at(-1)?.t!==1000)buf.length=0;
  buf.push({t,c});if(buf.length>7)buf.shift();
  if(buf.length===7&&now-t<=maxAge)return {t,move:1e4*(c/buf[0].c-1)};
}
function update(map,r){
  const p=+r.price,q=+r.size;
  if(!(p>0&&p<1&&r.size!=null&&Number.isFinite(q)&&q>=0))throw Error('invalid_level');
  if(q===0)map.delete(p);else map.set(p,q);
  return p;
}
function best(map,buy){
  let value=buy?0:1;
  for(const p of map.keys())if(buy?p>value:p<value)value=p;
  return value;
}
export class Books{
  constructor(meta){this.meta=meta;this.books=[null,null];this.last=0;this.broken=0;this.changes=0;this.snapshots=0}
  read(x,now){
    if(x.market!==this.meta.condition||!['book','price_change'].includes(x.event_type))return;
    const t=+x.timestamp;
    if(!Number.isSafeInteger(t)||t<=0||t>now+100)throw Error('bad_time');
    const changed=new Map();
    if(x.event_type==='book'){
      const i=this.meta.tokens.indexOf(x.asset_id);
      if(i<0)throw Error('token');
      const b={BUY:new Map(),SELL:new Map(),t,rx:now};
      for(const r of x.bids)update(b.BUY,r);
      for(const r of x.asks)update(b.SELL,r);
      this.books[i]=b;this.snapshots++;changed.set(i,null);
    }else{
      for(const r of x.price_changes){
        const i=this.meta.tokens.indexOf(r.asset_id),b=this.books[i];
        if(!b||!['BUY','SELL'].includes(r.side))throw Error('missing_snapshot');
        const map=b[r.side],p=update(map,r),buy=r.side==='BUY',key=buy?'bid':'ask';
        if(map.has(p)){
          if(buy?p>b[key]:p<b[key])b[key]=p;
        }else if(p===b[key])b[key]=best(map,buy);
        b.rx=now;b.t=t;changed.set(i,r);this.changes++;
      }
    }
    for(const [i,r] of changed){
      const b=this.books[i];
      if(!r){b.bid=best(b.BUY,true);b.ask=best(b.SELL,false)}
      if(b.bid>=b.ask||(r&&((r.best_bid!=null&&+r.best_bid!==b.bid)||(r.best_ask!=null&&+r.best_ask!==b.ask)))){
        if(!this.blocked)this.broken++;
        this.blocked??=now;
        this.need=new Set([0,1]);
      }else if(!r&&this.blocked){
        this.need.delete(i);
        if(!this.need.size){this.blocked=null;this.recovered=(this.recovered??0)+1}
      }
    }
    this.last=now;
  }
  age(now){return this.books.some(x=>!x)?null:Math.max(...this.books.map(b=>now-Math.min(b.rx,b.t)))}
  ready(now){
    const age=this.age(now),[u,d]=this.books;
    return !this.blocked&&age!==null&&age<=maxAge&&this.books.every(b=>b.t<=now&&b.ask<1&&b.bid>0)&&
      Math.abs(u.ask+d.bid-1)<1e-7&&Math.abs(u.bid+d.ask-1)<1e-7;
  }
  levels(side,now){return this.ready(now)?[...this.books[side].SELL].sort((a,b)=>a[0]-b[0]):null}
}
