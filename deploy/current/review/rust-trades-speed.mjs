// Repeat the Fast reader in isolation, alternating the first engine in each
// pair. Keeps the same recorded JSON, local timestamps and gaps in both runs.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {TradeWindow} from '../opt/zerbit-competition/trade-window.mjs'
import {native,newTradeReader} from '../opt/pulse-book/engine.mjs'

assert(native)
const trades=fs.readFileSync(process.argv[2],'utf8').trimEnd().split(/\r?\n/).map(line=>{
  const i=line.indexOf(' ')
  assert(i>0)
  return [Number(line.slice(0,i)),line.slice(i+1)]
})
const reps=12,n=trades.length*reps
function run(rust){
  let sum=0
  for(let i=0;i<reps;i++){
    const engine=new TradeWindow()
    const parse=rust?newTradeReader(TradeWindow,true):(raw,at)=>engine.push(JSON.parse(raw),at)
    for(const [at,msg] of trades){
      const tick=parse(msg,at)
      if(tick?.closes[0])sum+=tick.closes[0].c+tick.closes[3].c+tick.c
    }
  }
  return sum
}
const expected=run(false)
const times=[[],[]]
for(let i=0;i<24;i++){
  for(const k of i%2?[1,0]:[0,1]){
    const before=process.cpuUsage()
    const sum=run(k===1)
    const cpu=process.cpuUsage(before)
    assert.equal(sum,expected)
    if(i>=4)times[k].push((cpu.user+cpu.system)/n)
  }
}
function median(arr){
  const a=[...arr].sort((a,b)=>a-b)
  return (a[9]+a[10])/2
}
const [usJs,usRust]=times.map(median)
const wins=times[0].filter((v,i)=>times[1][i]<v).length
console.log(JSON.stringify({n,usJs,usRust,wins,times}))
