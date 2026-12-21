// Shared by the paper ledgers. Only the read-only lookup can be retried
// in this process. A failed write can invalidate cash, rows and replay indexes.
export async function settleMarkets({ids, rows, pending, json, now, payout, db, state,
                                     fault, apply, save, committed}) {
  for (let i=0; i<ids.length; i+=20) {
    const batch=ids.slice(i,i+20)
    const request=keys=>json('https://data-api.polymarket.com/v2/resolutions?condition='+keys.join(','))
    let data
    try {
      data=(await request(batch)).data
      if (batch.length===1 && data.some(r=>r.status==='resolved' && !payout(r,batch))) {
        const row=rows.find(r=>r.condition===batch[0]) ?? pending?.[batch[0]]
        if (row && now()>(row.start+360)*1000) {
          const slug='btc-updown-5m-'+(row.start-300)
          const previous=await json('https://gamma-api.polymarket.com/events/slug/'+slug)
          const other=previous.markets.find(v=>v.slug===slug)?.conditionId
          if (/^0x[0-9a-f]{64}$/i.test(other) && other!==batch[0]) {
            data=(await request([batch[0],other])).data
            state.groupChecks=(state.groupChecks??0)+1
          }
        }
      }
      if (!Array.isArray(data) || data.some(r=>!r || typeof r!=='object')) throw Error('bad response')
    } catch {
      fault('settlement')
      return
    }
    for (const result of data) {
      const p=payout(result,batch)
      if (!p) continue
      const id=result.condition_id
      const batchRows=rows.filter(row=>!row.payouts && row.condition===id)
      if (!batchRows.length && !pending?.[id]) continue
      const settledAt=now()
      db.exec('BEGIN IMMEDIATE')
      try {
        apply(batchRows,id,p,settledAt)
        save()
        db.exec('COMMIT')
      } catch (error) {
        // FULL or IOERR may already have rolled back the entire transaction.
        if (db.isTransaction) db.exec('ROLLBACK')
        throw error
      }
      committed?.(batchRows)
    }
  }
}

export function fatalSettlement(error) {
  // Do not call save(), report() or graceful shutdown with dirty memory.
  // systemd restarts from the last committed SQLite state.
  console.error('settlement_fatal',Number.isInteger(error?.errcode)?error.errcode:'internal')
  process.exit(74)
}
