// BTC paper hypotheses. The windows are observed in public activity.
// Direction, quote spacing, risk budgets and size scaling are experimental.
import {normcdf,fee} from './strategy.mjs'
export const deposit=4114, delay=175, cap=82.28, daily=205.70
// Name, supported periods in seconds, gross buy cap per market, max unpaired shares, retry interval in seconds.
export const specs={
 mo:['mo-money',[300,900,14400,86400],60,30,6],
 rat:['ratue',[300],5,32,14],
 egh:['EGH',[900],80,40,18],
 shark:['Sharky6999',[300,86400],12,12,4],
 grid:['DSP · Maker',[300],80,30,5],
 gridT:['DSP · Taker',[300],80,30,6],
 wex:['wexjoe2',[900],45,40,14],
 dust:['dustedfloor',[300],50,30,9],
 purple:['purple-lamp-tree',[300],55,50,10],
 tms:['tmsd-test',[300,900],75,24,5],
 bone:['Bonereaper · Taker',[300],82,30,6],
 pre:['Bonereaper · Maker',[300],32,20,8],
 zer:['zerbit0x · Maker',[300],30,50,7]
}
export const ids=Object.keys(specs)
export const mergeModels=new Set(['mo','purple','dust'])
export const round=x=>Math.round(x*1e6)/1e6
// One initial buy order per market once any shares fill. Keep the prior
// rule for windows already in progress at the cutover (21 Dec, 12:10 MSK).
const singleCycleFrom=1797844200
const down=(x,t)=>round(Math.floor((x+1e-9)/t)*t)
export function frame(m,tape,now,frozenWex=false){
 const t=tape.newest, last=tape.candles.get(t), sec=now/1000-m.start
 const past=tape.candles.get(t-15000)
 const vol=tape.volatility(t)
 if(!last||!past||!vol||now-t>2500||t>now)return null
 const v=vol.sigma*last, mom=(last-past)/(v*Math.sqrt(15))
 const ref=ms=>{const r=tape.reports.get(ms);return r&&r.at<=now?r.p:null}
 const a=ref(m.start*1000),end=ref(m.end*1000)
 const wrong=a&&m.official&&Math.abs(a-m.official)>.01
 if(wrong)return null
 const K=m.official||a
 const base={sec,mom,K,up:null,final:null}
 // A price known only at settlement is never used for entry.
 if(now>=m.end*1000&&K&&end&&m.period===300)base.final=end>=K?0:1
 if(sec>=0&&K&&t>=m.start*1000&&now<m.end*1000){
  let r=t
  while(!ref(r)&&now-r<4800)r-=1000
  if(!ref(r)||now-r>=4800||(!frozenWex&&(now-r>4000||now-t>2000)))return base
  const mean=tape.mean(r,60),then=tape.candles.get(r)
  if(!Number.isFinite(mean)||!then)return base
  const left=(m.end*1000-t)/1000
  if(frozenWex){
   // Keep the 15m control on its original estimator throughout the study.
   base.z=(last+ref(r)-mean-K)/(v*Math.sqrt(Math.max(30,left)))
  }else{
   const basis=ref(r)-mean,spot=last+basis
   if(!(spot>0&&K>0&&Number.isInteger(left)&&left>0))return base
   // Same right-boundary convention as pulse-ab. Known seconds are fixed.
   const avg=left>=60?spot:(tape.mean(t,60-left)+basis)*(60-left)/60+spot*left/60
   const varianceTime=left>=60?left-40:left**3/10800
   const sd=Math.max(.02,vol.sigma*spot*Math.sqrt(varianceTime))
   if(!Number.isFinite(avg+sd))return base
   base.avg=avg;base.left=left
   base.z=(avg-K)/sd
  }
  base.up=normcdf(base.z)
 }
 return base
}
// Only buys use this gate. A reduction in existing inventory is still allowed.
export function takerEntry(m,x,b,eligible,limit){
 const t=m.tickSize
 if(!Number.isFinite(x.up)||x.up<0||x.up>1||x.sec<0||!(t>0&&m.rate>=0&&m.rate<=.1))return null
 let best=null
 for(const side of [0,1]){
  const ask=b[side].ask,q=side?1-x.up:x.up
  if(!eligible(side)||!(ask>0&&ask<1&&ask<=limit))continue
  const net=px=>q-px-fee(px,1,m.rate)
  const edge=net(ask)
  if(edge<.015-1e-10||best&&edge<=best.edge)continue
  // Distances are cents. A finer tick changes valid prices, not risk.
  const next=round(ask+Math.max(.01,t))
  const px=next<=limit&&next<1&&net(next)>=.015-1e-10?next:ask
  best={side,px,edge}
 }
 return best
}
export function propose(id,m,x,b,p,now,explain){
 const out=[]
 const filtered=reason=>{explain?.(reason);return out}
 if(!x||!specs[id][1].includes(m.period))return filtered(x?'period':'no_frame')
 const t=m.tickSize,sec=x.sec,D=m.period,mid=(b[0].bid+b[0].ask)/2
 const cent=Math.max(.01,t)
 const bids=b.map(z=>z.bid),asks=b.map(z=>z.ask)
 const prices=i=>p.qty[i]>0?p.basis[i]/p.qty[i]:0
 const pair=(i,k)=>p.qty[1-i]>p.qty[i]?k-prices(1-i):1
 const fav=mid>=.5?0:1,cheap=1-fav
 function add(i,q,price,why,until,ttl=10,sell=false,passive=true){
  q=Math.floor(q*100)/100
  const px=passive?down(Math.min(price,bids[i]),t):round(price)
  const deadline=Math.min((m.start+until)*1000,now+ttl*1000)
  if(i<0||i>1||q<m.min||!(px>0&&px<1))return filtered('size_or_price')
  if(deadline<=now+delay)return filtered('deadline')
  if(!passive&&Math.abs(px/t-Math.round(px/t))>1e-6)return filtered('off_tick')
  if(passive&&px>=asks[i])return filtered('post_cross')
  out.push({side:i,qty:q,px,sell,passive,why,deadline})
 }
 function take(i,q,why,until,slip=1,limit=1-t){
  if(asks[i]<=limit)add(i,q,Math.min(limit,asks[i]+slip*cent),why,until,1,false,false)
  else filtered('price_cap')
 }
 if(id==='shark'){
  if(p.spent)return filtered('spent')
  if(D===300&&sec>=285&&sec<320&&x.accepting===true){
   const post=sec>=300
   if(post?![0,1].includes(x.final):!Number.isFinite(x.up)||x.up<0||x.up>1)return filtered(post?'close_twap':'probability')
   const i=post?x.final:(x.up>=.5?0:1)
   // Before close only the causal forecast is visible. After close both
   // time-stamped TWAP reports must already have been received.
   const q=post?1:(i?1-x.up:x.up),ask=asks[i]
   if(!(q>=.995))return filtered('probability')
   if(!(ask>=.985&&ask<=.999))return filtered('price_band')
   if(!(q>ask+fee(ask,1,m.rate)))return filtered('edge')
   if(!(b[i].SELL?.get(ask)>0))return filtered('thin')
   take(i,10,post?'close_twap':'final_window',post?320:300,0,.999)
  }else if(D===86400&&sec>0&&sec<D-60){
   if(!(Math.abs(x.z||0)>=1.9))return filtered('distance')
   const i=x.up>.5?0:1
   if(!(bids[i]>=.9&&bids[i]<=.99))return filtered('price_band')
   if(!(Math.max(x.up,1-x.up)>bids[i]+.005))return filtered('day_edge')
   add(i,10,.99,'day_far',D-60,40)
  }else return filtered(D===300&&sec>=285&&sec<320?'acceptance':'window')
  return out
 }
 if(sec>=D||b.some(z=>!(z.bid>0&&z.ask<1&&z.ask>z.bid)||z.ask-z.bid>.08))return out
 if(id==='pre'){
  if(sec< -52||sec>=0)return out
  for(const i of [0,1]){
   if(bids[i]>=.45&&bids[i]<=.52)add(i,10,.50,'pre_bid',0,12)
  }
  return out
 }
 if(id==='bone'||id==='gridT'){
  const grid=id==='gridT',end=grid?250:266
  if(sec<(grid?15:0)||sec>=end)return out
  const v=takerEntry(m,x,b,i=>grid?bids[i]>=.1:asks[i]>=.06,grid?.93:.94)
  if(v)add(v.side,10,v.px,grid?'grid_edge':'cross_edge',end,1,false,false)
  return out
 }
 if(id==='wex'){
  if(sec< -60||sec>=875)return out
  const i=p.qty[0]>0?0:p.qty[1]>0?1:-1
  if(i!==-1&&bids[i]<=.15){
   add(i,p.qty[i],Math.max(t,bids[i]-2*cent),'stop15',875,1,true,false)
   return out
  }
  if(sec>565||p.exited||Math.abs(x.mom)<.35)return out
  const side=x.mom>0?0:1
  if(i>=0&&side!==i)return out
  const px=bids[side]
  if(sec<0?(px<.45||px>.55):(px<.35||px>.9))return out
  if(sec>=0&&(x.up===null||(side?1-x.up:x.up)<px+.01))return out
  add(side,20,px,sec<0?'momentum_pre':'direction',565,15)
  return out
 }
 if(sec<0)return out
 if(id==='mo'&&x.up!==null&&sec>=5&&sec<D-15){
  const fair=.65*mid+.35*x.up
  for(const i of [0,1]){
   const skew=(p.qty[i]-p.qty[1-i])/1500
   const target=(i?1-fair:fair)-Math.max(.01,t)-skew
   const price=Math.min(target,pair(i,.995))
   if(price>bids[i]-.07)add(i,15,price,'value_pair',D-15,D>900?30:10)
  }
 }
 if(id==='rat'&&sec>=70&&sec<225&&bids[cheap]>=.01&&bids[cheap]<=.2){
  if(!p.qty[1-cheap]){
   for(const offset of [0,1,3]){
    const px=down(bids[cheap]-offset*cent,t)
    if(px>=.01&&px<=.20)add(cheap,Math.min(16,Math.floor(1.37/px)),px,'ladder',225,22)
   }
  }
 }
 if(id==='egh'&&sec>=12&&sec<849){
  for(const i of [0,1]){
   const deficit=p.qty[1-i]-p.qty[i]
   if(deficit<0)continue
   const px=deficit>0?pair(i,.97):.48
   add(i,deficit>0?Math.min(20,deficit):20,px,'pair97',849,35)
  }
 }
 if(id==='grid'&&sec>=15&&sec<250){
  for(const i of [0,1]){
   if(bids[i]<.1||asks[i]>.93)continue
   add(i,10,bids[i],'grid_top',250,11)
   add(i,10,bids[i]-2*cent,'grid_deep',250,14)
  }
 }
 if(id==='dust'&&sec>=8&&sec<255){
  if(!p.spent&&sec<75&&bids[cheap]>=.39&&bids[cheap]<=.46){
   add(cheap,15,.43,'early42',75,15)
  }else if(p.spent){
   for(const i of [0,1]){
    if(bids[i]<.4||bids[i]>.8)continue
    if(p.qty[i]<p.qty[1-i])add(i,Math.min(10,p.qty[1-i]-p.qty[i]),pair(i,.99),'hedge99',255,15)
    else if(m.start<singleCycleFrom&&i===fav&&x.up!==null&&(i?1-x.up:x.up)>bids[i]+.02)add(i,10,bids[i],'middle',255)
   }
  }
 }
 if(id==='purple'&&sec>=15&&sec<245){
  const single=m.start>=singleCycleFrom
  if((!single||!p.spent)&&bids[fav]>=.60&&bids[fav]<=.95)add(fav,15,bids[fav],'favorite',245,10)
  if(p.qty[fav]>=10&&bids[cheap]<=.15&&
     (!single||p.qty[fav]-p.qty[cheap]>=5&&prices(fav)+bids[cheap]<=.99+1e-9))
   add(cheap,5,bids[cheap],'tail',245,15)
 }
 if(id==='tms'&&sec>=5&&sec<D-15){
  for(const i of [0,1]){
   const extra=p.qty[i]-p.qty[1-i]
   if(extra>=8){
    const px=asks[i]
    if(px>0&&px<1&&px>bids[i])out.push({side:i,qty:8,px,sell:true,passive:true,why:'reduce',deadline:Math.min(now+7500,(m.end-15)*1000)})
   }else add(i,8,pair(i,.995),'turnover',D-15,8)
  }
 }
 if(id==='zer'&&sec>=10&&sec<260){
  if(!p.spent&&sec<120&&bids[cheap]>=.40&&bids[cheap]<=.46){
   add(cheap,50,.46,'first46',120,12)
  }else if(p.spent&&sec>=120){
   const i=p.qty[0]>p.qty[1]?1:0
   if(p.qty[i]===0&&p.qty[1-i]>=10){
    const px=Math.min(bids[i],pair(i,.99))
    if(px>=.1)add(i,Math.min(12,Math.floor(5/px),Math.floor(p.qty[1-i]/2)),px,'partial',260,18)
   }
  }
 }
 return out
}
