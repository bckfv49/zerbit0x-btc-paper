import tempfile, sqlite3, unittest, json
from pathlib import Path
from entry_quality import analyze, classify, equal_weight, scores

class TestQuality(unittest.TestCase):
    def setUp(self):
        self.one = dict(model='fav',market=300,side=1,condition='a',id=7,at=301000,
                        release=301175,q=.8,ask=.7,qty=10,cost=7.1,fees=.1,gross=7,ended='taken')
        self.res = {'300':dict(condition='a',side=1)}
    def test_cutoff(self):
        from calibrate_a1 import fit, adjust
        early=dict(self.one,observed=302000)
        late=dict(early,market=600)
        rows=[(early,'fill',1),(dict(early,q=.8),'fill',0),(late,'fill',1)]
        results={'300':{'ms':602000},'600':{'ms':920000}}
        self.assertEqual(fit(rows,results,920000,2),(1,None))
        n,shift=fit(rows,results,920000,1)
        self.assertEqual(n,1)
        self.assertAlmostEqual(adjust(.8,shift),.5)
        self.assertEqual(fit(rows,results,602000,1),(0,None))
    def test_fill(self):
        rows,_ = classify([self.one],self.res,600)
        self.assertAlmostEqual(scores(rows)[-1],2.9)
        self.assertAlmostEqual(scores(rows)[-2],.71)
        self.assertAlmostEqual(scores(rows)[4],.04)
    def test_repeated(self):
        o=self.one
        w=equal_weight([(o,'fill',1),(o,'fill',1),({**o,'market':600},'fill',0)])
        self.assertEqual((w[0],w[2]), (2,.5))
    def test_exclusions(self):
        x=dict(self.one,qty=0,cost=0,ended='miss')
        rows,skip=classify([x,dict(x,id=8,ended='watermark_timeout'),dict(x,id=9,release=301200),dict(x,id=10,market=600)],self.res,600)
        self.assertEqual([r[1] for r in rows],['miss','unknown'])
        self.assertEqual(skip['other_delay'],1)
        self.assertIsNone(scores(rows)[-1])
        self.assertEqual(classify([x],{},600)[1]['unsettled'],1)
    def test_corruption(self):
        for bad in ([self.one,self.one],[dict(self.one,condition='b')],[dict(self.one,cost=7)]):
            with self.assertRaises(ValueError):classify(bad,self.res,600)
    def test_readonly(self):
        with tempfile.TemporaryDirectory() as folder:
            f=Path(folder)/'copy.sqlite'
            db=sqlite3.connect(f)
            for name,obj in [('orders',self.one),('outcomes',self.res['300'])]:
                db.execute(f'CREATE TABLE {name}(id integer,market integer,body text)')
                db.execute(f'INSERT INTO {name} VALUES(7,300,?)',(json.dumps(obj),))
            db.commit()
            db.close()
            before = f.read_bytes()
            self.assertIn('+2.90',analyze(f,600))
            self.assertEqual(f.read_bytes(),before)
if __name__ == '__main__':unittest.main()