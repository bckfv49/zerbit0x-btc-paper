//! In-process Polymarket order book. Each instance belongs to exactly one socket.
//! No I/O, clocks, credentials, trading rules or external pointers in this crate.
#![deny(unsafe_op_in_unsafe_fn)]
use napi::bindgen_prelude::{BufferSlice, Float64ArraySlice};
// Private ABI: the JS adapter allocates an unshared, dedicated Float64Array
// for each instance. No JS calls, references to other JS buffers or asynchronous
// work are allowed inside the write. Never retain the slice beyond this call.
fn write_output<T>(mut dst: Float64ArraySlice<'_>, f: impl FnOnce(&mut [f64]) -> T) -> T {
    // SAFETY: sole access for this synchronous invocation, see contract above.
    f(unsafe { dst.as_mut() })
}
mod sweep;
mod trades;
use napi::bindgen_prelude::Float64Array;
use napi_derive::napi;
use serde::{de, Deserialize};
use std::cmp::Ordering;
use std::collections::BTreeMap;
use std::fmt;

const JS_MAX: u64 = 9_007_199_254_740_991;
type Check<T> = Result<T, &'static str>;

// Prices are finite and strictly positive before insertion. Keep the original
// IEEE-754 value. Rounding to cents would break .001 ticks and identical quotes.
#[derive(Clone, Copy, PartialEq, Debug)]
struct Price(f64);
impl Eq for Price {}
impl Ord for Price {
    fn cmp(&self, rhs: &Self) -> Ordering {
        self.0.total_cmp(&rhs.0)
    }
}
impl PartialOrd for Price {
    fn partial_cmp(&self, rhs: &Self) -> Option<Ordering> {
        Some(self.cmp(rhs))
    }
}

#[derive(Clone, Copy)]
struct Num(f64);
impl<'de> Deserialize<'de> for Num {
    fn deserialize<D: de::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct Visitor;
        impl de::Visitor<'_> for Visitor {
            type Value = Num;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("decimal")
            }
            fn visit_str<E: de::Error>(self, v: &str) -> Result<Num, E> {
                // Non-standard forms go to the legacy parser before any mutation.
                if v.is_empty() || !v.as_bytes()[0].is_ascii_digit() {
                    return Err(E::custom("decimal"));
                }
                v.parse::<f64>().map(Num).map_err(E::custom)
            }
            fn visit_u64<E: de::Error>(self, v: u64) -> Result<Num, E> {
                Ok(Num(v as f64))
            }
            fn visit_i64<E: de::Error>(self, v: i64) -> Result<Num, E> {
                Ok(Num(v as f64))
            }
            fn visit_f64<E: de::Error>(self, v: f64) -> Result<Num, E> {
                Ok(Num(v))
            }
        }
        d.deserialize_any(Visitor)
    }
}
#[derive(Deserialize)]
struct Level {
    price: Num,
    size: Num,
}
#[derive(Deserialize)]
struct Change<'a> {
    asset_id: &'a str,
    side: &'a str,
    price: Num,
    size: Num,
    best_bid: Option<Num>,
    best_ask: Option<Num>,
    epoch: Option<&'a str>,
    seq: Option<u64>,
}
#[derive(Deserialize)]
struct Message<'a> {
    market: &'a str,
    event_type: &'a str,
    timestamp: Num,
    asset_id: Option<&'a str>,
    epoch: Option<&'a str>,
    seq: Option<u64>,
    bids: Option<Vec<Level>>,
    asks: Option<Vec<Level>>,
    #[serde(borrow)]
    price_changes: Option<Vec<Change<'a>>>,
}

