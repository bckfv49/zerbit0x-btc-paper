import unittest
import test_five_adapter as fixtures
class Validation(unittest.TestCase):
    def make(self,pct=100*21.0001/4114,alert=True):
        groups={'step':{'count':1,'held':21.0001,'sellShares':0}}
        return fixtures.TestAccount().read(unknown=1,held=21.0001,available=4092.9999,unknownByReason=groups,
            unknownExposure={'cash':21.0001,'sellShares':0,'pct':pct,'alert':alert})
    def test_alarm_propagates(self):
        self.assertEqual(self.make().get('unknownExposure',{}).get('alert'),True)
    def test_alarm_cannot_be_silenced_by_snapshot(self):
        with self.assertRaises(ValueError): self.make(alert=False)
    def test_wrong_percentage(self):
        with self.assertRaises(ValueError): self.make(pct=42)
if __name__=='__main__': unittest.main(verbosity=2)
