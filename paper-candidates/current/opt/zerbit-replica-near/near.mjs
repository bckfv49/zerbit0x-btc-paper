// Optional, offline/paper only. Provide the original Replica signal function.
// Prices are Binance BTCUSDT one-second closes. "t" is the end (exclusive) in ms.
export function atOpen(start, closes) {
  if (!Number.isSafeInteger(start) || start % 300 || closes.length < 60) return
  let sum = 0
  for (let i=0; i<60; i++) {
    const row = closes.at(i-60)
    if (row?.t !== (start - 59 + i)*1000 || !Number.isFinite(row.c) || row.c<=0) return
    sum += row.c
  }
  return Object.freeze({start, price:sum/60})
}

export function nearSignal(original, leg, sec, closes, prior, ref) {
  if (!ref || !Number.isSafeInteger(ref.start) || ref.start % 300 ||
      !Number.isFinite(ref.price) || ref.price<=0 ||
      !Number.isInteger(sec) || sec<0 || sec>=300 || closes.length<7 ||
      !['big','small'].includes(leg)) return
  for (let i=1;i<=7;i++) {
    const q=closes.at(-i)
    if (q?.t!==(ref.start+sec+1-i)*1000 || !Number.isFinite(q.c) || q.c<=0) return
  }
  // An out-of-range tick is ignored. Never place a deferred signal on a later tick.
  if (Math.abs(closes.at(-1).c - ref.price)>25) return
  return original(leg,sec,closes,prior)
}