#[derive(Default)]
struct Depth {
    data: BTreeMap<Price, (f64, u64)>,
    order: u64,
}
impl Depth {
    fn set(&mut self, Num(p): Num, Num(q): Num) -> Check<()> {
        if !(p > 0. && p < 1. && q.is_finite() && q >= 0.) {
            return Err("invalid_level");
        }
        let price = Price(p);
        if q == 0. {
            self.data.remove(&price);
        } else {
            // Preserve JS Map insertion order for snapshots sent to subscribers.
            self.data
                .entry(price)
                .or_insert_with(|| {
                    self.order += 1;
                    (q, self.order)
                })
                .0 = q;
        }
        Ok(())
    }
    fn same(&self, rhs: &Self) -> bool {
        self.data.len() == rhs.data.len()
            && self
                .data
                .iter()
                .zip(&rhs.data)
                .all(|((pa, a), (pb, b))| pa == pb && a.0 == b.0)
    }
    fn export(&self, sorted: bool) -> Vec<f64> {
        let mut out = Vec::with_capacity(self.data.len() * 2);
        if sorted {
            for (p, (q, _)) in &self.data {
                out.extend_from_slice(&[p.0, *q])
            }
        } else {
            let mut rows: Vec<_> = self.data.iter().collect();
            rows.sort_unstable_by_key(|(_, (_, index))| *index);
            for (p, (q, _)) in rows {
                out.extend_from_slice(&[p.0, *q])
            }
        }
        out
    }
}
#[derive(Default)]
struct Side {
    buy: Depth,
    sell: Depth,
    t: f64,
    rx: f64,
    epoch: String,
    seq: Option<u64>,
    version: u64,
}
impl Side {
    fn bid(&self) -> f64 {
        self.buy.data.last_key_value().map_or(0., |(p, _)| p.0)
    }
    fn ask(&self) -> f64 {
        self.sell.data.first_key_value().map_or(1., |(p, _)| p.0)
    }
}
fn cursor(epoch: Option<&str>, seq: Option<u64>, min: u64) -> Check<Option<(&str, u64)>> {
    match (epoch, seq) {
        (None, None) => Ok(None),
        (Some(e), Some(s)) if !e.is_empty() && (min..=JS_MAX).contains(&s) => Ok(Some((e, s))),
        _ => Err("nex_cursor"),
    }
}

#[derive(Default)]
struct State {
    sides: [Side; 2],
    last: f64,
    stale: f64,
    blocked: f64,
    need: u8,
    recovered: u64,
    broken: u64,
    changes: u64,
    snapshots: u64,
    skipped: u64,
    duplicates: u64,
    sequenced: u64,
}
impl State {
    fn check(&mut self, i: usize, best: Option<(Option<Num>, Option<Num>)>, now: f64) {
        let s = &self.sides[i];
        let (bid, ask) = (s.bid(), s.ask());
        if bid >= ask
            || best.is_some_and(|(b, a)| {
                b.is_some_and(|n| n.0 != bid) || a.is_some_and(|n| n.0 != ask)
            })
        {
            if self.blocked == 0. {
                self.blocked = now;
                self.broken += 1
            }
            self.need = 3;
        } else if best.is_none() && self.blocked != 0. {
            self.need &= !(1 << i);
            if self.need == 0 {
                self.blocked = 0.;
                self.recovered += 1
            }
        }
    }
    fn apply(
        &mut self,
        mut m: Message<'_>,
        tokens: &[String; 2],
        now: f64,
        limit: f64,
    ) -> Check<u32> {
        let index = |id: &str| {
            if id == tokens[0] {
                Ok(0usize)
            } else if id == tokens[1] {
                Ok(1)
            } else {
                Err("token")
            }
        };
        let t = m.timestamp.0;
        if t <= 0. || t > JS_MAX as f64 || t.fract() != 0. || t > now + 100. {
            return Err("bad_time");
        }
        // Bits 0-1 identify the event, 2-3 indicate a changed epoch string.
        let mut flags = 1;
        if m.event_type == "book" {
            flags = 2;
            let i = index(m.asset_id.ok_or("token")?)?;
            let old = &self.sides[i];
            let c = cursor(m.epoch, m.seq, 0)?;
            if let Some((epoch, seq)) = c {
                if old.epoch == epoch && old.seq.is_some_and(|v| seq < v) {
                    self.duplicates += 1;
                    return Ok(flags);
                }
            }
            let mut b = Side {
                t,
                rx: now,
                version: old.version + 1,
                ..Side::default()
            };
            if let Some((epoch, seq)) = c {
                b.epoch = epoch.to_owned();
                b.seq = Some(seq)
            }
            for r in m.bids.take().ok_or("bad_book")? {
                b.buy.set(r.price, r.size)?
            }
            for r in m.asks.take().ok_or("bad_book")? {
                b.sell.set(r.price, r.size)?
            }
            if b.epoch != old.epoch {
                flags |= 4 << i
            }
            self.sides[i] = b;
            self.snapshots += 1;
            self.check(i, None, now);
        } else {
            let mut final_best = [None, None];
            for v in m.price_changes.take().ok_or("bad_book")? {
                let i = index(v.asset_id)?;
                let b = &mut self.sides[i];
                if b.t == 0. {
                    self.skipped += 1;
                    continue;
                }
                if let Some((epoch, seq)) = cursor(v.epoch, v.seq, 1)? {
                    if let Some(prev) = b.seq {
                        if b.epoch != epoch {
                            return Err("nex_epoch");
                        }
                        if seq <= prev {
                            self.duplicates += 1;
                            continue;
                        }
                        if seq != prev + 1 {
                            return Err("nex_gap");
                        }
                    } else {
                        b.epoch = epoch.to_owned();
                        flags |= 4 << i
                    }
                    b.seq = Some(seq);
                    self.sequenced += 1;
                } else if b.seq.is_some() {
                    return Err("nex_unsequenced");
                }
                let depth = match v.side {
                    "BUY" => &mut b.buy,
                    "SELL" => &mut b.sell,
                    _ => return Err("invalid_side"),
                };
                depth.set(v.price, v.size)?;
                b.t = t;
                b.rx = now;
                b.version += 1;
                self.changes += 1;
                final_best[i] = Some((v.best_bid, v.best_ask));
            }
            if final_best.iter().all(Option::is_none) {
                return Ok(flags);
            }
            for (i, pair) in final_best.into_iter().enumerate() {
                if pair.is_some() {
                    self.check(i, pair, now)
                }
            }
        }
        self.last = now;
        if now - t <= limit {
            self.stale = 0.
        } else if self.stale == 0. {
            self.stale = now
        }
        Ok(flags)
    }
    fn output(&self, out: &mut [f64]) {
        out[..11].copy_from_slice(&[
            self.last,
            self.stale,
            self.blocked,
            self.need as f64,
            self.recovered as f64,
            self.broken as f64,
            self.changes as f64,
            self.snapshots as f64,
            self.skipped as f64,
            self.duplicates as f64,
            self.sequenced as f64,
        ]);
        for (i, b) in self.sides.iter().enumerate() {
            let j = 11 + i * 6;
            out[j..j + 6].copy_from_slice(&[
                b.t,
                b.rx,
                b.bid(),
                b.ask(),
                b.seq.map_or(-1., |v| v as f64),
                b.version as f64,
            ])
        }
    }
}

