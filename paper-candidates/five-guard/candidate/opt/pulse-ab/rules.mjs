// Independent portfolios. References share precisely the same signal, server clock,
// market events and execution proof with their challengers.
import {candidate,allowed} from './base/replica-rules.mjs'
import {select,plan,possiblePrice} from './base/shadow-rules.mjs'
import {probe} from './base/paired-core.mjs'
import {fee} from './base/strategy.mjs'
export const profiles={}
function add(id,group,label,base,opts={}){
 profiles[id]={id,group,label,base,delay:175,...opts}
}
for(const [id,group]of Object.entries({rep:'Replica',rf:'Replica Fast',v3:'V3',vf:'V3 Fast',rg:'Replica + Gravia',vg:'V3 + Gravia'})){
 const model={v3:id[0]==='v',fast:id.endsWith('f'),oracle:id.endsWith('g'),kind:'core'}
 const name=model.oracle?'TWAP':'Контроль'
 add(id,group,name,id,model)
 add(id+'20',group,'60с · 20¢',id,{...model,floor:.20})
 for(const q of [15,20])add(id+'rx'+q,group,'60с · '+q+'¢ · R',id,{...model,floor:q/100,reaction:true})
 if(id==='vg')add('vgNear',group,'TWAP · Near',id,{...model,near:true})
}
for(const id of ['fav','adaptive']){
 const g=id==='fav'?'A1 Fav':'A1 Adaptive'
 for(const w of [0,150,240])add(id+(w||''),g,w?'≤'+w+' с':'Контроль',id,{kind:'a1',w})
}
add('maker','Maker 46¢','25 с','maker',{kind:'maker',ttl:25000,delay:750})
add('safe','Maker 46¢','6 с · защита','maker',{kind:'maker',ttl:6000,delay:750,safe:true})
for(const [id,label,fast,oracle] of [['moment','Свеча',false,false],['tick','Тики',true,false],['tickFair','Тики · TWAP',true,true]])
 add(id,'Taker 155–255',label,'moment',{kind:'moment',fast,oracle,delay:750})
