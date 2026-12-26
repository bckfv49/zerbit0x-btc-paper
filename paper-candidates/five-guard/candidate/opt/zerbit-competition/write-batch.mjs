// Group the writes caused by one synchronous event. No timer or in-memory
// buffer may delay a decision past the return of its handler. FULL durability
// is retained for orders, fills, settlements and account state.
export function writer(db){
 let collecting=false,started=false
 function touch(){
  if(collecting&&!started&&!db.isTransaction){
   db.exec('BEGIN IMMEDIATE')
   started=true
  }
 }
 function batch(fn){
  if(collecting||db.isTransaction)return fn()
  collecting=true
  try{
   const value=fn()
   if(value?.then)throw Error('asynchronous ledger batch')
   if(started)db.exec('COMMIT')
   return value
  }catch(error){
   if(started&&db.isTransaction)db.exec('ROLLBACK')
   throw error
  }finally{collecting=false;started=false}
 }
 return {touch,batch}
}
// Only derived, replaceable price observations use WAL NORMAL. A later
// payment or order must never inherit this policy, even after an exception.
export function telemetry(db,fn){
 if(db.isTransaction||db.location?.()===null)return fn()
 db.exec('PRAGMA synchronous=NORMAL')
 try{return fn()}finally{db.exec('PRAGMA synchronous=FULL')}
}
