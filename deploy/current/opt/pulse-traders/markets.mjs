import {get} from './inputs.mjs'
const tags={300:'5m',900:'15m',14400:'4h',86400:'1d'}
const eastern=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',hour:'numeric',hourCycle:'h23'})
export function targets(now,start){
 const secs=Math.floor(now/1000),out=new Map()
 const add=(start,period)=>{
  const slug='btc-updown-'+tags[period]+'-'+start
  out.set(slug,{slug,start,period,end:start+period})
 }
 for(const period of [300,900]){
  const t=Math.floor(secs/period)*period
  if(t>=start)add(t,period)
  if(t+period-secs<=90&&t+period>=start)add(t+period,period)
  if(period===300&&secs-t<=38&&t-period>=start)add(t-period,period)
 }
 // Find local midnight / 04 / 08 / 12 / 16 / 20 in New York, including DST changes.
 for(const period of [14400,86400]){
  let s=Math.floor(secs/3600)*3600
  for(let n=0;n<27;n++,s-=3600){
   const h=Number(eastern.format(s*1000))
   if(period===14400?h%4===0:h===12){add(s,period);break}
  }
 }
 return out
}
export function parseMarket(req,e){
 const m=e.markets?.find(x=>x.slug===req.slug)
 if(!m||m.closed||m.acceptingOrders!==true)throw Error('inactive')
 const tokens=m.positionIds??JSON.parse(m.clobTokenIds)
 const f=m.feeSchedule,min=+m.orderMinSize,tickSize=+m.orderPriceMinTickSize
 const finish=Date.parse(m.endDate)/1000
 if(Date.parse(m.eventStartTime)/1000!==req.start||!Number.isSafeInteger(finish)||
   (finish!==req.end&&!(req.period>=14400&&Math.abs(finish-req.end)===3600))||
   JSON.parse(m.outcomes).join(',')!=='Up,Down'||tokens.length!==2||tokens[0]===tokens[1]||
   !tokens.every(x=>typeof x==='string'&&/^\d+$/.test(x))||!/^0x[0-9a-f]{64}$/i.test(m.conditionId)||
   !m.description.includes('60-second')||!m.description.includes('btc-usd-twap-60s')||
   f?.takerOnly!==true||f.exponent!==1||!Number.isFinite(f.rate)||f.rate<0||f.rate>.10||
   !(min>0&&min<=100)||![.1,.01,.001,.0001].includes(tickSize))throw Error('metadata')
 return {...req,end:finish,tokens,condition:m.conditionId,rate:f.rate,min,tickSize,official:+e.eventMetadata?.priceToBeat||null}
}
export async function fetchMarket(req){
 return parseMarket(req,await get('https://gamma-api.polymarket.com/events/slug/'+req.slug))
}
export function resolved(m,v){
 if(!v||v.slug!==m.slug||v.conditionId!==m.condition||v.closed!==true||
    !(v.umaResolutionStatus==='resolved'||v.resolutionStatus==='resolved')||Date.parse(v.endDate)!==m.end*1000||
    JSON.parse(v.outcomes).join(',')!=='Up,Down')return null
 const a=JSON.parse(v.outcomePrices).map(Number)
 return a.length===2&&a[0]===1&&a[1]===0?0:a.length===2&&a[0]===0&&a[1]===1?1:null
}