export const all=Object.values(profiles)
export const name=a=>a.group+' · '+a.label
export const exposure=(o,r)=>(o.dollars??(o.shares*o.maxPrice))*(1+r)+.0001
export const probability=(f,side)=>f?.exact===true&&!f.hold&&Number.isFinite(f.p)&&f.p>=0&&f.p<=1?(side?1-f.p:f.p):null
export function reaction(g,start){
 return !!g&&g.market===start&&g.decided>=start-90&&g.decided<start&&g.samples>=10&&Number.isFinite(g.edge)&&g.edge>0
}
export function allowLarge(model,sec,side,gap,g,start){
 if(model.floor&&sec<60)return 'first60'
 if(model.near&&(!Number.isFinite(gap)||gap*(side?-1:1)<-25))return 'distance'
 if(model.reaction&&!reaction(g,start))return 'reaction'
}
export function visibility(price,model){return !model.floor||price+1e-10>=model.floor}
// Depth and fee at decision time only. Never discard an actual fill retroactively.
// Retain the old sweep limit for the frozen variants. The three repriced
// portfolios also require a 0.5 cent net cushion at their worst permitted tick.
export function priceGate(intent,levels,m,f,margin,flexible=false){
 const q=probability(f,intent.side)
 if(q===null)return {hold:'oracle'}
 const fill=probe(levels,intent.order,m.rate,m.min).fill
 if(!fill)return {hold:'thin'}
 const paid=fill.cost/fill.qty
 if(q-paid+1e-10<margin)return {hold:'edge'}
 if(flexible){
  const tick=m.tickSize
  if(!(tick>0&&Number.isFinite(tick)&&m.rate>=0&&m.rate<=.1))return {hold:'metadata'}
  const price=n=>+(n*tick).toFixed(6)
  let n=Math.floor((Math.min(intent.order.maxPrice,q-.005)+1e-10)/tick)
  while(n>0&&price(n)+fee(price(n),1,m.rate)>q-.005+1e-10)n--
  const order={...intent.order,maxPrice:price(n)}
  if(n<=0||!probe(levels,order,m.rate,m.min).fill)return {hold:'thin'}
  return {...intent,order,p:q,paid,edge:q-paid,margin}
 }
 let cap=0,cost=0,n=0
 for(const [p,size]of levels){
  if(p>intent.order.maxPrice+1e-9)break
  cap=p;n+=size;cost+=size*p
  if(intent.order.shares?n>=intent.order.shares-1e-8:cost>=intent.order.dollars-1e-8)break
 }
 return {...intent,order:{...intent.order,maxPrice:cap},p:q,paid,edge:q-paid,margin}
}
export function largeOrSmall(a,leg,side,prior,move,cap,context,depth,miss=()=>{}){
 const {sec,m,frame,gate,gap}=context
 const big=leg==='big'||leg==='early'
 if(big){
  const hold=allowLarge(a,sec,side,gap,gate,m.start)
  if(hold)return {hold}
 }
 if(!depth?.length)return {hold:'thin'}
 const ask=depth[0][0]
 if(!visibility(ask,a))return {hold:'lowPrice'}
 let order
 if(a.v3){
  if(!possiblePrice(leg,ask))return miss('price_band')
  const planned=plan(leg,sec,prior,depth,m.rate,m.min)
  if(!planned.order)return miss(planned.reason||'no_order')
  order=planned.order
 }else{
  if(!allowed(leg,sec,prior))return miss('cooldown_or_limit')
  if(ask>cap)return miss('price_cap')
  order=big?{shares:50,maxPrice:cap}:{dollars:5,maxPrice:cap}
 }
 if(!order)return miss('no_order')
 const i={side,leg,move,ask,order,gap,partial:leg==='big'&&!a.oracle}
 if(a.id==='vg'||a.id==='rg'){
  const hold=distanceGate(a,m,side,ask,gap)
  return hold?{hold}:priceGate(i,depth,m,frame(),.02,true)
 }
 return a.oracle?priceGate(i,depth,m,frame(),.045):i
}
// The three live TWAP accounts only. Preserve the controls, Near and
// the independent first-minute, price-floor and reaction cohorts.
export function distanceGate(a,m,side,ask,gap){
 if(m.start<1797865200||!['vg','rg','tickFair'].includes(a.id))return
 if(!Number.isFinite(gap))return 'distance_missing'
 if(gap*(1-2*side)<-25)return 'distance'
 if(ask<.20)return 'cheap'
}
export function momentum(a,prior,x,side,depth,frame,m,miss=()=>{}){
 if(x.sec<155||x.sec>255)return miss('time')
 if(Math.abs(x.move)<2||!Number.isFinite(x.move))return miss('move')
 if(prior.length>=2||(prior.length&&x.sec-prior.at(-1)<20))return miss('cooldown_or_limit')
 const ask=depth?.[0]?.[0]
 if(!(ask>=.23&&ask<=.75))return miss(ask==null?'thin':'price_band')
 const i={side,leg:'moment',move:x.move,ask,order:{dollars:5,maxPrice:Math.min(.75,+(ask+.02).toFixed(5))}}
 if(!probe(depth,i.order,m.rate,m.min).fill)return {hold:'thin'}
 if(!a.oracle)return i
 const current=frame()
 const gap=current?.spot-current?.K
 const hold=distanceGate(a,m,side,ask,gap)
 return hold?{hold}:priceGate({...i,...(Number.isFinite(gap)?{gap}:{})},depth,m,current,.01,true)
}
export function makerPlan(a,books,frame,price){
 const [u,d]=books.map(b=>b.ask)
 if(u===d)return
 const side=u<d?0:1,ask=Math.min(u,d)
 if(ask<=.46||ask>.52)return
 const p=probability(frame,side)
 if(a.safe&&(!Number.isFinite(price)||price<=0||p===null||p<.49))return {hold:'unsafe'}
 return {side,ask,p,spot:price,leg:'maker',post:true,order:{shares:50,maxPrice:.46}}
}
export function cancelRisk(i,f,spot){
 const p=probability(f,i.side)
 if(p===null||!Number.isFinite(spot)||spot<=0||!(i.spot>0))return 'feed'
 if((spot/i.spot-1)*10000*(i.side?-1:1)<=-2.5+1e-9)return 'adverse'
 if(p<.48)return 'probability'
}
export function signals(sec,closes){
 const move=1e4*(closes[6].c/closes[3].c-1)
 const leg=select(sec,move)
 const rep=[]
 for(const k of ['big','small']){
  const v=candidate(k,sec,closes)
  if(v)rep.push({...v,leg:k})
 }
 return {move,v3:leg?[{leg,move,side:move>0?0:1}]:[],rep}
}

