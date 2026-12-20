"""Read the original, pre-market V3 gate. These accounts never write decisions."""
import math
from pathlib import Path
import sqlite3

PATH = Path('/run/reaction-signals/reaction-v1.sqlite')
MIN_OBS = 10
REASONS = ('blocked', 'insufficient', 'absent', 'cash')


def decision(market, path=PATH):
    # The producer seals one decision during the last 90s BEFORE this market.
    # An unavailable database raises instead of masquerading as a missing row.
    con = sqlite3.connect(path.as_uri() + '?mode=ro', uri=True, timeout=1)
    try:
        row = con.execute(
            'SELECT decided,samples,edge FROM gates WHERE market=?', (market,)
        ).fetchone()
    finally:
        con.close()
    if not row:
        return {'skip':'absent'}
    decided, samples, edge = row
    if type(decided) is not int or not market - 90 <= decided < market:
        return {'skip':'absent'}
    if type(samples) is not int or not 0 <= samples <= 24:
        return {'skip':'insufficient'}
    if not isinstance(edge, (int,float)) or not math.isfinite(edge):
        edge = None
    reason = ('insufficient' if samples < MIN_OBS or edge is None else
              'blocked' if edge <= 0 else None)
    return dict(decided=decided, samples=samples, edge=edge, skip=reason)

