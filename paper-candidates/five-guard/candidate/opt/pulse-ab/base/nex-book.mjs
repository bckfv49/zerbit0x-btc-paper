// Public /ws/market. Each outcome needs its own cursor even though the
// sequence is shared. See https://docs.polymarket.com/nex/market-feed-sequencing
function update(map,r) {
  const p=+r.price,q=+r.size;
  if(!(p>0&&p<1&&r.size!=null&&r.size!==''&&Number.isFinite(q)&&q>=0))throw Error('invalid_level');
  if(q===0)map.delete(p);else map.set(p,q);
  return p;
}
function best(map,buy) {
  let value=buy?0:1;
  for(const p of map.keys())if(buy?p>value:p<value)value=p;
  return value;
}
function sequenced(r,snapshot) {
  if(r.epoch==null&&r.seq==null)return false;
  if(typeof r.epoch!=='string'||!r.epoch||!Number.isSafeInteger(r.seq)||r.seq<(snapshot?0:1))
    throw Error('nex_cursor');
  return true;
}
export class Books {
  constructor(meta,limit=500) {
    this.meta=meta;this.limit=limit;
    this.books=[null,null];this.cursors=[null,null];
    this.last=0;this.broken=0;this.changes=0;this.snapshots=0;this.duplicates=0;
    this.sequenced=0;this.staleSince=0;this.skipped=0;
  }
  read(x,now) {
    if(x.market!==this.meta.condition||(x.event_type!=='book'&&x.event_type!=='price_change'))return;
    if(this.failed)throw Error('nex_resync');
    try {
      const t=+x.timestamp;
      if(!Number.isSafeInteger(t)||t<=0||t>now+100)throw Error('bad_time');
      if(x.event_type==='book'){
        const i=this.meta.tokens.indexOf(x.asset_id);
        if(i<0)throw Error('token');
        const prev=this.cursors[i],seq=sequenced(x,true);
        if(seq&&prev?.epoch===x.epoch&&x.seq<prev.seq){this.duplicates++;return}
        const b={BUY:new Map(),SELL:new Map(),t,rx:now};
        for(const r of x.bids)update(b.BUY,r);
        for(const r of x.asks)update(b.SELL,r);
        b.bid=best(b.BUY,true);b.ask=best(b.SELL,false);
        this.books[i]=b;this.snapshots++;
        this.cursors[i]=seq?{epoch:x.epoch,seq:x.seq}:null;
        this.check(i,null,now);
      }else{
        let up,down;
        for(const r of x.price_changes){
          const i=this.meta.tokens.indexOf(r.asset_id);
          if(i<0)throw Error('token');
          const b=this.books[i],prev=this.cursors[i];
          if(!b){this.skipped++;continue}
          if(sequenced(r,false)){
            if(prev){
              if(prev.epoch!==r.epoch)throw Error('nex_epoch');
              if(r.seq<=prev.seq){this.duplicates++;continue}
              if(r.seq!==prev.seq+1)throw Error('nex_gap');
              prev.seq=r.seq;
            }else this.cursors[i]={epoch:r.epoch,seq:r.seq};
            this.sequenced++;
          }else if(prev)throw Error('nex_unsequenced');
          if(r.side!=='BUY'&&r.side!=='SELL')throw Error('invalid_side');
          const map=b[r.side],p=update(map,r),buy=r.side==='BUY',key=buy?'bid':'ask';
          if(+r.size>0){
            if(buy?p>b[key]:p<b[key])b[key]=p;
          }else if(p===b[key])b[key]=best(map,buy);
          b.rx=now;b.t=t;this.changes++;
          if(i===0)up=r;else down=r;
        }
        // Check the final BBO only, after all changes for that token.
        if(!up&&!down)return;
        if(up)this.check(0,up,now);
        if(down)this.check(1,down,now);
      }
      this.last=now;
      if(now-t>this.limit)this.staleSince ||= now;else this.staleSince=0;
    } catch(err) {
      // Fail closed until the caller reconnects and instantiates a fresh pair.
      this.books=[null,null];this.cursors=[null,null];
      this.failed=true;this.blocked=now;this.broken++;
      throw err;
    }
  }
  check(i,r,now){
    const b=this.books[i];
    if(b.bid>=b.ask||(r&&((r.best_bid!=null&&+r.best_bid!==b.bid)||(r.best_ask!=null&&+r.best_ask!==b.ask)))){
      if(!this.blocked)this.broken++;
      this.blocked??=now;
      this.need=3;
    }else if(!r&&this.blocked){
      this.need&=~(1<<i);
      if(!this.need){this.blocked=null;this.recovered=(this.recovered??0)+1}
    }
  }
  age(now){
    const [u,d]=this.books;
    return u&&d?now-Math.min(u.t,u.rx,d.t,d.rx):null;
  }
  synced(now){
    const [u,d]=this.books,[a,b]=this.cursors;
    return !!(u&&d&&!this.blocked&&!this.failed&&u.t<=now&&d.t<=now&&
      a?.epoch===b?.epoch&&a?.seq===b?.seq&&this.age(now)<=this.limit&&
      Math.abs(u.ask+d.bid-1)<1e-7&&Math.abs(u.bid+d.ask-1)<1e-7);
  }
  ready(now){
    return this.synced(now)&&this.books[0].bid>0&&this.books[0].ask<1&&
      this.books[1].bid>0&&this.books[1].ask<1;
  }
  levels(side,now,allowEmptyBid=false){
    if(!(allowEmptyBid?this.synced(now):this.ready(now)))return null;
    const b=this.books[side];
    if(!b.SELL.size||!this.books[1-side].BUY.size)return null;
    return [...b.SELL].sort((a,b)=>a[0]-b[0]);
  }
  health(){
    return {cursors:this.cursors,sequenced:this.sequenced,duplicates:this.duplicates,
      snapshots:this.snapshots,beforeSnapshot:this.skipped,staleSince:this.staleSince||null};
  }
}
export function failure(err){
  return ['nex_cursor','nex_epoch','nex_gap','nex_unsequenced','nex_resync','bad_time','invalid_level','invalid_side'].includes(err?.message)?err.message:'bad_book';
}
// A long backlog of valid but outdated events cannot be used for fills.
export class Retry {
  misses=0;
  delay(healthy) {
    if(healthy)this.misses=0;
    return Math.min(8000,400*2**Math.min(5,this.misses++))+Math.floor(Math.random()*150);
  }
}
export function remainder(qty,min){
  // Incoming GTC below market minimum cannot rest. A subsequent partial
  // fill on an already resting order has the separate 0.01 dust threshold.
  return Math.round((50-qty)*1e6)>=Math.round(min*1e6);
}
