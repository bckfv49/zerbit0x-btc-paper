import {probe} from './paired-core.mjs'
export function pick(sec,last,prev,anchor) {
 if(sec<240||sec>=300||![last,prev,anchor].every(v=>Number.isFinite(v)&&v>0))return
 const move=last-prev,side=move>0?0:1,gap=(last-anchor)*(side?-1:1)
 if(Math.abs(move)+1e-8>=30&&gap>=-20-1e-8)return {side,move,gap}
}
export function lateFill(levels,dollars,rate,min){
 if(!levels?.length||levels[0][0]<.01||levels[0][0]>.05)return {reason:'price'}
 return probe(levels,{dollars,maxPrice:.05},rate,min)
}