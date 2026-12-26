import fs from 'node:fs'
const feed='0x0002ee6757e8822c00d273bc340fc24c9cafe123a4ff2ea1dbdb31944bc7d95f'
export class Oracle{
 reports=new Map()
 constructor(path){this.path=path;this.invalidate()}
 invalidate(){this.offset=0;this.partial='';this.reports.clear();this.prune=0}
 poll(now){
  const s=fs.statSync(this.path)
  if(s.ino!==this.ino||this.offset>s.size){this.ino=s.ino;this.invalidate()}
  if(s.size===this.offset)return
  if(s.size-this.offset>4800000){this.offset=s.size-4800000;this.partial=''}
  const fd=fs.openSync(this.path,'r')
  try{
   const b=Buffer.alloc(s.size-this.offset)
   const n=fs.readSync(fd,b,0,b.length,this.offset)
   this.offset+=n
   const lines=(this.partial+b.toString('utf8',0,n)).split('\n')
   this.partial=lines.pop()
   for(const row of lines){
    let x;try{x=JSON.parse(row)}catch{continue}
    const t=x.observed_at_ms,rx=x.vpsMs,p=Number(x.price)
    if(x.event==='price'&&x.feed_id===feed&&Number.isSafeInteger(t)&&Number.isSafeInteger(rx)&&
       rx>=t&&rx<=now+1000&&Number.isFinite(p)&&p>0&&!this.reports.has(t))this.reports.set(t,{rx,p})
   }
  }finally{fs.closeSync(fd)}
  if(now>=this.prune){
   for(const t of this.reports.keys())if(t<now-14400000)this.reports.delete(t)
   this.prune=now+60000
  }
 }
}

