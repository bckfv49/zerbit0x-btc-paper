"""Forward comparison must stay causal and independent of later outcomes."""
from pathlib import Path
import copy
import sqlite3
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'opt/pulse-dashboard'))
from reaction import START, STEP, MODELS, derive, filtered, observation, score


def example(i, mid=.42, leg='early', size=50):
    start = START + STEP*i
    at = start*1000 + 50000
    fill = dict(cost=.412*size, qty=size)
    order = dict(dollars=5) if leg == 'late' else dict(shares=50, maxPrice=.46)
    control = dict(at=at+175, fill=fill, marks={'5000': dict(ms=5000, mid=mid)})
    row = dict(leg=leg, start=start, at=at, control=control, order=order, rate=.05,
               settledMs=at+260000, side=0, payouts=[0, 1000000])
    return row, 'control'


journals = {name: [] for name in MODELS}
journals['V3'] = [example(i) for i in range(-10, 0)]
journals['V3 Fast'] = [example(-1, .40), example(0, .01), example(-25, .01)]
n, value = score(journals, START)
assert n == 10 and abs(value-.007) < 1e-10
for mid in (None, float('nan'), 1.2):
    assert observation(*example(-1, mid)) is None
for lag in (4900, 6001, 299000):
    r, k = example(-1)
    r[k]['marks']['5000']['ms'] = lag
    assert observation(r, k) is None
assert score({'V3': journals['V3'][1:], 'V3 Fast': []}, START) == (9, None)

big, little = example(0, leg='big'), example(0, leg='late', size=10)
for gate, reason in (({}, 'absent'), ({START: (10, 0.)}, 'blocked'),
                     ({START: (23, -.05)}, 'blocked'), ({START: (9, None)}, 'insufficient')):
    keep, info = filtered([big, little], gate)
    assert keep == [little] and info[reason] == 1
journals['Replica'] = [example(-1), big, little, example(1, leg='big')]
original = copy.deepcopy(journals)
with tempfile.TemporaryDirectory() as tmp:
    path = Path(tmp)/'new.sqlite'

    def run(now, wait=False, when=None):
        accounts = {name: {'time': now*1000} for name in MODELS}
        result, meta = derive(accounts, journals, now*1000, {'waiting':['V3'] if wait else []},
                              path=path, clock=lambda: now if when is None else when)
        assert len(result) == 12 and 'points' not in accounts['Replica']
        return result, meta

    assert not run(START-150)[1]['decided']
    assert not run(START-80, wait=True)[1]['decided']
    assert not run(START-70, when=START)[1]['decided']
    result, meta = run(START-60)
    assert meta['decided'] and meta['edge'] == value
    assert not any(a['points'] for a in result.values())
    assert journals == original
    journals['V3'].clear()
    assert run(START-10)[1]['edge'] == value
    result, meta = run(START+75)
    assert result['reaction|Replica · фильтр']['pending'] == 2
    assert not result['reaction|Replica · фильтр']['points']
    assert meta['edge'] == value
    result, meta = run(START+640)  # refresh skipped a decision deadline
    assert result['reaction|Replica · фильтр']['points'] == [[START+300, -24.72, 2]]
    assert result['reaction|Replica · фильтр']['absent'] == 1
    assert len(result['reaction|Replica · база']['points']) == 2
    db = sqlite3.connect(path)
    assert db.execute('select market,decided from gates').fetchall() == [(START, START-60)]
    db.close()
print('OK reaction: time boundary, omissions, snapshot freeze, accounting, no source changes')
