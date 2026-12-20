"""Regression tests for the public entry comparison and the first verdict."""
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "opt/pulse-dashboard"))
from near_compare import hits, wallet_entries
import strict


class Selection(unittest.TestCase):
    def test_partial_and_unique(self):
        start = 1797525600

        def fill(t, shares, side=0):
            return dict(side="BUY", timestamp=start+t, outcome_index=side,
                        price=.45, size=shares, transaction_hash=str(t))

        rows = [fill(12, 13), fill(13, 37), fill(14, 50, 1)]
        grouped = {"market-" + str(start): rows}
        self.assertEqual(wallet_entries(grouped, start, start+300),
                         [[start, 0, "big", 12], [start, 1, "big", 14]])
        self.assertEqual(hits([1, 4], [6, 9]), 2)
        self.assertEqual(hits([1, 2], [5]), 1)
        self.assertEqual(hits([1], [6]), 1)
        self.assertEqual(hits([1], [7]), 0)

    def test_first_signal(self):
        start = strict.START

        def item(offset, delay, verdict, leg="big"):
            return dict(start=start+offset, at=(start+offset)*1000+delay,
                        leg=leg, strictV1=verdict), (offset, leg)

        primary, secondary = item(300, 10, "pass"), item(300, 10, "small", "small")
        data = [item(-300, 5, "pass"), item(0, 10, "far"), item(0, 11, "pass"),
                secondary, primary, item(600, 5, None), item(900, 0, "pass")]
        chosen, count = strict.select(data, (start+900)*1000)
        self.assertEqual(chosen, [primary, secondary])
        self.assertEqual(count, dict(far=1, passed=1, missing=1, small=0, early=0, weak=0))


if __name__ == "__main__":
    unittest.main()
