//! One immutable depth view, evaluated for several visible-liquidity shares.
//! Input order, minimums and fractions come from the caller. No rounding here:
//! the caller retains JS Math.round and the existing partial/resting rules.
use napi::bindgen_prelude::Float64Array;
use napi_derive::napi;

#[derive(Default)]
struct Fill {
    qty: f64,
    gross: f64,
    fee: f64,
}
impl Fill {
    fn add(&mut self, p: f64, n: f64, rate: f64) {
        self.qty += n;
        self.gross += p * n;
        self.fee += n * rate * p * (1. - p)
    }
}
struct Order {
    amount: f64,
    shares: bool,
    cap: f64,
    rate: f64,
    partial: bool,
}
impl Order {
    fn walk(&self, depth: &[f64], share: f64) -> Fill {
        let mut f = Fill::default();
        for level in depth.as_chunks::<2>().0 {
            let p = level[0];
            if self.partial {
                if p > self.cap || f.qty >= self.amount {
                    break;
                }
                f.add(p, (level[1] * share).min(self.amount - f.qty), self.rate);
                continue;
            }
            if p > self.cap + 1e-8 {
                break;
            }
            let wanted = if self.shares {
                self.amount - f.qty
            } else {
                (self.amount - f.gross) / p
            };
            let take = (level[1] * share).min(wanted);
            if take <= 0. {
                break;
            }
            f.add(p, take, self.rate);
            if (if self.shares { f.qty } else { f.gross }) >= self.amount - 1e-8 {
                break;
            }
        }
        if !self.partial && (if self.shares { f.qty } else { f.gross }) < self.amount - 1e-7 {
            return Fill::default();
        }
        f
    }
}
#[napi]
pub fn sweep_batch(depth: &[f64], params: &[f64], fractions: &[f64]) -> Float64Array {
    if params.len() != 5 || !depth.len().is_multiple_of(2) {
        return Float64Array::from(Vec::<f64>::new());
    }
    let mut out = vec![0.; fractions.len() * 3];
    let order = Order {
        amount: params[0],
        shares: params[1] != 0.,
        cap: params[2],
        rate: params[3],
        partial: params[4] != 0.,
    };
    for (&share, dst) in fractions.iter().zip(out.as_chunks_mut::<3>().0) {
        let f = order.walk(depth, share);
        dst.copy_from_slice(&[f.qty, f.gross, f.fee])
    }
    Float64Array::from(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn partial_depth_and_price_cap() {
        let depth = [0.46, 60., 0.47, 100.];
        let mut order = Order {
            amount: 50.,
            shares: true,
            cap: 0.46,
            rate: 0.,
            partial: false,
        };
        assert_eq!(order.walk(&depth, 1.).qty, 50.);
        assert_eq!(order.walk(&depth, 0.5).qty, 0.);
        order.partial = true;
        let fill = order.walk(&depth, 0.5);
        assert_eq!(fill.qty, 30.);
        assert_eq!(fill.gross, 0.46 * 30.);
    }

    #[test]
    fn dollar_budget_includes_multiple_levels() {
        let order = Order {
            amount: 5.,
            shares: false,
            cap: 0.5,
            rate: 0.05,
            partial: false,
        };
        let depth = [0.4, 5., 0.5, 6.];
        let fill = order.walk(&depth, 1.);
        assert_eq!(fill.qty, 11.);
        assert_eq!(fill.gross, 5.);
        assert!((fill.fee - 0.135).abs() < 1e-12);
        assert_eq!(order.walk(&depth, 0.1).gross, 0.);
    }
}
