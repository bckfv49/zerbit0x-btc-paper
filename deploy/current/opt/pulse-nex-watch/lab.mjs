import {printId} from '../zerbit-competition/prints.mjs'
// Paper replay only. No I/O. Feed events in receive order, including gaps.
const EPS = 1e-8
const round = x => Math.round(x * 1e6) / 1e6
const floor = x => Math.floor(x * 1e6 + 1e-8) / 1e6
const fee = (q, p, rate) => Math.round(q * rate * p * (1 - p) * 1e5) / 1e5
const positive = x => Number.isFinite(x) && x > 0
const price = p => positive(p) && p < 1
const onTick = (p, tick) => Math.abs(p / tick - Math.round(p / tick)) < 1e-6
const ticks = [.1, .01, .005, .0025, .001, .0001]
const sides = [0, 1]
const names = ['pair', 'maker', 'guarded']
const horizons = [1, 5, 30]
const defaults = {
  delayMs:175, cancelMs:175, qty:10, depth:.5, maxAgeMs:500, ttlMs:10000,
  ackWindowMs:180, printLagMs:1500, markWindowMs:500, guardTicks:1,
  entrySec:15, stopSec:15, rebate:0
}

// Model two independent buy limits. min and the $1 test apply per order.
// Visible depth is a cap. The same offer cannot be spent twice within a leg.
function take(asks, qty, limit, rate, depth) {
  let q = 0, gross = 0, fees = 0, worst = 0
  for (const [px, n] of asks) {
    if (px > limit + EPS || q >= qty - EPS) break
    const part = floor(Math.min(round(qty - q), n * depth))
    if (!part) continue
    q = round(q + part)
    gross = round(gross + round(part * px))
    fees = round(fees + fee(part, px, rate))
    worst = px
  }
  return {q, gross, fees, cost:round(gross + fees), worst}
}

// Pure helpers also support synthetic, independently quoted bid/ask books.
// The live NEX input path below explicitly requires a mirrored BBO.
export function planPair(asks, {rate, min, qty = 10, depth = .5}) {
  const idx = [0, 0], used = [0, 0]
  let q = 0
  while (q < qty - EPS) {
    const u = asks[0][idx[0]], d = asks[1][idx[1]]
    if (!u || !d) break
    const marginal = u[0] + d[0] + rate * (u[0] * (1-u[0]) + d[0] * (1-d[0]))
    if (marginal >= 1 - EPS) break
    const avail = [floor(u[1] * depth) - used[0], floor(d[1] * depth) - used[1]]
    const part = round(Math.min(qty - q, ...avail))
    q = round(q + part)
    for (const i of sides) {
      if (avail[i] <= part + EPS) { idx[i]++; used[i] = 0 }
      else used[i] = round(used[i] + part)
    }
  }
  q = Math.floor(q * 100 + EPS) / 100
  if (q < min || !positive(q)) return null
  const legs = asks.map(a => take(a, q, 1, rate, depth))
  const edge = round(q - legs[0].cost - legs[1].cost)
  if (legs.some(l => l.q < q - EPS || l.gross < 1) || edge <= 0) return null
  return {q, limits:legs.map(l => l.worst), edge}
}

export function fillPair(asks, plan, {rate, depth = .5}) {
  const legs = asks.map((a, i) => {
    const l = take(a, plan.q, plan.limits[i], rate, depth)
    return l.gross >= 1 ? l : {q:0, cost:0, gross:0, fees:0, worst:0}
  })
  const [u,d] = legs
  const paired = Math.min(u.q, d.q)
  return {legs, paired, skew:round(Math.abs(u.q - d.q)), floorNet:round(paired - u.cost - d.cost)}
}