#[napi]
pub struct Pair {
    market: String,
    tokens: [String; 2],
    limit: f64,
    legacy_floor: Option<f64>,
    state: State,
    failed: bool,
}
#[napi]
impl Pair {
    #[napi(constructor)]
    pub fn new(
        market: String,
        up: String,
        down: String,
        limit: f64,
        legacy_floor: Option<f64>,
    ) -> Self {
        Self {
            market,
            tokens: [up, down],
            limit,
            legacy_floor,
            state: State::default(),
            failed: false,
        }
    }
    #[napi]
    pub fn apply(
        &mut self,
        raw: String,
        now: f64,
        out: Float64ArraySlice<'_>,
    ) -> napi::Result<u32> {
        self.apply_through(raw, now, out, f64::INFINITY)
    }
    // A strict boundary: the first message AFTER the earliest pending venue
    // timestamp goes back to Releases.read before it can mutate either side.
    #[napi]
    pub fn apply_through(
        &mut self,
        raw: String,
        now: f64,
        out: Float64ArraySlice<'_>,
        through: f64,
    ) -> napi::Result<u32> {
        self.parse(&raw, now, out, through)
    }
    // A borrowed view of the helper's UTF-8 bytes. As with apply_through,
    // rejection never changes the book. Input and output have separate owners.
    #[napi]
    pub fn apply_bytes(
        &mut self,
        raw: BufferSlice<'_>,
        now: f64,
        out: Float64ArraySlice<'_>,
        through: f64,
    ) -> napi::Result<u32> {
        let Ok(text) = std::str::from_utf8(&raw) else {
            return Ok(0);
        };
        self.parse(text, now, out, through)
    }
    fn parse(
        &mut self,
        raw: &str,
        now: f64,
        out: Float64ArraySlice<'_>,
        through: f64,
    ) -> napi::Result<u32> {
        if self.failed {
            write_output(out, |o| o.fill(0.));
            return Err(napi::Error::from_reason("nex_resync"));
        }
        if out.len() != 23 || !now.is_finite() || now <= 0. {
            return Err(napi::Error::from_reason("invalid arguments"));
        }
        // Zero always means NO mutation. Let JS handle arrays, prints, and unusual
        // scalar formats with precisely the same rules as the original engine.
        let Ok(m) = serde_json::from_str::<Message>(raw) else {
            return Ok(0);
        };
        if m.market != self.market
            || !matches!(m.event_type, "price_change" | "book")
            || through.is_nan()
            || m.timestamp.0 > through
        {
            return Ok(0);
        }
        // Legacy experiments discard events outside this interval before read().
        // Return without mutation so the caller still runs its original guard.
        if self.legacy_floor.is_some_and(|floor| {
            m.timestamp.0 < floor || m.timestamp.0 > now + 2500. || !m.timestamp.0.is_finite()
        }) {
            return Ok(0);
        }
        match self.state.apply(m, &self.tokens, now, self.limit) {
            Ok(flags) => {
                write_output(out, |o| self.state.output(o));
                Ok(flags)
            }
            Err(reason) => {
                self.failed = true;
                // A later change may have failed after the first token advanced.
                // Discard both books, including cached prices exposed via getters.
                self.state.sides = Default::default();
                write_output(out, |o| {
                    o.fill(0.);
                    // engine.mjs reads these diagnostic counters in its catch path.
                    o[6] = self.state.changes as f64;
                    o[8] = self.state.skipped as f64;
                    o[9] = self.state.duplicates as f64;
                    o[10] = self.state.sequenced as f64;
                });
                Err(napi::Error::from_reason(reason))
            }
        }
    }
    #[napi]
    pub fn epoch(&self, index: u32) -> Option<String> {
        if self.failed {
            return None;
        }
        self.state
            .sides
            .get(index as usize)
            .map(|s| s.epoch.clone())
    }
    #[napi]
    pub fn levels(&self, index: u32, buy: bool, sorted: bool) -> napi::Result<Float64Array> {
        let b = self
            .state
            .sides
            .get(index as usize)
            .ok_or_else(|| napi::Error::from_reason("token"))?;
        Ok(Float64Array::from(
            if buy { &b.buy } else { &b.sell }.export(sorted),
        ))
    }
    #[napi]
    pub fn bid_size(&self, index: u32, price: f64) -> f64 {
        if !(price > 0. && price < 1.) {
            return 0.;
        }
        self.state
            .sides
            .get(index as usize)
            .and_then(|b| b.buy.data.get(&Price(price)))
            .map_or(0., |v| v.0)
    }
    #[napi]
    pub fn top_bids(&self, index: u32, n: u32) -> Float64Array {
        let mut out = Vec::new();
        if let Some(b) = self.state.sides.get(index as usize) {
            for (p, (q, _)) in b.buy.data.iter().rev().take(n as usize) {
                out.extend_from_slice(&[p.0, *q])
            }
        }
        Float64Array::from(out)
    }
    #[napi]
    pub fn same_depth(&self, other: &Pair) -> bool {
        !self.failed
            && !other.failed
            && self
                .state
                .sides
                .iter()
                .zip(&other.state.sides)
                .all(|(a, b)| a.buy.same(&b.buy) && a.sell.same(&b.sell))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn event(s: &str) -> Message<'_> {
        serde_json::from_str(s).unwrap()
    }
    #[test]
    fn cursor_safety() {
        assert_eq!(cursor(None, None, 0), Ok(None));
        assert_eq!(cursor(Some("a"), Some(0), 0), Ok(Some(("a", 0))));
        assert_eq!(cursor(Some("a"), Some(0), 1), Err("nex_cursor"));
        assert_eq!(cursor(None, Some(12), 1), Err("nex_cursor"));
        assert_eq!(cursor(Some("b"), Some(JS_MAX + 1), 1), Err("nex_cursor"));
    }
    #[test]
    fn depth_priority_and_deletes() {
        let mut d = Depth::default();
        for (price, qty) in [(0.8, 11.), (0.1, 33.), (0.2, 0.5), (0.1, 0.), (0.1, 0.04)] {
            d.set(Num(price), Num(qty)).unwrap()
        }
        assert_eq!(d.export(true), vec![0.1, 0.04, 0.2, 0.5, 0.8, 11.]);
        assert_eq!(d.export(false), vec![0.8, 11., 0.2, 0.5, 0.1, 0.04]);
        assert!(d.set(Num(f64::NAN), Num(1.)).is_err());
    }
    #[test]
    fn snapshots_and_gap() {
        let mut s = State::default();
        let tokens = ["u".into(), "d".into()];
        let snapshot = r#"{"event_type":"book","market":"m","asset_id":"u","timestamp":"1000","epoch":"a","seq":5,"bids":[{"price":"0.40","size":"50"}],"asks":[]}"#;
        assert_eq!(s.apply(event(snapshot), &tokens, 1600., 500.), Ok(6));
        assert_eq!(s.sides[0].bid(), 0.4);
        assert_eq!(s.stale, 1600.);
        let delta = r#"{"event_type":"price_change","market":"m","timestamp":1600,"price_changes":[{"asset_id":"u","epoch":"a","seq":7,"price":"0.4","side":"BUY","size":0}]}"#;
        assert_eq!(s.apply(event(delta), &tokens, 1610., 500.), Err("nex_gap"));
    }
}
