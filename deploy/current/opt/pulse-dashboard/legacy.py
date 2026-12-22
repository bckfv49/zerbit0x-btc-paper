"""Read the visible earlier experiments without writing to their wallets or logs."""
from collections import Counter, defaultdict
from datetime import datetime
import json
import hashlib
import math
from pathlib import Path
import sys
import time

ROOT = Path('/var/lib')
JOURNALS = {
    'article-shadow': 'Отмена по дисбалансу',
    'paper-filter-maker': 'Maker · 46¢',
    # Historical takers have no reliable proof of a post-signal book.
}
PAIRED = {'lag750': 'Paired V2 · 750 мс'}
def stamp(iso):
    return int(datetime.fromisoformat(iso.replace('Z', '+00:00')).timestamp() * 1000)


# Last of the six restarts, rounded up to a second. Only closed markets count.
RESUMED = stamp('2026-12-15T16:30:55Z') // 1000
PAIRED_GAP = [stamp('2026-12-13T20:55:08Z') // 1000, RESUMED - 2, 'пауза эксперимента']

def check(condition):
    if not condition:
        raise ValueError('inconsistent ledger')

# Per-process checkpoints of complete lines only. Never persist executable
# cache files. Verify the entire old prefix before accepting an append.
_prefix = {}


def _continue_journal(f, path):
    old = _prefix.get(path)
    if old:
        size, checksum, state = old
        h = hashlib.sha256()
        remaining = size
        while remaining:
            chunk = f.read(min(remaining, 1024*1024))
            if not chunk:
                break
            h.update(chunk)
            remaining -= len(chunk)
        if not remaining and h.digest() == checksum:
            return h, size, state
        f.seek(0)
    return hashlib.sha256(), 0, None


def journal_points(path, wallet):
    pending = Counter()
    points, gaps = [], []
    serial = realized = total = 0
    stopped = first = None
    age_check = path.parent.name == 'zerbit-taker-latency-750'
    pending_delays, samples, ages = {}, {}, []
    with path.open('rb') as f:
        h, size, saved = _continue_journal(f, path)
        if saved is not None:
            (pending, points, gaps, serial, realized, total, stopped, first,
             pending_delays, samples, ages) = saved
            # A concurrent write may require a retry. Keep the last validated
            # checkpoint unmodified until the wallet reconciles.
            pending, points, gaps = pending.copy(), points.copy(), gaps.copy()
            pending_delays, ages = pending_delays.copy(), ages.copy()
            samples = {k:v.copy() for k,v in samples.items()}
        for line in f:
            if not line.endswith(b'\n'):
                break  # concurrent append, reconcile the committed prefix below
            h.update(line)
            size += len(line)
            if age_check and b'"type":"price_probe"' in line:
                probe = json.loads(line)
                if probe.get('disposition') == 'filled' and probe.get('variantDelayMs') == 750:
                    ref = (probe.get('market'), probe.get('decisionAt'))
                    delay = pending_delays.pop(ref, None)
                    age = (probe.get('after750ms') or {}).get('bookAgeMs')
                    if (isinstance(age, (int,float)) and isinstance(delay, (int,float))
                            and 0 <= age < math.inf and 0 <= delay < math.inf):
                        point = samples.setdefault(ref[0],[0,0])
                        point[0] += int(age > delay)
                        point[1] += 1
                continue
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
                    if age_check:
                        timing = row.get('timing') or {}
                        if timing.get('decisionAt'):
                            pending_delays[market,timing['decisionAt']] = timing.get('decisionToEvaluationMs')
                    pending[market] += 1
                else:
                    n = pending.pop(market, 0)
                    check(n > 0)
                    pnl = round(row['pnl'] * 1_000_000)
                    realized += pnl
                    check(realized == round(row['realizedPnl'] * 1_000_000))
                    if age_check:
                        old, measured = samples.pop(market, (0,0))
                        ages.append([int(market.rsplit('-', 1)[1])+300,old,measured,n])
                    points.append([int(market.rsplit('-', 1)[1])+300, pnl/1_000_000, n])
    check(serial == wallet['serial'] and realized == wallet['realized'])
    check(total == wallet['fillCount'] and len(points) == wallet['marketsSettled'])
    check(set(pending) == {p['slug'] for p in wallet['positions'].values()})
    if path in _prefix or len(_prefix) < 8:
        _prefix[path] = (size, h.digest(), (
            pending, points, gaps, serial, realized, total, stopped, first,
            pending_delays, samples, ages))
    return dict(points=sorted(points), pending=sum(pending.values()), breaks=gaps, first=first, ages=ages)

def read_single(path, state, memo):
    status = json.loads((path/'status.json').read_bytes())
    wallet = json.loads((path/'wallet.json').read_bytes())
    check(wallet['mode']=='paper_only' and wallet['startCash']==4_114_000_000)
    opened = sum(p['cost'] for p in wallet['positions'].values())
    check(wallet['cash']+opened == wallet['startCash']+wallet['realized'])
    journal = path/'journal.jsonl'
    key = [2, journal.stat().st_ino, wallet['startedAt'], wallet['serial'], wallet['phase'],
           wallet['realized'], wallet['fillCount'], wallet['marketsSettled']]
    name = path.name
    if memo.get(name,{}).get('key') != key:
        memo[name] = dict(key=key, **journal_points(journal, wallet))
    series = memo[name]
    seen = stamp(status['lastUpdated'])
    ready = bool(status.get('bookAvailable'))
    meta = state(name[7:], dict(time=seen, ready=ready))
    meta['gaps'] = series['breaks'] + meta['gaps']
    return dict(**meta, points=series['points'], quoteChecks=series.get('ages',[]), pending=series['pending'], open=opened/1e6,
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