function marks() {
  return Object.fromEntries(horizons.map(h => [h, {n:0, miss:0, qty:0, negativeQty:0, dollars:0}]))
}
function statistics() {
  return {
    signals:0, orders:0, accepted:0, delayTotalMs:0, maxDelayMs:0, postCross:0, late:0, unobservedDepth:0,
    cancelRequests:0, adverseCancels:0, fillsBeforeCancelAck:0, qtyBeforeCancelAck:0,
    latePrintFills:0, queueAhead:0, queueConsumed:0, fills:0, filledOrders:0,
    tradedMarkets:0, quantity:0, spent:0, fees:0, peakSkew:0,
    settled:0, settledTrades:0, oneLeg:0, imbalanced:0, pairedQty:0,
    uncertain:0, uncertainFloor:0, net:0, peak:0, maxDrawdown:0, marks:marks()
  }
}
function position() {
  return {sent:false, orders:[], q:[0,0], spent:0, todo:[], unknown:[0,0]}
}
function risk(p) {
  // For each possible winner, all unconfirmed losing orders can fill and
  // all unconfirmed winning orders can miss. Do not book either as a fact.
  return round(Math.min(p.q[0]-p.unknown[1], p.q[1]-p.unknown[0]) - p.spent)
}
function cancel(o, s, at, c, adverse = false) {
  if (o.cancelAt != null || o.left <= 0) return
  o.cancelAt = at
  o.ack = at + c.cancelMs
  s.cancelRequests++
  if (adverse) s.adverseCancels++
}
function expire(p, s, rx, c) {
  for (const o of p.orders) {
    if (rx >= o.deadline) cancel(o, s, o.deadline, c)
  }
  p.orders = p.orders.filter(o => o.left > 0 && (o.ack == null || rx < o.ack + c.printLagMs))
}
function observe(p, s, rx, book, end) {
  if (!p.todo.length) return
  p.todo = p.todo.filter(x => {
    if (rx < x.target && rx < end) return true
    const h = s.marks[x.h]
    if (rx > x.until || rx >= end) { h.miss++; return false }
    if (!book || book[x.i].t < x.target) return true
    const delta = book[x.i].mid - x.px
    h.n++
    h.qty += x.q
    h.dollars += x.q * delta
    if (delta < -EPS) h.negativeQty += x.q
    return false
  })
}
function fill(p, s, i, q, cost, fees, t, end, c, first, px=cost/q) {
  if (!p.q[0] && !p.q[1]) s.tradedMarkets++
  p.q[i] = round(p.q[i] + q)
  p.spent = round(p.spent + cost)
  s.fills++
  if (first) s.filledOrders++
  s.quantity += q
  s.spent += cost
  s.fees += fees
  s.peakSkew = Math.max(s.peakSkew, Math.abs(p.q[0] - p.q[1]))
  for (const h of horizons) {
    const target = t + h * 1000
    if (target >= end) s.marks[h].miss++
    else p.todo.push({target, until:target+c.markWindowMs, h, i, q, px})
  }
}
function settle(p, s, winner) {
  if (p.unknown.some(x => x > 0)) {
    s.uncertain++
    s.uncertainFloor += risk(p)
    return
  }
  s.settled++
  const paired = Math.min(...p.q)
  if (!Math.max(...p.q)) return
  s.settledTrades++
  if (!paired) s.oneLeg++
  if (Math.abs(p.q[0] - p.q[1]) > EPS) s.imbalanced++
  s.pairedQty += paired
  s.net = round(s.net + p.q[winner] - p.spent)
  s.peak = Math.max(s.peak, s.net)
  s.maxDrawdown = Math.max(s.maxDrawdown, s.peak - s.net)
}

// Accepted input consists of verified snapshots. Reject stale, crossed,
// off-grid, malformed and non-mirrored books even when the caller slips.
function validLevels(a, tick, sign) {
  if (!Array.isArray(a) || !a.length) return false
  let prev = sign === 1 ? 0 : 1
  for (const level of a) {
    if (!Array.isArray(level)) return false
    const [px,q] = level
    if (!price(px) || !positive(q) || !onTick(px, tick) || (px-prev)*sign <= EPS) return false
    prev = px
  }
  return true
}
function snapshot(x, tick, c) {
  const {up:u, down:d, rx} = x
  if (x.broken || !ticks.includes(tick) || !u?.epoch || u.epoch !== d?.epoch ||
      !Number.isSafeInteger(u.seq) || u.seq < 0 || u.seq !== d.seq) return null
  const book = []
  for (const b of [u,d]) {
    const received = b.received ?? rx
    if (!Number.isSafeInteger(b.t) || b.t > rx || !Number.isSafeInteger(received) ||
        received > rx || rx-Math.min(b.t,received) > c.maxAgeMs ||
        !validLevels(b.bids, tick, -1) || !validLevels(b.asks, tick, 1)) return null
    const bid = b.bids[0][0], ask = b.asks[0][0]
    if (bid >= ask) return null
    book.push({t:b.t, received, bids:b.bids, asks:b.asks, bid, ask, mid:(bid+ask)/2})
  }
  return book
}
function metaOK(x) {
  const parts = /^(btc|eth)-updown-(5|15)m-(\d+)$/.exec(x.slug)
  return parts && +parts[3] === x.start && x.end === x.start + 60 * +parts[2] &&
    Number.isSafeInteger(x.start) && positive(x.min) && ticks.includes(x.tickSize) &&
    Number.isFinite(x.rate) && x.rate >= 0 && x.rate <= .1 &&
    Array.isArray(x.tokens) && x.tokens.length === 2 && x.tokens[0] !== x.tokens[1]
}

