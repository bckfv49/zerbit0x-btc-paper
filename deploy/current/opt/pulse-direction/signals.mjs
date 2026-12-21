// Independent paper research. Price series are indexed by closed second.
// Never pass a future observation, execution, payout or wallet into score().
import {normcdf} from '../zerbit-competition/strategy.mjs'
const sum=a=>a.reduce((x,y)=>x+y,0)
const median=a=>{const b=[...a].sort((a,b)=>a-b);return (b[b.length>>1]+b[(b.length-1)>>1])/2}
export function student(z,standard=true){
 // t5 has variance 5/3. Normalize when sigma denotes an actual std deviation.
 const x=Math.atan(z/Math.sqrt(standard?3:5))
 return .5+(x+2*Math.sin(2*x)/3+Math.sin(4*x)/12)/Math.PI
}
export function imbalance(asks,bids,n=3){
 if(!asks||!bids||Math.min(asks.length,bids.length)<n||asks[0][0]<=bids[0][0])return null
 for(const levels of [asks,bids])for(let i=0;i<n;i++){
  const [price,qty]=levels[i]
  if(!(price>0&&price<1&&qty>0&&Number.isFinite(qty)))return null
  if(i&&(levels===asks?price<=levels[i-1][0]:price>=levels[i-1][0]))return null
 }
 const mass=a=>sum(a.slice(0,n).map(([,q],k)=>q/2**k))
 const b=mass(bids),a=mass(asks)
 return b>0&&a>0?(b-a)/(a+b):null
}
export function windowPrice(t,end,lag,avg,spot,basis,sigma,K){
 // Inclusive [end - lag - 59, end - lag]. The first unknown close
 // carries the full random-walk increment, the last carries 1/60.
 const rem=Math.max(0,end-lag-t),n=Math.min(60,rem),known=60-n
 const expected=(known?avg(end-lag-n,known)*known/60:0)+n*spot/60+basis
 const variance=Math.max(0,rem-60)+n*(n+1)*(2*n+1)/21600
 const sd=Math.max(.02,Math.sqrt(variance)*sigma)
 return {expected,sd,z:(expected-K)/sd}
}
export function frame({start,at,t,spot,flow,report}){
 if(t*1000>at||at-t*1000>2000||t<start||t>=start+300||!Number.isInteger(t))return null
 const cl=s=>{const a=report(s);return s<=t&&a?.rx>=s*1000&&a.rx<=at?a.p:NaN}
 const K=cl(start),P=spot(t)
 if(!(P>0&&K>0))return null
 function avg(s,n){let v=0;for(let i=0;i<n;i++)v+=spot(s-i);return v/n}
 const basis=[],sq=[]
 let old=NaN
 for(let j=0;j<15;j++){
  const u=t-j,v=cl(u)
  if(!Number.isFinite(v))continue
  if(!Number.isFinite(old)&&at-u*1000<=4000)old=v-avg(u,60)
  basis.push(v-avg(u-3,60))
 }
 if(basis.length<10||!Number.isFinite(old))return null
 for(let j=0;j<900;j++){
  const a=spot(t-j),b=spot(t-j-1)
  if(!(a>0&&b>0))return null
  sq.push((Math.log(a/b)*P)**2)
 }
 const rms=n=>Math.sqrt(sum(sq.slice(0,n))/n)
 const ew=n=>{let v=0,w=0;for(let i=0;i<n*6;i++){const f=Math.exp(-i/n);v+=sq[i]*f;w+=f}return Math.sqrt(v/w)}
 const vr=rms(30)/Math.max(rms(900),.00001)
 const sigma=Math.max(P*.000015,Math.hypot(ew(5),ew(30),rms(600))/Math.sqrt(3))
 const b=median(basis),e=start+300
 const y=windowPrice(t,e,3,avg,P,b,sigma,K),v=windowPrice(t,e,0,avg,P,old,sigma,K)
 if(!Number.isFinite(y.z+v.z+vr))return null
 // Coarser alternative to exchange receive times. Use complete seconds
 // only, plus a conservative 500 ms delivery allowance for all flow.
 const c=Math.min(t,Math.floor((at-500)/1000))
 function cvd(k){let s=0;for(let j=0;j<30;j++)s+=flow(c-j,k);return s}
 return {anchor:K,prob:student(y.z),rawT:student(y.z,false),normal:normcdf(y.z),plain:normcdf(v.z),
    gap:P+b-K,basis:b,vr,sigma,cash:cvd(0),um:cvd(1),by:cvd(2)}
}
export function score({side,leg,initial,bid,prev,rate,refGap,sec},f){
 const ask=initial?.[0]?.[0],sign=1-2*side
 if(![0,1].includes(side)||!(ask>0&&ask<1&&rate>=0&&rate<=.1))return {}
 const paid=ask+rate*ask*(1-ask),large=leg==='big'||leg==='early'
 const bp=bid?.[0]?.[0],mid=bp>0&&bp<ask?(bp+ask)/2:NaN
 const fair=x=>side?1-x:x
 const accept=x=>Number.isFinite(x)&&fair(x)>=paid+.02
 const skew=imbalance(initial,bid),prior=imbalance(prev?.a,prev?.b)
 const strong=skew!==null&&skew>0
 const pair=skew!==null&&prior!==null
 const aligned=f&&sign*f.cash>0
 const close=Number.isFinite(refGap)&&Math.abs(refGap)<=25
 return {
  control:true,near:close,late:!large,lateNear:!large&&close,early:large,
  withFrame:!!f,withBook:skew!==null,withPair:pair,
  withSpot:Number.isFinite(f?.cash),withPerps:Number.isFinite(f?.cash+f?.um+f?.by),
  top3:strong,flip:pair&&skew-prior>-.35,
  // An additional veto only. The existing book and risk gates always apply.
  flipAvailable:!pair||skew-prior>-.35,
  noFlat:f?.vr>=.7,pulse:f?.vr>1.8,cvd:!!aligned,
  futures:!!aligned&&sign*f.um>0,bybit:!!aligned&&sign*f.by>0,
  consensus:!!aligned&&sign*f.by>0&&sign*f.um>0,
  gaussian:accept(f?.plain),shift:accept(f?.normal),student:accept(f?.prob),unscaled:accept(f?.rawT),
  withMid:Number.isFinite(mid+f?.normal),
  mixed:Number.isFinite(mid+f?.normal)&&(mid+fair(f.normal))/2>=paid+.02,
  blend:!!f&&f.vr>=.7&&accept(f.prob),
  // Only the last minute uses the shifted fair value for this rule.
  lastMinute:sec<240||accept(f?.prob),
  bookAndFlow:strong&&!!aligned
 }
}
