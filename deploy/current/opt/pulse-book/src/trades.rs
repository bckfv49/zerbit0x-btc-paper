//! Same trade-time window as trade-window.mjs. ID gaps and time reversals
//! discard the entire lookback. No interpolation or candle construction.
use super::{write_output, BufferSlice, Float64ArraySlice, Num, JS_MAX};
use napi_derive::napi;
use serde::Deserialize;
use std::collections::VecDeque;

#[derive(Deserialize)]
struct Message<'a> {
    e: &'a str,
    s: &'a str,
    t: i64,
    #[serde(rename = "T")]
    time: i64,
    p: Num,
}
#[derive(Clone, Copy)]
struct Tick {
    t: i64,
    id: i64,
    c: f64,
}
impl Tick {
    fn store(&self, out: &mut [f64]) {
        out.copy_from_slice(&[self.t as f64, self.c, self.id as f64])
    }
}
#[derive(Default)]
#[napi]
pub struct Trades {
    rows: VecDeque<Tick>,
    at: [usize; 3],
}
impl Trades {
    fn insert(&mut self, x: Tick, now: f64, out: &mut [f64]) -> u32 {
        if out.len() != 12
            || !(x.c.is_finite() && x.c > 0.)
            || x.t.unsigned_abs() > JS_MAX
            || x.id.unsigned_abs() > JS_MAX
            || x.t as f64 > now + 100.
        {
            return 1;
        }
        let mut flags = 2;
        if let Some(last) = self.rows.back() {
            if x.id <= last.id {
                return 1;
            }
            if x.id != last.id + 1 || x.t < last.t {
                self.rows.clear();
                self.at = [0; 3];
                flags |= 4;
            }
        }
        self.rows.push_back(x);
        while self.rows.get(1).is_some_and(|v| v.t <= x.t - 6000) {
            self.rows.pop_front();
            for offset in &mut self.at {
                *offset = offset.saturating_sub(1)
            }
        }
        x.store(&mut out[0..3]);
        for (i, n) in [1000, 3000, 6000].iter().enumerate() {
            let limit = x.t - n;
            let index = &mut self.at[i];
            while self.rows.get(*index + 1).is_some_and(|v| v.t <= limit) {
                *index += 1
            }
            if let Some(row) = self.rows.get(*index).filter(|v| v.t <= limit) {
                flags |= 8 << i;
                row.store(&mut out[3 + i * 3..6 + i * 3]);
            }
        }
        flags
    }
}
#[napi]
impl Trades {
    #[napi(constructor)]
    pub fn new() -> Self {
        Self::default()
    }
    #[napi]
    pub fn push(&mut self, raw: String, now: f64, out: Float64ArraySlice<'_>) -> u32 {
        self.parse(&raw, now, out)
    }
    #[napi]
    pub fn push_bytes(&mut self, raw: BufferSlice<'_>, now: f64, out: Float64ArraySlice<'_>) -> u32 {
        let Ok(text) = std::str::from_utf8(&raw) else {
            return 0;
        };
        self.parse(text, now, out)
    }
    fn parse(&mut self, raw: &str, now: f64, out: Float64ArraySlice<'_>) -> u32 {
        let Ok(m) = serde_json::from_str::<Message>(raw) else {
            return 0;
        };
        if m.e != "trade" || m.s != "BTCUSDT" {
            return 1;
        }
        write_output(out, |o| {
            self.insert(
                Tick {
                    t: m.time,
                    id: m.t,
                    c: m.p.0,
                },
                now,
                o,
            )
        })
    }
    #[napi]
    pub fn decoded(
        &mut self,
        t: f64,
        id: f64,
        c: f64,
        now: f64,
        out: Float64ArraySlice<'_>,
    ) -> u32 {
        let safe = |n: f64| n.is_finite() && n.abs() <= JS_MAX as f64 && n.fract() == 0.;
        if !safe(t) || !safe(id) {
            return 1;
        }
        write_output(out, |o| {
            self.insert(
                Tick {
                    t: t as i64,
                    id: id as i64,
                    c,
                },
                now,
                o,
            )
        })
    }
}
