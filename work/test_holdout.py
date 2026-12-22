import datetime as dt
import tempfile
import unittest
from pathlib import Path
from holdout import register, verdict, statistic

class Holdout(unittest.TestCase):
    def test_registration(self):
        plan = dict(start='2027-01-01', verdict='2027-01-04', source='a'*64, rule='BTC above anchor', size=5, unit='USD', variants=60)
        first = dt.date.fromisoformat(plan['start'])
        later = first + dt.timedelta(days=3)
        today = first - dt.timedelta(days=1)
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp)
            with self.assertRaises(ValueError):
                register(path, plan, first)
            key = register(path, plan, today)
            with self.assertRaises(FileExistsError):
                register(path, dict(plan, rule='  btc  above ANCHOR '), today)
            data = dict(lag=175, source=plan['source'], size=5, unit='USD', days={})
            for i in range(3):
                d = first + dt.timedelta(days=i)
                market = int(dt.datetime.combine(d, dt.time(), dt.UTC).timestamp())
                row = dict(market=market, second=90, ask=.5, side=0, signal=True, qty=10, cost=5.1, mid5=.55, mid30=.56)
                data['days'][d.isoformat()] = [row, dict(row, market=market+300, signal=False, mid5=.4+i*.01, mid30=.42+i*.01)]
            with self.assertRaises(ValueError):
                verdict(path,key,data,first)
            with self.assertRaises(ValueError):
                verdict(path,key,dict(data, days={}),later)
            r = verdict(path,key,data,later)
            self.assertEqual((r['pairs'],r['missing']), (3,0))
            self.assertFalse(r['passed'])
            with self.assertRaises(ValueError):
                verdict(path,key,data,later)

    def test_student(self):
        self.assertAlmostEqual(statistic([0,2],1)['p'], .5)
        self.assertTrue(statistic([1,2]*20,60)['passed'])
        self.assertFalse(statistic([1,1,1],60)['passed'])

if __name__=='__main__':
    unittest.main()
