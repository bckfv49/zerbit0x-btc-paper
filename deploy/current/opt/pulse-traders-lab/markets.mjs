import {parseMarket,fetchMarket,resolved} from '../pulse-traders/markets.mjs'
export {fetchMarket,parseMarket,resolved}
export function targets(now,start){
 const secs=Math.floor(now/1000),out=new Map()
 for(const period of [300,900]){
  for(let t=Math.floor(secs/period)*period;t<=secs+425;t+=period){
   if(t<start)continue
   const slug='btc-updown-'+(period/60)+'m-'+t
   out.set(slug,{slug,start:t,period,end:t+period})
  }
 }
 return out
}