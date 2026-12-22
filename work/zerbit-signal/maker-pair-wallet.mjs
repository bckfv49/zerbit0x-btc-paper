import {sweep} from './strategy.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {gunzipSync} from 'node:zlib';
import {readMarkets,ARCHIVE, START, SPLIT, END, loadOracle, loadSpot, inputMarket, pairAt} from './market-input.mjs';

const exactDay=END-86400;
const walletFile='work/zerbit-history/normalized-5m.json';
const maker=t=>t.side==='BUY'&&t.role==='maker'&&Math.abs(t.price-.46)<1e-5;
const small=t=>t.side==='BUY'&&t.role==='taker'&&t.sizeClass==='5 USD';
const big=t=>t.side==='BUY'&&t.role==='taker'&&t.sizeClass==='50 shares';
const side=t=>t.outcome==='Up'?0:1;
const sum=(values)=>values.reduce((a,b)=>a+b,0);
const asDay=t=>new Date(t*1000).toISOString().slice(0,10);
const round=x=>Math.round(x*100)/100;
const quantile=(a,i)=>a.length?round(a[Math.floor((a.length-1)*i)]):null;
function distribution(values){
  const sorted=values.toSorted((a,b)=>a-b);
  return {n:sorted.length,p10:quantile(sorted,.1),median:quantile(sorted,.5),p90:quantile(sorted,.9)};
}
const all=JSON.parse(fs.readFileSync(walletFile)).filter(t=>t.window>=START&&t.window<END);
const grouped=new Map();
for(const t of all)(grouped.get(t.window)??grouped.set(t.window,[]).get(t.window)).push(t);
const meta=new Map(readMarkets().map(m=>[m.start,m]));
const resolutions=new Map(JSON.parse(fs.readFileSync('work/zerbit-history/resolutions-current-regime.json')).map(m=>[m.condition_id,m]));
const spot=loadSpot(START-86400,END),oracle=loadOracle();
function spotAt(feed,ms){
  const second=Math.floor(ms/1000);
  for(let t=second;t>=second-4;t--){
    const i=t-feed.first;
    if(feed.rx[i]<=ms&&Number.isFinite(feed.x[i]))return feed.x[i];
  }
  return NaN;
}
const results={};
for(const [id,from,to] of [['baseline',START,SPLIT],['week',SPLIT,END],['exactDay',exactDay,END]]){
  const dataStats={activeMarkets:0,expectedMarkets:(to-from)/300,availableWithMaker:0,availableWithoutMaker:0};
  const makerTimes=[],makerSizes=[],makerFills=[],latestMakerTimes=[],lag=[],clipTimes=[],benefit=[],soloBenefit=[];
  const comparison={},groups={},matched={};
  const pair={coOccurrence:0,firstMakerBeforeFirst5:0,first5BeforeFirstMaker:0,first5Tie:0,postMakerClips:0,
    sameSideAsMaker:0,oppositeMaker:0,ambiguousMakerSide:0,positiveWorstCase:0,improveWorstCase:0,
    smallerPosition:0,noPosition:0,samePosition:0,largerPosition:0,bothMakerSides:0,pairedMarketFirstOpposite:0};
  const coverage={clipWindows:0,makerWindows:0,makerSeenBefore150:0,clipWindowsWithoutMaker:0,clipWindowsWithEarlierMaker:0,
    hasLate5:0,early50Windows:0,exactMakerMatches:0,matchedLateControls:0,matchedCasesWithEarlierMaker:0};
  const pnl={withEarlierMaker:{net:0,n:0},withoutEarlierMaker:{net:0,n:0},maker:{net:0,n:0},
    withEarlierMakerSameSide:{net:0,n:0},withEarlierMakerOppositeSide:{net:0,n:0}};

  for(const [start,rows] of grouped){
    if(start<from||start>=to)continue;
    dataStats.activeMarkets++;
    const market=meta.get(start);
    const official=resolutions.get(rows[0].condition);
    const sharesPayout=official?.payouts?.length===2?official.payouts.map(p=>p/1e6):market?[Number(market.winner===0),Number(market.winner===1)]:null;
    const addPnl=(row,key)=>{
      if(sharesPayout){pnl[key].n++;pnl[key].net+=sharesPayout[side(row)]*row.qty-row.net;}
    };
    const exact=start>=exactDay;
    const file=path.join(ARCHIVE,'dec09','compact',`${start}.json.gz`);
    const data=market&&(exact&&fs.existsSync(file)?JSON.parse(gunzipSync(fs.readFileSync(file))):inputMarket(market));
    const time=t=>exact&&data?.walletTimes?.[t.tx]!=null?data.walletTimes[t.tx]:t.elapsed*1000;
    const chronological=rows.toSorted((a,b)=>time(a)-time(b));
    const makers=chronological.filter(maker),clips=chronological.filter(small);
    const firstM=makers[0],firstC=clips[0];
    const firstTime=firstM?time(firstM):Infinity;
    const before150=makers.some(t=>time(t)<150000);
    const laterThan150=clips.some(t=>time(t)>=150000);
    const early50=chronological.some(t=>big(t)&&time(t)<150000);
    coverage.clipWindows+=Number(clips.length>0);
    coverage.clipWindowsWithoutMaker+=Number(clips.length>0&&!firstM);
    coverage.clipWindowsWithEarlierMaker+=Number(clips.some(t=>time(t)>firstTime));
    coverage.hasLate5+=Number(laterThan150);
    coverage.early50Windows+=Number(early50);
    for(const key of [early50?'early50':'noEarly50','allActive']){
      const cell=(comparison[key]??={byMaker:{n:0,late:0},withoutMaker:{n:0,late:0}})[before150?'byMaker':'withoutMaker'];
      cell.n++;cell.late+=Number(laterThan150);
    }
    if(firstM){
      coverage.makerWindows++;
      coverage.makerSeenBefore150+=Number(before150);
      makerTimes.push(firstTime/1000);
      latestMakerTimes.push(Math.max(...makers.map(time))/1000);
      pair.bothMakerSides+=Number(new Set(makers.map(side)).size>1);
      for(const s of [0,1]){
        const sizes=makers.filter(t=>side(t)===s).map(t=>t.qty);
        if(sizes.length)makerSizes.push(sum(sizes));
      }
      makerFills.push(...makers.map(t=>t.qty));
      coverage.exactMakerMatches+=makers.filter(t=>exact&&data?.walletTimes?.[t.tx]!=null).length;
      dataStats.availableWithMaker+=Number(Boolean(data));
    }else dataStats.availableWithoutMaker+=Number(Boolean(data));
    if(firstC){
      clipTimes.push(time(firstC)/1000);
      if(firstM){
        pair.coOccurrence++;
        const gap=(time(firstC)-firstTime)/1000;
        if(gap>0){pair.firstMakerBeforeFirst5++;pair.pairedMarketFirstOpposite+=Number(side(firstM)!==side(firstC));}
        else if(gap<0)pair.first5BeforeFirstMaker++;
        else pair.first5Tie++;
      }
    }
    const preceding=t=>chronological.filter(u=>u.side==='BUY'&&time(u)<time(t));
    for(const row of makers)addPnl(row,'maker');
    for(const t of clips){
      const tMs=time(t), earlier=preceding(t), first=earlier.find(maker), s=side(t);
      const quantities=[0,1].map(s=>sum(earlier.filter(u=>side(u)===s).map(u=>u.qty)));
      const totalCost=sum(earlier.map(x=>x.net));
      const change=Math.min(quantities[s]+t.qty,quantities[1-s])-Math.min(...quantities)-t.net;
      const group=first?'withEarlierMaker':'withoutEarlierMaker';
      groups[group]??={fills:0,price:[],atSeconds:[],oppPrices:[]};
      groups[group].fills++;
      groups[group].price.push(t.price);
      groups[group].atSeconds.push(tMs/1000);
      addPnl(t,group);
      if(first){
        pair.postMakerClips++;
        lag.push((tMs-time(first))/1000);
        const priorMaker=earlier.filter(maker);
        if(new Set(priorMaker.map(side)).size>1)pair.ambiguousMakerSide++;
        else if(side(first)===s){pair.sameSideAsMaker++;addPnl(t,'withEarlierMakerSameSide');}
        else {pair.oppositeMaker++;groups[group].oppPrices.push(t.price);addPnl(t,'withEarlierMakerOppositeSide');}
        pair.improveWorstCase+=Number(change>0);
        pair.positiveWorstCase+=Number(Math.min(...quantities)-totalCost+change>0);
        if(quantities[s]<quantities[1-s]-1e-6)pair.smallerPosition++;
        else if(quantities[s]>quantities[1-s]+1e-6)pair.largerPosition++;
        else if(quantities[s]>0)pair.samePosition++;
        else pair.noPosition++;
        benefit.push(change);
        if(earlier.every(maker))soloBenefit.push(change);
      }
      if(tMs<150000||tMs>290000||!data?.book)continue;
      const caseTime=tMs-(exact&&data.walletTimes?.[t.tx]!=null?250:3000);
      const here=pairAt(data.book,caseTime);
      if(!here)continue;
      const hereAsk=here[s][3][0][0];
      let candidate;
      for(const offset of [-15,15,-25,25,-35,35,-45,45,-55,55]){
        const at=caseTime+offset*1000;
        if(at<150000||at>290000||chronological.some(u=>Math.abs(time(u)-at)<6500))continue;
        // Keep the maker cohort and wallet inventory identical to the case.
        if(chronological.some(u=>time(u)!==tMs&&((time(u)<tMs)!==(time(u)<at))))continue;
        const book=pairAt(data.book,at);
        if(!book||Math.abs(book[s][3][0][0]-hereAsk)>.04)continue;
        candidate={book,at};break;
      }
      if(!candidate)continue;
      coverage.matchedLateControls++;
      coverage.matchedCasesWithEarlierMaker+=Number(Boolean(first));
      const set=(matched[group]??={});
      const feat=(book,at)=>{
        const feed=exact?oracle:spot,abs=start*1000+at;
        const fast=(spotAt(feed,abs)/spotAt(feed,abs-3000)-1)*10000*(s===0?1:-1);
        const [ask]=book[s][3][0];
        const clip=sweep(book[s][3],{dollars:5,maxPrice:ask},market.fee);
        const improve=clip&&Math.min(quantities[s]+clip.qty,quantities[1-s])-Math.min(...quantities)-clip.cost;
        return {impulse:Number.isFinite(fast)?fast>=1:null,cheaper:ask<=book[1-s][3][0][0],
          stockLock:first&&clip?improve>=.15:null,belowComplement:ask<.54};
      };
      const a=feat(here,caseTime),b=feat(candidate.book,candidate.at);
      for(const k of Object.keys(a)){
        if(a[k]==null||b[k]==null)continue;
        const entry=set[k]??={n:0,case:0,control:0};
        entry.n++;entry.case+=Number(a[k]);entry.control+=Number(b[k]);
      }
    }
  }
  for(const v of Object.values(groups)){
    v.price=distribution(v.price);v.atSeconds=distribution(v.atSeconds);v.oppPrices=distribution(v.oppPrices);
  }
  for(const v of Object.values(pnl))v.net=round(v.net);
  results[id]={period:[asDay(from),asDay(to)],dataStats,coverage,comparison,pair,groups,matched,pnl,
    distribution:{firstMakerSec:distribution(makerTimes),lastMakerSec:distribution(latestMakerTimes),
      makerFillQty:distribution(makerFills),makerQtyPerMarketSide:distribution(makerSizes),
      makerMarketSideNear50:makerSizes.filter(x=>Math.abs(x-50)<=.02).length,
      makerMarketSideOver50:makerSizes.filter(x=>x>50.02).length,firstClipSec:distribution(clipTimes),
      gapMakerToLaterClipSec:distribution(lag),worstCaseIncrement:distribution(benefit),makerOnlyPrePositionIncrement:distribution(soloBenefit)}};
}
fs.writeFileSync(path.join(ARCHIVE,'maker-pair-wallet.json'),JSON.stringify(results,null,2));
console.log(JSON.stringify(Object.fromEntries(Object.entries(results).map(([k,v])=>[k,{coverage:v.coverage,comparison:v.comparison,pair:v.pair,matched:v.matched,d:v.distribution}])),null,2));
