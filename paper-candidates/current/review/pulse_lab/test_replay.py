import math
import unittest
from dataclasses import replace
from statistics import NormalDist

from replay import (A1, ARCHIVE, CORE, FROZEN, SPLIT, V3, Fill, Ticket, a1_gates,
                    breaker, core_execution, filters, fok, latency_scenarios, load,
                    one_side, period, recorded, repriced, student5)
from report import random_thinning, robust_delta, stats


def buy(i=0, win=True):
    m = SPLIT + 300 * i
    return Ticket("v3", m, m*1000 + 100, 0, m*1000 + 300, (m+300)*1000,
                  float(win), ("shares", 10), Fill(10, 5, 0, 5), "fill")


class Replay(unittest.TestCase):
    def test_partial_and_minimum(self):
        levels = [[0.4, 4], [0.5, 2]]
        self.assertIsNone(fok(levels, {"shares": 5}, 0.4, 0.05, 5))
        self.assertIsNone(fok(levels, {"dollars": 2.7}, 0.5, 0.05, 5))
        self.assertIsNone(fok(levels, {"dollars": 1.6}, 0.5, 0.05, 5))
        for order in [{"shares": 6}, {"dollars": 2.6}]:
            fill = fok(levels, order, 0.5, 0.05, 5)
            self.assertAlmostEqual(fill.cost, 2.6 + 0.073)
            self.assertAlmostEqual(fill.qty, 6)

    def test_reject_bad_fee_and_partial(self):
        f = dict(qty=10, gross=5, fee=0.125, cost=5.125)
        recorded(f, {"shares": 10}, 0.5, 0.05, 5)
        for changed in [dict(f, qty=9), dict(f, qty=11), dict(f, fee=0, cost=5), dict(f, cost=5)]:
            with self.assertRaises(ValueError):
                recorded(changed, {"shares": 10}, 0.5, 0.05, 5)

    def test_miss_is_not_an_unknown_book(self):
        j = {"at": 500}
        event = dict(at=625, observedAt=630, ms=125, age=2, reason="cap_or_depth")
        self.assertEqual(core_execution(j, event, 125), (None, "miss"))
        for why in ["watermark_timeout", "unverified_book", "restart"]:
            self.assertEqual(core_execution(j, dict(event, reason=why), 125), (None, "unknown"))
        with self.assertRaises(ValueError):
            core_execution(j, dict(event, at=626), 125)

    def test_first_confirmed_fill_only(self):
        a = buy()
        miss = replace(a, at=a.at-1, side=1, fill=None, status="miss")
        before = replace(a, at=a.observed-1, side=1, observed=a.observed+200)
        after = replace(before, at=a.observed+1)
        keep = list(one_side([miss, a, before, after, buy(1)]))
        self.assertEqual(keep, [miss, a, before, buy(1)])

    def test_window_moves_during_pause_and_at_midnight(self):
        r = [buy(i, i >= 0) for i in range(-12, 8)]
        kept = list(breaker(r))
        self.assertEqual(len(period(kept, 0, SPLIT)), 12)
        self.assertEqual(kept[-2:], [buy(6), buy(7)])
        self.assertEqual(len(kept), 14)

    def test_delayed_outcome_and_same_timestamp(self):
        a, b = buy(0, False), buy(1)
        self.assertEqual(len(list(breaker([a, b], 1))), 1)
        for ms in (b.at, b.at+1):
            self.assertEqual(len(list(breaker([replace(a, settled=ms), b], 1))), 2)

    def test_equal_market_weight(self):
        # Profitable first market has two purchases. The second market loses
        # more in dollars, but the mean of the two market returns is positive.
        a = replace(buy(), fill=Fill(3, 1, 0, 1))
        b = replace(buy(1, False), fill=Fill(100, 50, 0, 50))
        c = buy(2)
        self.assertIn(c, list(breaker([a, replace(a, at=a.at+1), b, c], 2)))

    def test_market_order_drawdown(self):
        # Two purchases offset in the same market. The first loss settles last.
        a = replace(buy(0, False), settled=buy(4).settled)
        b = buy(1, False)
        c = buy(2)
        d = buy(3)
        e = replace(d, at=d.at+1, payout=0)
        s = stats([a, b, c, d, e])
        self.assertEqual((s.markets, s.trades, s.pnl, s.dd, s.no_best), (4, 5, -5, 5, -10))
        self.assertEqual(robust_delta([a, b, c], [c]), 5)

    def test_student_normalization_and_side(self):
        # At sqrt(3), the transformed angle is pi/4.
        self.assertAlmostEqual(student5(math.sqrt(3)), 0.75 + 2/(3*math.pi))
        self.assertAlmostEqual(student5(0), 0.5)
        p = NormalDist().cdf(1)
        self.assertAlmostEqual(repriced(0.7, p, 0, 30), repriced(0.7, 1-p, 1, 30))
        self.assertGreater(repriced(0.7, p, 0, 30), repriced(0.7, p, 0, 90))
        self.assertLess(repriced(0.7, p, 1, 90), 0.7)

    def test_anchor_direction_and_cap(self):
        o = dict(snapshot=dict(p=0.5, avg=85, K=100, exact=True),
                 side=1, rate=0.05, market=0, at=160000, model="fav150",
                 order={"maxPrice": 0.6}, q=0.66)
        self.assertEqual(a1_gates(o), (True, False, False))
        self.assertEqual(a1_gates(dict(o, side=0, at=240000)), (False, True, True))
        self.assertFalse(a1_gates(dict(o, snapshot=dict(o["snapshot"], exact=False)))[0])

    def test_pairs_keep_175_price_and_size(self):
        a = replace(buy(), short_status="fill", short=Fill(10, 4, 0, 4))
        b = replace(buy(1), short_status="miss")
        c = replace(buy(2), short_status="unknown")
        d = replace(buy(3), status="miss", fill=None, short_status="miss")
        z = latency_scenarios([a, b, c, d])
        self.assertEqual(z["175"], [a, b, d])
        self.assertEqual(stats(z["125"]).pnl, 6)
        self.assertEqual(stats(z["both"]).pnl, 5)

    def test_random_thinning_size_and_day(self):
        a = buy(-1)
        b = replace(buy(0), size=("dollars", 5))
        c = buy(1, False)
        self.assertEqual(random_thinning([a, b, c], [c], 50), (-5, 1))


@unittest.skipUnless(ARCHIVE.is_file(), "local paper snapshot required")
class Snapshot(unittest.TestCase):
    def test_design_snapshot(self):
        accounts, cut, signature, excluded = load()
        self.assertEqual(signature, FROZEN)
        self.assertEqual((cut, excluded["version"], excluded["veto"]), (1797933600, 12, 1144))
        self.assertEqual(sum(stats(accounts[m]).trades for m in A1), 1760)
        self.assertEqual(sum(stats(accounts[m]).trades for m in CORE), 203)
        self.assertEqual(sum(len(latency_scenarios(accounts[m])["175"]) for m in V3), 231)
        self.assertEqual(stats(accounts["fav"]).compact(), "358 / 931 / -1566.42 / 1625.80")
        self.assertEqual(stats(latency_scenarios(accounts["v3"])["both"]).trades, 79)
        for m in A1:
            gate = filters(m, accounts[m])
            self.assertEqual(gate["control"], gate["normal"])
            self.assertEqual(gate["control"], gate["student5"])


if __name__ == "__main__":
    unittest.main()
