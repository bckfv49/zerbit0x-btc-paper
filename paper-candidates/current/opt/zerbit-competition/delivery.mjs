// Observe other sockets BEFORE execution. Never combine depth across streams
// and never choose by execution price. Original result wins even on a miss.
export function deliver(pool, primary, side, at, delay, oneSided, done, commit, fast=false) {
  const head=primary.cursors[side], seq=head?.seq, epoch=head?.epoch
  const orig=primary.broken, stats=pool.health
  const bump=key=>{stats[key]=(stats[key]??0)+1}
  let proof,conflict=false,paired=false
  const spare=pool.spare
  // The two Fast models can trigger a few ms apart on the same move.
  // Subscribe once, validate each order at its OWN target time. Never reuse
  // a price, proof, or a stale snapshot from the earlier decision.
  const armed=fast&&spare?.wakeAt!=null&&at>=spare.wakeAt&&at-spare.wakeAt<=350&&spare.book
  if(armed&&spare.wakeAt!==at)bump('sharedStandby')
  for(const {book:alt,release} of (armed?[...pool.lanes,spare]:pool.lanes)){
    if(!alt||alt===primary||alt.meta.condition!==primary.meta.condition||!epoch||
       (alt!==armed&&(!alt.synced(at)||alt.cursors[side]?.epoch!==epoch||alt.cursors[side].seq>seq)))continue
    paired=true
    const broken=alt.broken
    release.add(alt,side,at,delay,oneSided,r=>{
      if(alt===armed&&r.reason)bump('standby'+delay+'_'+r.reason)
      if(r.reason||r.epoch!==epoch||!Number.isSafeInteger(r.seq)||r.seq<seq||r.at!==at+delay||
         !Number.isSafeInteger(r.observedAt)||
         r.observedAt<r.at||r.observedAt>r.at+(release.wait??primary.limit)||!r.levels?.length)return
      // A new snapshot is not in itself evidence for the target. Releases
      // must first see a sequenced pair dated between the signal and target,
      // then a continuous later event. No post-target depth is used.
      if(alt===armed&&(!Number.isFinite(r.age)||r.age<0||r.age>delay))return
      if(alt===armed)bump('standby'+delay+'_verified')
      if(!proof)proof={r,alt,broken}
      else if(proof.r.seq!==r.seq||proof.r.ahead!==r.ahead||
        proof.r.levels.length!==r.levels.length||
        r.levels.some(([p,q],i)=>proof.r.levels[i][0]!==p||proof.r.levels[i][1]!==q))conflict=true
    })
  }
  if(paired)bump('paired')
  pool.release(primary).add(primary,side,at,delay,oneSided,r=>{
    if(r.reason==='watermark_timeout'){
      bump('timeouts')
      if(conflict)bump('diverged')
      if(proof&&!conflict&&Math.floor(r.observedAt/300000)===Math.floor(at/300000)&&pool.live(primary)&&!primary.blocked&&!primary.failed&&
         primary.broken===orig&&primary.cursors.every(c=>c?.epoch===epoch&&c.seq<=proof.r.seq)&&
         proof.r.observedAt<=r.observedAt&&!pool.release(primary).guard?.blocked(r.observedAt)){
        const {alt,broken}=proof
        if(pool.live(alt)&&!alt.blocked&&!alt.failed&&alt.broken===broken&&
            alt.cursors.every(c=>c?.epoch===epoch)){
          bump('rescued')
          if(alt===armed){bump('standbyRescued');spare.hold=at+5400}
          // The proof was timely, but the decision to use it was made only now.
          return done({...proof.r,backup:true,confirmedAt:proof.r.observedAt,observedAt:r.observedAt},alt)
        }
      }
    }
    done(r,primary)
  },commit)
}
