import {deposit,delay,cap,daily,round,frame} from '../pulse-traders/rules.mjs'
export {deposit,delay,cap,daily,round,frame}
// Scaled paper variants. No maker/taker rebates or reward credits.
export const specs={
 z46:['zerbit0x · 46¢',[300],30,50,5],
 turn:['tmsd-test · Taker',[300,900],75,24,5],
 split:['SPLIT + SELL',[300,900],50,5,12]
}
export const ids=Object.keys(specs)
export const mergeModels=new Set()
export function propose(id,m,x,b,p,now){
 const out=[]
 if(!x||!specs[id][1].includes(m.period))return out
 const D=m.period,s=x.sec,t=m.tickSize
 if(s>=D||b.some(v=>!(v.bid>0&&v.ask<1&&v.ask>v.bid)||v.ask-v.bid>.08))return out
 function quote(side,qty,px,sell,passive,why,ttl,end){
  const deadline=Math.min((m.start+end)*1000,now+ttl*1000)
  if(qty<m.min||!(px>0&&px<1)||deadline<=now+delay)return
  if(passive&&(sell?px<=b[side].bid:px>=b[side].ask))return
  out.push({side,qty,px:round(px),sell,passive,why,deadline})
 }
 if(id==='z46'&&s>=10&&s<270){
  if(!p.spent){
   // Direction is a hypothesis. Join the cheaper side in a near-even book.
   const i=b[0].bid+b[0].ask<=1?0:1
   if(b[i].bid>=.46&&b[i].bid<=.50)quote(i,50,.46,false,true,'fixed46',18,120)
  }else if(s>=120){
   const i=p.qty[0]>p.qty[1]?1:0,px=b[i].bid
   if(p.qty[i]===0&&p.qty[1-i]>=10&&px>=.10&&px<=.53)
    quote(i,Math.min(12,Math.floor(5/px),Math.floor(p.qty[1-i]/2)),px,false,true,'hedge',15,260)
  }
 }
 if(id==='turn'&&s>=5&&s<D-15){
  // Active turnover control on the same horizons as tmsd-test. No rebate tier assumed.
  const i=p.qty[0]>=p.qty[1]?0:1
  if(p.qty[i]-p.qty[1-i]>=8&&b[i].bid>=.13){
   quote(i,8,Math.max(t,b[i].bid-t),true,false,'reduce',1,D-15)
  }else{
   for(const j of [0,1]){
    if(b[j].ask>=.13&&b[j].ask<=.93)
     quote(j,8,b[j].ask+t,false,false,'cross',1,D-15)
   }
  }
 }
 if(id==='split'&&p.split&&now>=p.usable&&s>=-58&&s<D-12){
  const sold=p.qty.map(q=>round(p.split-q))
  if(b[0].ask+b[1].ask<1.01-1e-8)return out
  for(const i of [0,1]){
   if(sold[i]>=.000001)continue
   const other=sold[1-i]
   // At most one five-share clip per leg. Only quote from existing inventory.
   const px=b[i].ask
   if(other>0&&px+p.sale[1-i]/other<1.01-1e-8)continue
   quote(i,5,px,true,true,'split_ask',14,D-12)
  }
 }
 return out
}
