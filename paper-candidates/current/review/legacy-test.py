"""Check Pulse's historical ledger adapters against small local fixtures."""
from pathlib import Path
import json
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'opt' / 'pulse-dashboard'))
import legacy


def state(service, status):
    return {'service': service, 'gaps': []}


with tempfile.TemporaryDirectory() as tmp:
    path = Path(tmp) / 'zerbit-paper-filter-maker'
    path.mkdir()
    t = '2026-12-11T00:00:00Z'
    start = legacy.stamp(t)//1000
    slug = 'btc-updown-5m-' + str(start)
    next_slug = 'btc-updown-5m-' + str(start+300)
    events = [
        dict(type='started', time=t),
        dict(type='fill', seq=1, market=slug),
        dict(type='fill', seq=2, market=slug),
        dict(type='settled', seq=3, market=slug, pnl=-0.92, realizedPnl=-0.92),
        dict(type='fill', seq=4, market=next_slug),
        dict(type='completed', time='2026-12-11T00:06:00Z'),
        dict(type='started', time='2026-12-11T00:08:00Z'),
    ]
    wallet = dict(mode='paper_only', startCash=4114000000, cash=4112080000,
                  realized=-920000, fillCount=3, marketsSettled=1, serial=4,
                  positions={'one': dict(slug=next_slug, cost=1000000)},
                  startedAt=start*1000, attempts=2, phase='collecting')
    journal = path/'journal.jsonl'
    journal.write_bytes(b''.join(json.dumps(e, separators=(',', ':')).encode()+b'\n'
                                 for e in events) + b'{"type":"fill"')
    (path/'wallet.json').write_text(json.dumps(wallet))
    (path/'status.json').write_text(json.dumps(dict(lastUpdated=t, bookAvailable=True)))
    cache = {}
    a = legacy.read_single(path, state, cache)
    assert a['points'] == [[start+300, -0.92, 2]]
    assert a['gaps'][0][:2] == [start+360, start+480]
    assert a['pending'] == 1 and a['open'] == 1
    assert legacy.read_single(path, state, cache) == a
    try:
        legacy.journal_points(journal, {**wallet, 'serial': 5})
    except ValueError:
        pass
    else:
        raise AssertionError('Incomplete journal accepted')
    fill = dict(fill=dict(cost=5, qty=12))
    ledger = dict(paper=True, version=2, started=start*1000, rows=[
        dict(start=start, side=1, payouts=[0, 1000000], instant=fill),
        dict(start=start, side=0, payouts=[0, 1000000], instant=fill, lag750=fill),
        dict(start=start+300, side=1, lag750=fill),
    ])
    (path/'experiment.json').write_text(json.dumps(ledger))
    (path/'status.json').write_text(json.dumps(dict(time=start*1000, ready=True)))
    both = legacy.read_paired(path, state)
    assert set(both) == {'Paired V2 · 750 мс'}
    assert 'taker-latency-0' not in legacy.JOURNALS
    assert 'taker-latency-750' not in legacy.JOURNALS
    assert 'paper-filter-taker' not in legacy.JOURNALS
    assert set(legacy.JOURNALS)=={'paper-filter-maker','article-shadow'}
    slow = both['Paired V2 · 750 мс']
    assert json.loads((path/'experiment.json').read_text()) == ledger
    assert slow['points'] == [[start+300, -5, 1]] and slow['open'] == 5
    assert slow['pending'] == 1
print('Pulse legacy ledger checks passed.')
