// No implied zero: null, false, blanks and missing fields are not prices.
const pair=v=>Array.isArray(v)&&v.length===2
export const validTokens=v=>pair(v)&&v[0]!==v[1]&&[v[0],v[1]].every(t=>typeof t==='string'&&/^\d+$/.test(t))
export const sameTokens=(a,b)=>validTokens(a)&&validTokens(b)&&a[0]===b[0]&&a[1]===b[1]
export const sameMarket=(a,b)=>!!a&&!!b&&a.slug===b.slug&&a.condition===b.condition&&a.end===b.end&&sameTokens(a.tokens,b.tokens)
export const validPayout=v=>pair(v)&&((v[0]===1e6&&v[1]===0)||(v[0]===0&&v[1]===1e6))
function array(v){
 if(typeof v!=='string')return v
 try{return JSON.parse(v)}catch{return null}
}
export function binary(prices){
 if(!pair(prices))return null
 const [a,b]=prices
 if((a===1||a==='1')&&(b===0||b==='0'))return 0
 if((a===0||a==='0')&&(b===1||b==='1'))return 1
 return null
}
export function gammaWinner(m,v){
 if(!m||!v||!m.slug||!m.condition||!Number.isSafeInteger(m.end)||v.slug!==m.slug||
    v.conditionId!==m.condition||v.closed!==true||v.acceptingOrders!==false||
    typeof v.endDate!=='string'||Date.parse(v.endDate)!==m.end*1000)return null
 const states=['umaResolutionStatus','resolutionStatus'].filter(k=>v[k]!=null)
 if(!states.length||states.some(k=>v[k]!=='resolved'))return null
 const fields=['clobTokenIds','positionIds'].filter(k=>Object.hasOwn(v,k))
 if(!fields.length||fields.some(k=>!sameTokens(m.tokens,array(v[k]))))return null
 const labels=array(v.outcomes)
 if(!pair(labels)||labels[0]!=='Up'||labels[1]!=='Down')return null
 return binary(array(v.outcomePrices))
}
