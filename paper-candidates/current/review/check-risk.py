import unittest,sys,copy
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'opt/pulse-dashboard'))
from risk import simulate
def sample(i,ask=.39,win=False):
 s=(i+1)*300
 at=s*1000+70000
 return dict(at=at,start=s,order=dict(shares=50,maxPrice=.46),leg='big',rate=.05,sec=70,ask=ask,
        tr=dict(at=at+175,observedAt=at+190,fill=dict(qty=50,fee=.6,gross=23,cost=23.6)),
        payouts=[1000000,0] if win else [0,1000000],side=0,settledMs=(s+310)*1000)
def view(*rows):return simulate('rep',rows,0,10**11)
class Guard(unittest.TestCase):
 def test_limit_no_lookahead(self):
  orders=[sample(i) for i in range(5)]
  orders[-1]['tr']={'fill':'cannot be read'}
  z=view(*orders)
  self.assertEqual((z['attempts'],z['skips']['limit'],z['balance']),(3,2,4043.2))
 def test_open(self):
  q=[sample(i,win=True) for i in range(5)]
  for o in q:o['settledMs']=10**12
  z=view(*q)
  self.assertEqual((z['attempts'],z['pending'],z['balance']),(3,3,4114))
  self.assertAlmostEqual(z['open'],70.8)
 def test_rolling(self):
  z=view(sample(0),sample(1),sample(2),sample(3),sample(293))
  self.assertEqual((z['attempts'],z['skips']['limit']),(4,1))
 def test_miss(self):
  q=[sample(i) for i in range(10)]
  for r in q:r['tr']={'reason':'no_book'}
  z=view(*q);self.assertEqual((z['miss'],z['balance'],z['reserved']),(10,4114,0))
 def test_reserve_boundary(self):
  r=sample(0)
  r['tr']['fill']=dict(qty=50,fee=.6211,gross=23,cost=23.6211)
  z=simulate('rep',[r],0,620000,cap=23621100)
  self.assertEqual((z['attempts'],z['headroom'],z['reserved']),(1,0,0))
 def test_bounds(self):
  z=view(*[sample(i,x)for i,x in enumerate([.3,.31,.4,.41])])
  self.assertEqual(z['attempts'],2)
  v=[sample(i,x)for i,x in enumerate([.2,.21,.46])]
  for r in v:r['leg']='early'
  self.assertEqual(simulate('v3Fast',v,0,10**11)['attempts'],2)
 def test_duplicate(self):
  with self.assertRaises(ValueError):view(sample(0),sample(0))
 def test_wrongproof(self):
  r=sample(2);r['tr']['at']+=5
  with self.assertRaises(ValueError):view(r)
 def test_future(self):
  r=sample(0);t=r['settledMs']
  before=simulate('rep',[r],0,t-1)
  r['payouts'].reverse()
  self.assertEqual(before,simulate('rep',[r],0,t-1))
  self.assertEqual(before['balance'],4114)
  self.assertEqual(simulate('rep',[r],0,t)['balance'],4140.4)
 def test_gap(self):
  r=sample(0);r['tr']=None
  self.assertEqual(view(r,sample(300))['pending'],1)
 def test_balance(self):
  r=sample(0,win=True)
  self.assertEqual(simulate('rep',[r],600,10**11)['attempts'],0)
if __name__=='__main__':unittest.main()
