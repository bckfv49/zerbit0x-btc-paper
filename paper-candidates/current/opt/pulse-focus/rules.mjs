// Frozen paper study. A rule can see the signal and reports available at that instant only.
import {features} from './shadow-oracle.mjs'
import {sweep} from './strategy.mjs'
export const configs={
 rep:['Replica','replica','replica'],
 v3:['V3','latency-v3','v3'],
 repFast:['Replica Fast','fast-replica','replicaFast'],
 v3Fast:['V3 Fast','fast-v3','v3Fast'],
 repG:['Replica + Gravia','replica','replica'],
 v3G:['V3 + Gravia','gravia-v3','v3Gravia']
}
export const deposit=4114
export function verdict(id,{start,sec,side,at,rate,initial,leg,order,model},oracle){
 const cfg=configs[id]
 if(!cfg||cfg[2]!==model||!Number.isFinite(sec)||sec<0||sec>=300||!Number.isInteger(start)||start%300!==0||
   !Number.isSafeInteger(at)||at<start*1000||at>=(start+300)*1000||(side!==0&&side!==1))throw Error('wrong signal')
 if(leg!==(model.startsWith('v3')?'early':'big'))return {skip:'secondary'}
 if(sec<60)return {skip:'early'}
 if(sec>=150)return {skip:'late'}
 const ask=initial?.[0]?.[0]
 if(!Number.isFinite(ask)||ask<=0||ask>.46||order?.shares!==50||order.maxPrice!==.46||
   !(Number.isFinite(rate)&&rate>=0&&rate<=.10))return {skip:'invalid'}
 if(ask<=.10)return {skip:'low'}
 if(id!=='repG')return {}
 // Identical 50-share limit and execution as base Replica. The probability
 // criterion is an ex-ante estimate; the real paper fill may slip to the limit.
 const fill=sweep(initial,order,rate)
 if(!fill)return {skip:'thin'}
 if(!oracle)return {skip:'oracle'}
 const q=features(oracle,{start,at:at-start*1000,side,0:{fill}},false)
 const diag={cost:fill.cost/50,edge:q.ev,age:q.age,n:q.observations}
 return Number.isFinite(q.ev)?q.edge?{diag}:{skip:'edge',diag}:{skip:'oracle',diag}
}