export class Lab {
  constructor(options = {}) {
    const c = this.params = Object.freeze({...defaults, ...options})
    for (const [k,v] of Object.entries(c)) {
      if (!(k in defaults) || !Number.isFinite(v) || v < 0 ||
          (k !== 'depth' && k !== 'qty' && !Number.isSafeInteger(v))) throw Error('Invalid parameter '+k)
    }
    if (!c.delayMs || !c.qty || Math.abs(c.qty*100-Math.round(c.qty*100)) > EPS ||
        !c.maxAgeMs || !c.depth || c.depth > 1 || !c.guardTicks ||
        c.rebate || !c.ttlMs || c.qty > 1e6) throw Error('Invalid paper settings')
    this.feed = {markets:0, books:0, gaps:0, invalid:0, nonMirror:0, outOfOrder:0,
      duplicateBooks:0, trades:0, duplicateTrades:0, reorderedTrades:0, badTrades:0, resolved:0}
    this.stats = Object.fromEntries(names.map(k => [k, statistics()]))
    Object.assign(this.stats.pair, {underOne:0, depthOK:0, minAskSum:null, minAllIn:null})
    this.markets = new Map()
    this.closed = new Set()
  }
  push(x) {
    if (!x || !Number.isSafeInteger(x.rx) || typeof x.slug !== 'string') {
      this.feed.invalid++
      return false
    }
    const {type, slug, rx} = x, c = this.params
    const m = this.markets.get(slug)
    if (type === 'meta') {
      if (!metaOK(x) || m || this.closed.has(slug)) { this.feed.invalid++; return false }
      this.feed.markets++
      this.markets.set(slug, {start:x.start*1000, end:x.end*1000, rate:x.rate, min:x.min,
        tick:x.tickSize, last:rx, seen:new Map(), bookAt:null, cursor:null,
        pair:position(), maker:position(), guarded:position()})
      return true
    }
    if (!m) { this.feed.invalid++; return false }
    if (rx < m.last) { this.feed.outOfOrder++; this.gap(m, m.last); return false }
    m.last = rx
    // Account for missing data before pruning any order on the new clock.
    // A long outage ending in resolution cannot masquerade as an empty book.
    if (m.bookAt != null && rx-m.bookAt > c.maxAgeMs) {
      this.gap(m, m.bookAt+c.maxAgeMs, type !== 'resolved' && type !== 'gap')
    }
    for (const k of names) {
      if (k !== 'pair') expire(m[k], this.stats[k], rx, c)
      if (type !== 'book') observe(m[k], this.stats[k], rx, null, m.end)
    }
    if (type === 'resolved') {
      if (rx < m.end || !sides.includes(x.winner)) { this.feed.invalid++; return false }
      for (const k of names) settle(m[k], this.stats[k], x.winner)
      this.feed.resolved++
      this.markets.delete(slug)
      this.closed.add(slug)
      if (this.closed.size > 4096) this.closed.delete(this.closed.values().next().value)
      return true
    }
    if (type === 'gap') { this.gap(m,rx); return true }
    if (type === 'trade') return this.print(m,x)
    if (type !== 'book') { this.feed.invalid++; return false }
    if (rx >= m.end) return false
    const tick = x.tickSize ?? m.tick
    const book = snapshot(x,tick,c)
    if (!book) { this.feed.invalid++; this.gap(m,rx); return false }
    const [u,d] = book
    if (Math.abs(u.bid+d.ask-1) > EPS || Math.abs(d.bid+u.ask-1) > EPS) {
      this.feed.nonMirror++
      this.gap(m,rx)
      return false
    }
    if (m.cursor && x.up.epoch === m.cursor.epoch && x.up.seq < m.cursor.seq) {
      this.feed.outOfOrder++
      this.gap(m,rx)
      return false
    }
    if (m.cursor && (x.up.epoch !== m.cursor.epoch || m.tick !== tick)) {
      this.gap(m,rx)
    } else if (m.cursor && x.up.seq === m.cursor.seq) {
      this.feed.duplicateBooks++
      return false
    }
    m.cursor = {epoch:x.up.epoch, seq:x.up.seq}
    m.tick = tick
    m.bookAt = Math.min(u.t,d.t,u.received,d.received)
    if (rx < m.start) return true
    this.feed.books++
    for (const k of names) observe(m[k], this.stats[k], rx, book, m.end)
    this.taker(m, book, rx)
    this.quote(m, book, rx, 'maker')
    this.quote(m, book, rx, 'guarded')
    return true
  }
  gap(m, at, count = true) {
    if (count) this.feed.gaps++
    m.bookAt = m.cursor = null
    for (const k of names) {
      const p = m[k]
      if (k !== 'pair') expire(p, this.stats[k], at, this.params)
      p.orders = p.orders.filter(o => {
        if (o.ack != null && o.ack <= at) return true
        if (k !== 'pair') cancel(o, this.stats[k], at, this.params)
        if (o.ack == null || o.ack > o.due) {
          p.unknown[o.i] += o.left * o.px * (k === 'pair' ? 1+m.rate*(1-o.px) : 1)
        }
        return false
      })
    }
  }
  taker(m, book, rx) {
    const s = this.stats.pair, p = m.pair, c = this.params
    const sum = round(book[0].ask + book[1].ask)
    s.minAskSum = Math.min(s.minAskSum ?? Infinity, sum)
    if (sum < 1) s.underOne++
    const asks = [book[0].asks, book[1].asks]
    const up = take(asks[0], c.qty, 1, m.rate, c.depth)
    const down = take(asks[1], c.qty, 1, m.rate, c.depth)
    if (c.qty >= m.min && up.q === c.qty && down.q === c.qty && Math.min(up.gross,down.gross) >= 1) {
      s.depthOK++
      s.minAllIn = Math.min(s.minAllIn ?? Infinity, (up.cost+down.cost)/c.qty)
    }
    if (p.orders.length) {
      if (rx > p.due+c.ackWindowMs) { s.late += 2; this.gap(m, rx, false); return }
      if (book.some(b => b.t < p.due)) return
      const result = fillPair(asks,p.plan,{rate:m.rate, depth:c.depth})
      p.orders = []
      for (const i of sides) {
        const l = result.legs[i]
        if (!l.q) continue
        s.accepted++
        const delay = rx-p.due+c.delayMs
        s.delayTotalMs += delay
        s.maxDelayMs = Math.max(s.maxDelayMs,delay)
        fill(p,s,i,l.q,l.cost,l.fees,rx,m.end,c,true)
      }
    }
    if (p.sent || sum >= 1 || rx+c.delayMs+c.ackWindowMs >= m.end) return
    const plan = planPair(asks,{rate:m.rate, min:m.min, qty:c.qty, depth:c.depth})
    if (!plan) return
    p.plan = plan
    p.sent = true
    p.due = rx+c.delayMs
    p.orders = plan.limits.map((px,i) => ({i,px,left:plan.q}))
    s.signals++
    s.orders += 2
  }
  quote(m, book, rx, k) {
    const p = m[k], s = this.stats[k], c = this.params
    if (!p.sent) {
      if (rx < m.start+c.entrySec*1000 || rx >= m.end-c.stopSec*1000 ||
          c.qty < m.min || rx+c.delayMs+c.ackWindowMs >= m.end ||
          book.some(b => b.bid < .1-EPS || b.ask > .93+EPS || b.ask-b.bid > .08+EPS) ||
          book[0].bid+book[1].bid > .99+EPS) return
      p.sent = true
      s.signals++
      s.orders += 2
      p.orders = book.map((b,i) => ({i, px:b.bid, ref:b.mid, due:rx+c.delayMs, left:c.qty,
        deadline:Math.min(rx+c.ttlMs, m.end-c.cancelMs)}))
      return
    }
    for (const o of p.orders) {
      const b = book[o.i]
      if (k === 'guarded' && o.ref-b.mid >= c.guardTicks*m.tick-EPS) cancel(o,s,rx,c,true)
      if (o.live || (o.ack != null && o.ack <= o.due)) continue
      if (rx > o.due+c.ackWindowMs || (o.ack != null && rx >= o.ack)) {
        s.late++
        p.unknown[o.i] += o.left*o.px
        o.left = 0
        continue
      }
      if (b.t < o.due) continue
      if (o.px >= b.ask-EPS) { s.postCross++; o.left = 0; continue }
      if (o.px < b.bids.at(-1)[0]-EPS) {
        // The submitted price moved outside the captured depth. Queue size unknown.
        s.unobservedDepth++
        p.unknown[o.i] += o.left*o.px
        o.left = 0
        continue
      }
      o.live = rx
      const delay = rx-o.due+c.delayMs
      s.delayTotalMs += delay
      s.maxDelayMs = Math.max(s.maxDelayMs,delay)
      o.ahead = b.bids.find(r => Math.abs(r[0]-o.px) < EPS)?.[1] ?? 0
      s.queueAhead += o.ahead
      s.accepted++
    }
    p.orders = p.orders.filter(o => o.left > 0)
  }
  print(m,x) {
    const {rx,t,side} = x, c = this.params
    const raw = Number(x.price), size = Number(x.size)
    if (!sides.includes(x.i) || !['SELL','BUY'].includes(side) ||
        !Number.isSafeInteger(t) || t > rx || rx-t > c.printLagMs ||
        !positive(size) || size >= 1e10 || !price(raw) || !onTick(raw,m.tick)) {
      this.feed.badTrades++
      return false
    }
    // A BUY on the opposite token consumes the same passive bid. Matching
    // prints share one volume budget in each independent counterfactual.
    const i = side === 'SELL' ? x.i : 1-x.i
    const px = side === 'SELL' ? raw : round(1-raw)
    const key = printId(m,x,i,px)
    if (m.seen.has(key)) { this.feed.duplicateTrades++; return false }
    m.seen.set(key,rx)
    if (m.seen.size > 8192) m.seen.delete(m.seen.keys().next().value)
    this.feed.trades++
    let reordered = false
    for (const k of ['maker','guarded']) {
      const p = m[k], s = this.stats[k]
      const o = p.orders.find(v => v.i === i)
      if (!o?.live || !o.left || t <= o.live || t >= m.end || px > o.px+EPS ||
          (o.ack != null && t >= o.ack)) continue
      // A late equal-price print must not benefit from a later sweep.
      if (t < o.lastTrade) {
        reordered = true
        p.unknown[i] += o.left*o.px
        o.left = 0
        continue
      }
      o.lastTrade = t
      // Only a trade through the price proves the prior queue was swept.
      // A quote shrinking, disappearing or touching our price proves nothing.
      if (px < o.px-EPS) o.ahead = 0
      const prior = Math.min(o.ahead,size)
      o.ahead = round(o.ahead-prior)
      s.queueConsumed += prior
      const q = round(Math.min(o.left,size-prior))
      if (!q || !round(q*o.px)) continue
      if (o.cancelAt != null && t >= o.cancelAt) {
        s.fillsBeforeCancelAck++
        s.qtyBeforeCancelAck += q
      }
      if (o.ack != null && rx >= o.ack) s.latePrintFills++
      fill(p,s,i,q,round(q*o.px),0,t,m.end,c,o.left === c.qty,o.px)
      o.left = round(o.left-q)
      if (o.left < .01) o.left = 0
    }
    if (reordered) this.feed.reorderedTrades++
    return true
  }
  summary() {
    const out = {version:'nex-paper-1', params:this.params, feed:{...this.feed}, open:this.markets.size}
    for (const k of names) {
      const s = out[k] = structuredClone(this.stats[k])
      Object.assign(s, {meanDelayMs:s.accepted ? s.delayTotalMs/s.accepted : null,
        activeOrders:0, openSpent:0, openPaired:0, openSkew:0, openFloor:0,
        openUncertain:0, openRisk:0})
      for (const m of this.markets.values()) {
        const p = m[k], loss = [...p.unknown]
        for (const o of p.orders) {
          if (!o.left || o.ack <= m.last) continue
          s.activeOrders++
          loss[o.i] += o.left*o.px*(k === 'pair' ? 1+m.rate*(1-o.px) : 1)
        }
        if (p.unknown.some(positive)) s.openUncertain++
        s.openSpent += p.spent
        s.openPaired += Math.min(...p.q)
        s.openSkew += Math.abs(p.q[0]-p.q[1])
        s.openFloor += risk(p)
        s.openRisk += Math.max(0, -risk({...p, unknown:loss}))
      }
      for (const h of horizons) {
        const a = s.marks[h]
        a.pending = s.fills-a.n-a.miss
        a.cents = a.qty ? round(100*a.dollars/a.qty) : null
        a.negativePct = a.qty ? round(100*a.negativeQty/a.qty) : null
        for (const key of ['qty','negativeQty','dollars']) a[key] = round(a[key])
      }
      for (const [key,v] of Object.entries(s)) if (typeof v === 'number') s[key] = round(v)
    }
    return out
  }
}
