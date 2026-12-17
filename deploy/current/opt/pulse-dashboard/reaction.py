"""Forward-only paired paper accounts. No writes to any source ledger."""
import math
from pathlib import Path
import sqlite3
import time
from statistics import mean
from collections import defaultdict

from guard import simulate

START = 1797451800  # 16 Dec 2026 23:10 Moscow. No retrospective entries.
STEP, LOOKBACK, MIN_OBS = 300, 24, 10
LEAD = 90
MODELS = ('Replica', 'V3', 'Replica Fast', 'V3 Fast', 'Replica + Gravia', 'V3 + Gravia')
SOURCES = ('V3', 'V3 Fast')
DB = Path('/var/cache/pulse-dashboard/reaction-v1.sqlite')


def observation(row, key):
    """Use a quoted midpoint after a large control fill, never its payout."""
    if row['leg'] != 'early' or (row.get('order') or {}).get('shares') != 50:
        return None
    execution = row.get(key) or {}
    fill = execution.get('fill') or {}
    mark = (execution.get('marks') or {}).get('5000') or {}
    mid, ms = mark.get('mid'), mark.get('ms')
    if mid is None or ms is None or not 0 < mid < 1 or not 4950 <= ms <= 6000:
        return None
    at = execution.get('at')
    if at is None or not row['start']*1000 <= row['at'] <= at:
        return None
    # A decision may already be fixed in the final 90 s of the source market.
    if at + ms >= (row['start'] + STEP - LEAD)*1000:
        return None
    size, cost = fill.get('qty'), fill.get('cost')
    if size is None or cost is None or not 0 < size <= 50.000001 or not 0 < cost < size:
        return None
    return mid - cost / size


def score(journals, target):
    by_market = defaultdict(list)
    for name in SOURCES:
        for row, key in journals[name]:
            start = row['start']
            if target - LOOKBACK*STEP <= start < target and start % STEP == 0:
                value = observation(row, key)
                if value is not None:
                    by_market[start].append(value)
    # Equal weight per 5-minute market even when both clocks triggered.
    n = len(by_market)
    value = mean(mean(values) for values in by_market.values()) if n >= MIN_OBS else None
    return n, value


def decisions(journals, now, fresh, path, clock):
    """Commit once BEFORE market open. Missing decisions never allow a large buy."""
    current = now // STEP * STEP
    target = current + STEP
    con = sqlite3.connect(path, timeout=1)
    try:
        with con:
            con.execute('CREATE TABLE IF NOT EXISTS gates('
                        'market INTEGER PRIMARY KEY, decided INTEGER NOT NULL, '
                        'samples INTEGER NOT NULL, edge REAL, '
                        'CHECK (decided < market AND decided >= market-90))')
            if target >= START and fresh and now >= target - LEAD:
                if not con.execute('SELECT 1 FROM gates WHERE market=?', (target,)).fetchone():
                    n, edge = score(journals, target)
                    decided = int(clock())
                    if target - LEAD <= decided < target:
                        con.execute('INSERT OR IGNORE INTO gates VALUES(?,?,?,?)',
                                    (target, decided, n, edge))
        return {t: (count, value) for t, count, value in con.execute(
            'SELECT market,samples,edge FROM gates WHERE market BETWEEN ? AND ?',
            (START, target))}
    finally:
        con.close()


def filtered(items, gates):
    keep, blocked, insufficient, absent = [], 0, 0, 0
    for row, key in items:
        if row['leg'] in ('early', 'big'):
            n, edge = gates.get(row['start'], (0, None))
            if row['start'] not in gates:
                absent += 1
                continue
            if n < MIN_OBS or edge is None or not math.isfinite(edge):
                insufficient += 1
                continue
            if edge <= 0:
                blocked += 1
                continue
        keep.append((row, key))
    return keep, dict(blocked=blocked, insufficient=insufficient, absent=absent)


def derive(accounts, journals, cutoff, common, path=DB, clock=time.time):
    now = cutoff // 1000
    current = now // STEP * STEP
    fresh = bool(common) and all(
        name not in common['waiting'] and 0 <= cutoff - accounts[name]['time'] <= 45000
        for name in SOURCES)
    gates = decisions(journals, now, fresh, path, clock)
    market = max(START, current)
    n, edge = gates.get(market, (0, None))
    meta = dict(start=START, market=market, samples=n, edge=edge,
                decided=market in gates, fresh=fresh)
    tabs = {}
    for name in MODELS:
        base = [(r, k) for r, k in journals[name] if r['start'] >= START]
        selected, counters = filtered(base, gates)
        for label, rows, info in (('база', base, {}), ('фильтр', selected, counters)):
            result = simulate(rows, 'base', cutoff)
            tabs['reaction|' + name + ' · ' + label] = {
                **accounts[name], **result, **info, 'started': START*1000,
                'shadow': 'base' if label == 'база' else 'reaction'}
    return tabs, meta
