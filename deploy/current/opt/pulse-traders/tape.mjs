export class Tape{
 candles=new Map()
 reports=new Map()
 newest=0
 lastReport=0
 put(t,price,at){
  if(!(Number.isSafeInteger(t)&&t>0&&t%1000===0&&t<=at&&Number.isFinite(price)&&price>0))return false
  if(this.candles.has(t))return false
  this.candles.set(t,price)
  this.newest=Math.max(t,this.newest)
  return true
 }
 oracle(t,p,at){
  if(!(Number.isSafeInteger(t)&&t>0&&t%1000===0&&Number.isFinite(p)&&p>0&&Number.isSafeInteger(at)&&at>=t))return
  if(!this.reports.has(t))this.reports.set(t,{p,at})
  this.lastReport=Math.max(t,this.lastReport)
 }
 trim(at){
  for(const k of this.candles.keys())if(k<at-4500000)this.candles.delete(k)
  for(const k of this.reports.keys())if(k<at-1800000)this.reports.delete(k)
 }
 mean(t,n){
  let sum=0
  for(let i=0;i<n;i++)sum+=this.candles.get(t-1000*i)
  return sum/n
 }
 volatility(t){
  if(this.vol?.t===t&&this.vol.threshold)return this.vol
  let sum=0,short=0,s300
  const older=[]
  for(let i=0;i<3900;i++){
   const k=t-i*1000
   const x=this.candles.get(k),prev=this.candles.get(k-1000)
   if(!x||!prev)break
   sum+=Math.log(x/prev)**2
   if(i===59)short=Math.sqrt(sum/60)
   if(i%300===299){
    if(i===299)s300=Math.sqrt(sum/300)
    else older.push(Math.sqrt(sum/300))
    sum=0
   }
  }
  if(!s300&&s300!==0)return null
  older.sort((a,b)=>a-b)
  // 75th percentile (nearest rank) of the preceding 12 disjoint 5-minute
  // windows ending BEFORE the current rolling window. All data is causal.
  const threshold=older.length===12?Math.max(.00005,older[8]):null
  return this.vol={t,s60:short,s300,threshold,sigma:Math.max(.000015,Math.hypot(short,s300)/Math.SQRT2)}
 }
}
