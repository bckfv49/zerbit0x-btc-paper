"""Read the six earlier experiments without writing to their wallets or logs."""
from collections import Counter, defaultdict
from datetime import datetime
import json
import math
from pathlib import Path
import sys
import time

ROOT = Path('/var/lib')
JOURNALS = {
    'article-shadow': 'Отмена по дисбалансу',
    'paper-filter-maker': 'Maker · 46¢',
    'paper-filter-taker': 'Taker · фильтр',
    'taker-latency-0': 'Taker · 0 мс',
    'taker-latency-750': 'Taker · 750 мс',
}
PAIRED = {'instant': 'Paired V2 · 0 мс', 'lag750': 'Paired V2 · 750 мс'}
def stamp(iso):
    return int(datetime.fromisoformat(iso.replace('Z', '+00:00')).timestamp() * 1000)


# Last of the six restarts, rounded up to a second. Only closed markets count.
RESUMED = stamp('2026-12-15T16:30:55Z') // 1000
PAIRED_GAP = [stamp('2026-12-13T20:55:08Z') // 1000, RESUMED - 2, 'пауза эксперимента']

def check(condition):
    if not condition:
        raise ValueError('inconsistent ledger')

def journal_points(path, wallet):
    pending = Counter()
    points, gaps = [], []
    serial = realized = total = 0
    stopped = first = None
    with path.open('rb') as f:
        for line in f:
            if not line.endswith(b'\n'):
                break  # concurrent append, reconcile the committed prefix below
            if not any(marker in line for marker in (
                b'"type":"fill"', b'"type":"settled"', b'"type":"started"', b'"type":"completed"'
            )):
                continue
            row = json.loads(line)
            event = row['type']
            if event == 'completed':
                stopped = stamp(row['time']) // 1000
            elif event == 'started':
                start = stamp(row['time']) // 1000
                first = first or start
                if stopped is not None:
                    gaps.append([stopped, start, 'пауза эксперимента'])
                    stopped = None
            elif event in ('fill', 'settled'):
                market = row['market']
                serial += 1
                check(row['seq'] == serial and market.startswith('btc-updown-5m-'))
                if event == 'fill':
                    total += 1
                    pending[market] += 1
                else:
                    n = pending.pop(market, 0)
                    check(n > 0)
                    pnl = round(row['pnl'] * 1_000_000)
                    realized += pnl
                    check(realized == round(row['realizedPnl'] * 1_000_000))
                    points.append([int(market.rsplit('-', 1)[1])+300, pnl/1_000_000, n])
    check(serial == wallet['serial'] and realized == wallet['realized'])
    check(total == wallet['fillCount'] and len(points) == wallet['marketsSettled'])
    check(set(pending) == {p['slug'] for p in wallet['positions'].values()})
    return dict(points=sorted(points), pending=sum(pending.values()), breaks=gaps, first=first)

def read_single(path, state, memo):
    status = json.loads((path/'status.json').read_bytes())
    wallet = json.loads((path/'wallet.json').read_bytes())
    check(wallet['mode']=='paper_only' and wallet['startCash']==4_114_000_000)
    opened = sum(p['cost'] for p in wallet['positions'].values())
    check(wallet['cash']+opened == wallet['startCash']+wallet['realized'])
    journal = path/'journal.jsonl'
    key = [journal.stat().st_ino, wallet['startedAt'], wallet['serial'], wallet['phase'],
           wallet['realized'], wallet['fillCount'], wallet['marketsSettled']]
    name = path.name
    if memo.get(name,{}).get('key') != key:
        memo[name] = dict(key=key, **journal_points(journal, wallet))
    series = memo[name]
    seen = stamp(status['lastUpdated'])
    ready = bool(status.get('bookAvailable'))
    meta = state(name[7:], dict(time=seen, ready=ready))
    meta['gaps'] = series['breaks'] + meta['gaps']
    return dict(**meta, points=series['points'], pending=series['pending'], open=opened/1e6,
                started=max(wallet['startedAt'],(series['first'] or 0)*1000), time=seen,
                ready=ready, attempts=wallet['attempts'])

def read_paired(path, state):
    status = json.loads((path/'status.json').read_bytes())
    ledger = json.loads((path/'experiment.json').read_bytes())
    check(ledger['paper'] and ledger['version']==2)
    meta = state('paired-v2',status)
    meta['gaps'] = [PAIRED_GAP]+meta['gaps']
    result = {}
    for key, name in PAIRED.items():
        by_market = defaultdict(list)
        opened = []
        for row in ledger['rows']:
            fill = (row.get(key) or {}).get('fill')
            if not fill:
                continue
            if not row.get('payouts'):
                opened.append(fill['cost'])
                continue
            check(sum(row['payouts']) == 1_000_000)
            gain = row['payouts'][row['side']]*fill['qty']/1e6 - fill['cost']
            check(math.isfinite(gain))
            by_market[row['start']+300].append(gain)
        points = [[t,math.fsum(items),len(items)] for t,items in sorted(by_market.items())]
        result[name] = dict(**meta, points=points, pending=len(opened), open=math.fsum(opened),
                            started=ledger['started'], time=status['time'], ready=status.get('ready'),
                            attempts=len(ledger['rows']))
    return result

def load_legacy(state, memo):
    result, errors = {}, []
    for service in [*JOURNALS,'paired-v2']:
        path = ROOT/('zerbit-'+service)
        for attempt in range(2):
            try:
                if service == 'paired-v2':
                    result.update(read_paired(path,state))
                else:
                    result[JOURNALS[service]] = read_single(path,state,memo)
                break
            except (OSError,ValueError,TypeError,KeyError,IndexError,OverflowError,AttributeError) as exc:
                if not attempt:
                    time.sleep(.04)
                    continue
                print('Pulse ledger unavailable:',service,type(exc).__name__,file=sys.stderr)
                errors.extend(PAIRED.values() if service=='paired-v2' else [JOURNALS[service]])
    return {'legacy|'+k:v for k,v in result.items()}, errors

