"""Read the actual Five snapshot adapter, with synthetic paper balances only."""
import json, tempfile, os, sys, unittest
from pathlib import Path
sys.path.insert(0,str(Path(os.environ['PULSE_TEST_ROOT'])/'pulse-dashboard'))
from five import read_five,KEYS
class TestAccount(unittest.TestCase):
    def read(self, **fields):
        now=1798011900000
        a=dict(started=now,time=now,attempts=1,blocked=0,open=0,pending=0,
               points=[],gaps=[],age=0,ready=True,readyPercent=100,readySpan=2,
               source='shared',spotTime=now,balance=4114,available=4114)
        a.update(fields)
        doc=dict(start=now//1000,now=now,version=1,paper=True,market=now//1000,
                 gravia=now,binance=now,reasons={},hold=None,accounts={'five|'+k:a for k in KEYS})
        with tempfile.TemporaryDirectory() as t:
            path=Path(t)/'fixture.json'
            path.write_bytes(json.dumps(doc).encode())
            return read_five(path)[0]['five|S1 Late']
    def test_A2_held_and_unknown_reach_the_snapshot_reader(self):
        z=self.read(held=21.0001,available=4092.9999,unknown=1)
        self.assertEqual(z.get('unknown'),1)
        self.assertEqual(z.get('held'),21.0001)
    def test_A2_adapter_rejects_released_unknown_cash(self):
        with self.assertRaises(ValueError):
            self.read(held=21.0001,available=4114,unknown=1)
    def test_A2_legacy_snapshot_without_new_fields_still_loads(self):
        self.assertEqual(self.read()['available'],4114)
if __name__=='__main__':unittest.main(verbosity=2)
