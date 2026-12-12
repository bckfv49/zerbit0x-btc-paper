import fs from 'node:fs';
import assert from 'node:assert/strict';

const root='work/zerbit-history';
const coverage=JSON.parse(fs.readFileSync(`${root}/coverage.json`));
const exactKey=r=>[r.proxy_wallet,r.transaction_hash,r.token_id,r.side,r.size,r.price,r.timestamp].join('|');
const coarseKey=r=>[r.proxy_wallet,r.transaction_hash,r.token_id,r.side,r.timestamp].join('|');
const uniq=new Set();
const rows=[];
let apiActivities=0,apiTaker=0, unmatchedRelevant=0, repeatedActivityKeys=0, matchedByTransaction=0;
const marketCounts={};
for(const job of coverage.jobs.filter(x=>x.tag==='activity')) {
  const {start,stop}=job;
  const takerRows=JSON.parse(fs.readFileSync(`${root}/taker-${start}-${stop}.json`));
  const fillRows=JSON.parse(fs.readFileSync(`${root}/activity-${start}-${stop}.json`));
  apiActivities+=fillRows.length;
  apiTaker+=takerRows.length;
  const relevant=fillRows.filter(t=>/^btc-updown-5m-\d+$/.test(t.slug));
  const exact=new Map(), coarse=new Map();
  const add=(m,key,row)=>{if(!m.has(key)) m.set(key,[]);m.get(key).push(row);};
  for(const t of relevant){add(exact,exactKey(t),t);add(coarse,coarseKey(t),t);}
  const pending=[];
  const used=new Set();
  for(const t of takerRows.filter(t=>/^btc-updown-5m-\d+$/.test(t.slug))) {
    const fill=exact.get(exactKey(t))?.pop();
    if(fill) used.add(fill);
    else pending.push(t);
  }
  for(const t of pending) {
    const candidates=(coarse.get(coarseKey(t))??[]).filter(f=>!used.has(f)&&Math.abs(f.price-t.price)<1e-8);
    if(candidates.length===1){used.add(candidates[0]);matchedByTransaction++;}
    else unmatchedRelevant++;
  }
  for(const t of fillRows) {
    assert(t.timestamp>=start&&t.timestamp<=stop);
    const type=t.slug?.match(/^[a-z0-9]+-updown-\d+[mh]/i)?.[0]??'other';
    marketCounts[type]=(marketCounts[type]||0)+1;
    const window=t.slug?.match(/^btc-updown-5m-(\d+)$/);
    if(!window) continue;
    assert(['Up','Down'].includes(t.outcome),`Missing outcome ${t.slug}`);
    const key=exactKey(t);
    if(uniq.has(key)) repeatedActivityKeys++;
    uniq.add(key);
    const m=Number(window[1]);
    const notional=t.price*t.size;
    // The trade endpoint drops transactions smaller than 0.01 shares by default.
    const role=used.has(t)?'taker':t.size<.01?'unknown':'maker';
    rows.push({ts:t.timestamp,elapsed:t.timestamp-m,window:m,condition:t.condition_id,tx:t.transaction_hash,
      outcome:t.outcome,side:t.side,role,price:t.price,qty:t.size,net:t.usdc_size,notional});
  }
}
assert(rows.length>13000);
const day=n=>new Date((n+10800)*1000).toISOString().slice(0,10);
const pct=(n,d)=>d?Math.round(n/d*1000)/10:null;
const at=(s,p)=>s.length?s[Math.floor((s.length-1)*p)]:null;
const qs=(xs,k)=>{const s=xs.map(x=>typeof k==='string'?x[k]:k(x)).sort((a,b)=>a-b);return [at(s,0),at(s,.1),at(s,.5),at(s,.9),at(s,1)];};
const top=(rs,key,size=10)=>[...rs.reduce((m,x)=>{const k=key(x);m.set(k,(m.get(k)??0)+1);return m;},new Map()).entries()].sort((a,b)=>b[1]-a[1]).slice(0,size);
const close=(a,b,tol)=>Math.abs(a-b)<=tol;
const classify=t=>close(t.qty,50,.00001)?'50 shares':close(t.notional,5,.01)?'5 USD':close(t.qty,100,.00001)?'100 shares':close(t.notional,10,.01)?'10 USD':'other';
for(const r of rows) r.sizeClass=classify(r);
const buys=rows.filter(x=>x.side==='BUY');
const last30Start=1794331843;
const last7Start=1796319043;
const regimeStart=Date.parse('2026-11-02T00:00:00+03:00')/1000;
const regime=buys.filter(x=>x.ts>=regimeStart);
const last30=buys.filter(x=>x.ts>=last30Start);
const last7=last30.filter(x=>x.ts>=last7Start);
assert.equal(last30.length,13738);
assert.equal(last7.length,3058);

