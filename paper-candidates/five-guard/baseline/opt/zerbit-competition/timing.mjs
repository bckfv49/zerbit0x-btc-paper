import {appendFile} from 'node:fs/promises'

// Diagnostics only. One append at a time, bounded even if storage stalls.
// Never retry a failed append blindly: the OS may have written a prefix.
export function timingLog(file,fault,append=appendFile) {
  const queue=[]
  let pending=null
  async function drain(){
    while(queue.length){
      const batch=queue.splice(0).join('')
      try { await append(file,batch) }
      catch { fault('timing_io') }
    }
  }
  function schedule(){
    pending=drain().finally(()=>{
      pending=null
      if(queue.length)schedule()
    })
  }
  return {
    add(row){
      if(queue.length>=120){fault('timing_backlog');return}
      queue.push(row.join(',')+'\n')
      if(!pending)schedule()
    },
    async flush(){
      while(pending)await pending
    }
  }
}
