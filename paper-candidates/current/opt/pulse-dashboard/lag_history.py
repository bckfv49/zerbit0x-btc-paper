"""Isolated dashboard cache. No references to accounts or trading databases."""
import json
import math
import re
import sqlite3
import time
from contextlib import closing
from pathlib import Path

SOURCE = Path('/var/lib/zerbit-competition/lag-frames.json')
CACHE = Path('/var/cache/pulse-dashboard/lag-history.sqlite')
WEEK = 7 * 86400
STEP = 10
LIMIT = 1000


def number(x):
    return type(x) in (float, int) and math.isfinite(x)


def decode(row, now):
    if not isinstance(row, list) or len(row) != 13:
        return None
    t, local, poly, stall, cpu, load, steal, future, count, span, peak, remote, top = row
    if type(t) is not int or not now-WEEK < t <= now+1:
        return None
    if type(count) is not int or count < 0 or not number(span) or span <= 0:
        return None
    if not number(stall) or stall < 0 or not isinstance(top, list):
        return None
    if any(v is not None and (not number(v) or v < 0) for v in [cpu, load, steal]):
        return None
    if count:
        if not all(number(v) for v in [local, poly, peak, remote, future]):
            return None
        if not (0 <= local <= peak and poly <= remote and 0 <= future <= 100):
            return None
    elif any(v is not None for v in [local, poly, peak, remote, future]):
        return None
    top = [[r[0], r[1]] for r in top[:3] if isinstance(r, list) and len(r) == 2
           and isinstance(r[0], str) and re.fullmatch(r'(?:pulse|zerbit)-[\w@.-]{1,65}', r[0])
           and number(r[1]) and r[1] >= 0]
    server = (peak or 0) >= LIMIT or stall >= LIMIT
    exchange = (remote or 0) >= LIMIT
    reason = ('mixed' if server and exchange else 'exchange' if exchange else
              'stall' if stall >= LIMIT else 'local' if server else
              'gap' if not count else None)
    return (*row[:12], reason, json.dumps(top, separators=(',', ':')) if reason else None)


def snapshot(source=SOURCE, cache=CACHE, now=None):
    now = int(time.time() if now is None else now)
    try:
        feed = json.loads(source.read_bytes()) if source.stat().st_size < 100000 else {}
    except (OSError, ValueError):
        feed = {}
    if not isinstance(feed, dict) or feed.get('v') != 1 or not isinstance(feed.get('rows'), list):
        feed = {}
    if not feed and not cache.exists():
        return None
    new = [v for r in feed.get('rows', [])[-24:] if (v := decode(r, now)) is not None]
    with closing(sqlite3.connect(cache, timeout=0.15)) as db:
        with db:
            db.execute('''CREATE TABLE IF NOT EXISTS samples(
                t INTEGER PRIMARY KEY, local REAL, poly REAL, stall REAL, cpu REAL, load REAL,
                steal REAL, future REAL, frames INTEGER, span REAL, peak REAL, remote REAL,
                reason TEXT, top TEXT)''')
            db.execute('CREATE INDEX IF NOT EXISTS spikes ON samples(t) WHERE reason IS NOT NULL')
            db.executemany('INSERT OR IGNORE INTO samples VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)', new)
            db.execute('DELETE FROM samples WHERE t<=?', (now-WEEK,))
        cutoff = now - 6 * 3600
        # Older buckets display worst p90, never a purported combined percentile.
        # Keep missing intervals as gaps and peaks at their real timestamps.
        rows = db.execute('''SELECT max(t),max(local),max(poly),max(stall),max(cpu),
            max(load),max(steal),max(future),sum(frames),round(sum(span),2),max(peak),max(remote)
            FROM samples WHERE t<=? GROUP BY t/300 ORDER BY t/300''', (cutoff,)).fetchall()
        rows.extend(db.execute('''SELECT t,local,poly,stall,cpu,load,steal,future,frames,
            span,peak,remote FROM samples WHERE t>? AND t<=? ORDER BY t''', (cutoff, now+1)))
        spikes = [[t, reason, peak, remote, stall, json.loads(top), cpu, load, steal, span] for t, reason, peak, remote, stall, top, cpu, load, steal, span
                  in db.execute('''SELECT t,reason,peak,remote,stall,top,cpu,load,steal,span FROM samples
                  WHERE reason IS NOT NULL AND t<=? ORDER BY t DESC LIMIT 501''', (now+1,))]
    losses = feed.get('losses', 0)
    return dict(v=1, step=STEP, rows=rows, spikes=spikes[:500][::-1], truncated=len(spikes)>500,
                losses=losses if type(losses) is int and losses >= 0 else 0)

