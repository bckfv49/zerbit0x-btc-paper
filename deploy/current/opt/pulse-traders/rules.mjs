// BTC paper hypotheses. The windows are observed in public activity.
// Direction, quote spacing, risk budgets and size scaling are experimental.
import {normcdf} from './strategy.mjs'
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
const down=(x,t)=>round(Math.floor((x+1e-9)/t)*t)
export function frame(m,tape,now){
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
  if(!ref(r)||now-r>=4800)return base
  const mean=tape.mean(r,60),then=tape.candles.get(r)
  if(!Number.isFinite(mean)||!then)return base
  const left=(m.end*1000-t)/1000
  const implied=last+ref(r)-mean
  base.up=normcdf((implied-K)/(v*Math.sqrt(Math.max(30,left))))
  base.z=(implied-K)/(v*Math.sqrt(Math.max(30,left)))
 }
 return base
}
export function propose(id,m,x,b,p,now){
 const out=[]
 if(!x||!specs[id][1].includes(m.period))return out
 const t=m.tickSize,sec=x.sec,D=m.period,mid=(b[0].bid+b[0].ask)/2
 const bids=b.map(z=>z.bid),asks=b.map(z=>z.ask)
 const prices=i=>p.qty[i]>0?p.basis[i]/p.qty[i]:0
 const pair=(i,k)=>p.qty[1-i]>p.qty[i]?k-prices(1-i):1
 const fav=mid>=.5?0:1,cheap=1-fav
 function add(i,q,price,why,until,ttl=10,sell=false,passive=true){
  q=Math.floor(q*100)/100
  const px=passive?down(Math.min(price,bids[i]),t):round(price)
  const deadline=Math.min((m.start+until)*1000,now+ttl*1000)
  if(i<0||i>1||q<m.min||!(px>0&&px<1)||deadline<=now+delay)return
  if(!passive&&Math.abs(px/t-Math.round(px/t))>1e-6)return
  if(passive&&px>=asks[i])return
  out.push({side:i,qty:q,px,sell,passive,why,deadline})
 }
 function take(i,q,why,until,slip=1,limit=1-t){
  if(asks[i]<=limit)add(i,q,Math.min(limit,asks[i]+slip*t),why,until,1,false,false)
 }
 if(id==='shark'){
  if(p.spent)return out
  if(D===300&&sec>=309&&sec<337&&x.final!==null&&t<=.001){
   const i=x.final
   if(asks[i]>=.99&&asks[i]<=.999)take(i,10,'close_twap',337,0,.999)
   else if(bids[i]>=.99)add(i,10,.999,'close_twap_bid',337,7)
  }else if(D===86400&&sec>0&&sec<D-60&&Math.abs(x.z||0)>=1.9){
   const i=x.up>.5?0:1
   if(bids[i]>=.9&&bids[i]<=.99&&Math.max(x.up,1-x.up)>bids[i]+.005)
    add(i,10,.99,'day_far',D-60,40)
  }
  return out
 }
 if(sec>=D||b.some(z=>!(z.bid>0&&z.ask<1&&z.ask>z.bid)||z.ask-z.bid>.08))return out
 if(id==='bone'||id==='pre'){
  if(sec< -52||sec>=(id==='pre'?0:266)||id==='bone'&&sec<0&&p.spent>=10)return out
  for(const i of [0,1]){
   if(id==='pre'){
    if(bids[i]>=.45&&bids[i]<=.52)add(i,10,.50,'pre_bid',0,12)
   }else if(sec<0){
    if(asks[i]>=.46&&asks[i]<=.54)take(i,10,'pre_cross',0,1,.54)
   }else if(asks[i]>=.06&&asks[i]<=.94)take(i,10,'cross',266)
  }
  return out
 }
 if(id==='wex'){
  if(sec< -60||sec>=875)return out
  const i=p.qty[0]>0?0:p.qty[1]>0?1:-1
  if(i!==-1&&bids[i]<=.15){
   add(i,p.qty[i],Math.max(t,bids[i]-2*t),'stop15',875,1,true,false)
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
    const px=down(bids[cheap]-offset*t,t)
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
 if((id==='grid'||id==='gridT')&&sec>=15&&sec<250){
  for(const i of [0,1]){
   if(bids[i]<.1||asks[i]>.93)continue
   if(id==='grid'){
    add(i,10,bids[i],'grid_top',250,11)
    add(i,10,bids[i]-2*t,'grid_deep',250,14)
   }else take(i,10,'grid_cross',250,1,.93)
  }
 }
 if(id==='dust'&&sec>=8&&sec<255){
  if(!p.spent&&sec<75&&bids[cheap]>=.39&&bids[cheap]<=.46){
   add(cheap,15,.43,'early42',75,15)
  }else if(p.spent){
   for(const i of [0,1]){
    if(bids[i]<.4||bids[i]>.8)continue
    if(p.qty[i]<p.qty[1-i])add(i,Math.min(10,p.qty[1-i]-p.qty[i]),pair(i,.99),'hedge99',255,15)
    else if(i===fav&&x.up!==null&&(i?1-x.up:x.up)>bids[i]+.02)add(i,10,bids[i],'middle',255)
   }
  }
 }
 if(id==='purple'&&sec>=15&&sec<245){
  if(bids[fav]>=.60&&bids[fav]<=.95)add(fav,15,bids[fav],'favorite',245,10)
  if(p.qty[fav]>=10&&bids[cheap]<=.15)add(cheap,5,bids[cheap],'tail',245,15)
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