function roleSide(data) {
  return ['maker','taker','unknown'].flatMap(role=>['Up','Down'].map(outcome=>{
    const rs=data.filter(x=>x.role===role&&x.outcome===outcome);
    const count=f=>rs.filter(f).length;
    return {role,outcome,count:rs.length,shares50:count(r=>r.sizeClass==='50 shares'),notional5:count(r=>r.sizeClass==='5 USD'),
      price46:count(r=>close(r.price,.46,.00001)),gross:rs.reduce((s,r)=>s+r.notional,0),cash:rs.reduce((s,r)=>s+r.net,0),
      quantityQuantiles:qs(rs,'qty'),notionalQuantiles:qs(rs,'notional'),elapsedQuantiles:qs(rs,'elapsed'),priceQuantiles:qs(rs,'price'),
      mostCommonShares:top(rs,r=>r.qty.toFixed(3)),mostCommonDollarSizes:top(rs,r=>r.notional.toFixed(2))};
  })).filter(x=>x.count);
}

function detail(data) {
  const perMarket=new Map();
  const takerContext={};
  for(const t of data) {
    const state=perMarket.get(t.window)??{window:t.window,Up:0,Down:0,spent:0,UpMaker:0,DownMaker:0,makCount:0,tkCount:0,takerShares:0,UpBuys:0,DownBuys:0,UpTaker:0,DownTaker:0,taker50:0,taker5:0};
    if(t.role==='taker') {
      for(const context of ['all',t.outcome,state.tkCount?'later_taker_in_window':'first_taker_in_window',state[t.outcome+'Taker']?'later_taker_on_side':'first_taker_on_side',state.makCount?'after_any_maker':'before_any_maker',state[t.outcome+'Buys']?'side_already_bought':'side_first_purchase',state[t.outcome==='Up'?'DownBuys':'UpBuys']?'opposite_already_bought':'opposite_not_bought',t.price<=.46000001?'price_at_most_46c':'price_above_46c',`${Math.floor(t.elapsed/60)*60}s`,`${(Math.floor(t.price/.05)*.05).toFixed(2)}..${((Math.floor(t.price/.05)+1)*.05).toFixed(2)}`]) {
        const row=takerContext[context]??{};
        row[t.sizeClass]=(row[t.sizeClass]||0)+1;
        takerContext[context]=row;
      }
      state.tkCount++;
      state.takerShares+=t.qty;
      state[t.outcome+'Taker']++;
      if(t.sizeClass==='50 shares') state.taker50++;
      if(t.sizeClass==='5 USD') state.taker5++;
    }
    if(t.role==='maker') {state[t.outcome+'Maker']+=t.qty;state.makCount++;}
    state[t.outcome+'Buys']++;
    state[t.outcome]+=t.qty;
    state.spent+=t.net;
    perMarket.set(t.window,state);
  }
  const markets=[...perMarket.values()];
  const sideTotals=['Up','Down'].map(outcome=>{
    const all=markets.filter(r=>r[outcome]>0);
    const maker=all.filter(r=>r[outcome+'Maker']>0);
    return {outcome,markets:all.length,totalShareQuantiles:qs(all,outcome),makerMarkets:maker.length,
      makerTotalShareQuantiles:qs(maker,outcome+'Maker'),makerTotalShareModes:top(maker,r=>r[outcome+'Maker'].toFixed(3)),
      makerSum50:maker.filter(r=>close(r[outcome+'Maker'],50,.00001)).length,
      makerSumWithinPointOneOf50:maker.filter(r=>close(r[outcome+'Maker'],50,.1)).length,
      makerSumOver50:maker.filter(r=>r[outcome+'Maker']>50.00001).length};
  });
  const takerClasses=Object.fromEntries(['50 shares','5 USD','100 shares','10 USD','other'].map(size=>{
    const rs=data.filter(r=>r.role==='taker'&&r.sizeClass===size);
    return [size,{n:rs.length,priceQuantiles:qs(rs,'price'),elapsedQuantiles:qs(rs,'elapsed'),cashQuantiles:qs(rs,'net'),
      sizeQuantiles:qs(rs,'qty'),above46:rs.filter(r=>r.price>.46000001).length}];
  }));
  const pricesForFifty=['Up','Down'].map(outcome=>{
    const rs=data.filter(r=>r.role==='taker'&&r.outcome===outcome&&r.sizeClass==='50 shares');
    return {outcome,count:rs.length,priceQuantiles:qs(rs,'price'),elapsedQuantiles:qs(rs,'elapsed'),
      maxPrices:rs.toSorted((a,b)=>b.price-a.price).slice(0,3).map(r=>[r.price,r.window,r.elapsed]),
      above46:rs.filter(r=>r.price>.46000001).length};
  });
  return {markets:markets.length,both:markets.filter(m=>m.Up>0&&m.Down>0).length,
    singleUp:markets.filter(m=>m.Up>0&&m.Down===0).length,singleDown:markets.filter(m=>m.Down>0&&m.Up===0).length,
    taker50Markets:markets.filter(m=>m.taker50>0).length,repeatedTaker50Markets:markets.filter(m=>m.taker50>1).length,
    taker5CountPerActiveMarketQuantiles:qs(markets.filter(m=>m.taker5>0),'taker5'),
    taker5Before150:data.filter(r=>r.role==='taker'&&r.sizeClass==='5 USD'&&r.elapsed<150).length,
    taker5From150:data.filter(r=>r.role==='taker'&&r.sizeClass==='5 USD'&&r.elapsed>=150).length,
    marketCostQuantiles:qs(markets,'spent'),sideTotals,takerContext,takerClasses,pricesForFifty};
}

