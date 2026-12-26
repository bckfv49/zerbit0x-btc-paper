"""Preserve a per-reason breakdown when the dashboard reads Five status."""
import unittest
import test_five_adapter as fixtures
class TestReasons(unittest.TestCase):
    def test_P0_forward_unknown_age(self):
        groups={'step':{'count':1,'held':21.0001,'sellShares':0,'oldestAgeMs':33333,
                        'youngestAgeMs':33333,'oldestOrderAgeMs':33633,'undated':0}}
        state=fixtures.TestAccount().read(unknown=1,held=21.0001,available=4092.9999,unknownByReason=groups)
        self.assertEqual(state.get('unknownByReason'),groups)
    def test_P0_reject_false_count(self):
        with self.assertRaises(ValueError):
            fixtures.TestAccount().read(unknown=1,held=21.0001,available=4092.9999,unknownByReason={})
if __name__=='__main__':unittest.main(verbosity=2)