const months=top(rows,r=>day(r.ts).slice(0,7),100).map(([m])=>m).sort().map(m=>{
  const data=rows.filter(x=>day(x.ts).startsWith(m));
  const stats=roleSide(data.filter(x=>x.side==='BUY'));
  return {month:m,fills:data.length,buys:data.filter(t=>t.side==='BUY').length,sells:data.filter(t=>t.side==='SELL').length,
    maker:stats.filter(x=>x.role==='maker').reduce((s,r)=>s+r.count,0),maker46:stats.filter(x=>x.role==='maker').reduce((s,r)=>s+r.price46,0),
    taker:stats.filter(x=>x.role==='taker').reduce((s,r)=>s+r.count,0),
    taker50:stats.filter(x=>x.role==='taker').reduce((s,r)=>s+r.shares50,0),taker5:stats.filter(x=>x.role==='taker').reduce((s,r)=>s+r.notional5,0),roleSide:stats};
});

const batch={start:coverage.first,end:coverage.end,firstBTC5m:rows[0].ts,apiActivities,apiTaker,marketCounts,
  btc5mFills:rows.length,btc5mBuys:buys.length,btc5mSells:rows.length-buys.length,unmatchedRelevant,repeatedActivityKeys,matchedByTransaction,
  methods:{timezone:'Europe/Moscow',taker50:'50 shares ±0.00001',taker5:'price × shares, $5 ±$0.01, excluding fills classified as 50 shares',
    role:'Exact multiset join to taker-only trade feed. Older records fallback to unique same wallet/transaction/token/side/timestamp and matching price.',
    quantiles:'Minimum, P10, median, P90, maximum'},
  months,regime:{n:regime.length,start:regimeStart,roleSide:roleSide(regime),...detail(regime)},
  last30:{n:last30.length,start:last30Start,roleSide:roleSide(last30),...detail(last30)},last7:{n:last7.length,start:last7Start,roleSide:roleSide(last7),...detail(last7)}};
fs.writeFileSync(`${root}/sizing.json`,JSON.stringify(batch,null,2));
fs.writeFileSync(`${root}/normalized-5m.json`,JSON.stringify(rows));
console.log({apiActivities,apiTaker,btc5mFills:rows.length,btc5mBuys:buys.length,btc5mSells:rows.length-buys.length,firstBTC5m:day(rows[0].ts),unmatchedRelevant,repeatedActivityKeys,matchedByTransaction});
console.table(months.map(({roleSide,...m})=>({...m,pctMaker46:pct(m.maker46,m.maker),pctTakerModes:pct(m.taker50+m.taker5,m.taker)})));
console.log('Last 30 days:');
console.table(batch.last30.roleSide.map(({mostCommonShares,mostCommonDollarSizes,elapsedQuantiles,notionalQuantiles,priceQuantiles,...r})=>({...r,quantityMedian:r.quantityQuantiles[2],quantityQuantiles:undefined,common:mostCommonShares.slice(0,5).map(x=>x.join('×')).join(' ')})));
console.log(JSON.stringify({last30: {takerClasses:batch.last30.takerClasses,takerContext:batch.last30.takerContext,sideTotals:batch.last30.sideTotals,priceFifty:batch.last30.pricesForFifty},
  last7:{roles:batch.last7.roleSide.map(({mostCommonShares,mostCommonDollarSizes,...r})=>r),takerClasses:batch.last7.takerClasses}},null,2));
