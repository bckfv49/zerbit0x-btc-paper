"""Read a local paper SQLite file in read-only mode. No account adjustments."""
import argparse, csv, json, sqlite3, sys
from pathlib import Path
from contextlib import closing
from collections import Counter
from decimal import Decimal

def summarize(rows):
    counts, held = Counter(), Counter()
    for model, hold, detail in rows:
        try:
            d = json.loads(detail)['tr']['lateBook']['shadow']
            cases = d['cases'] if d['version'] == 1 and d['shadowOnly'] is True else []
            by_ms = {x['ms']: x for x in cases}
            if len(by_ms) != len(cases):
                by_ms = {}
        except (ValueError, KeyError, TypeError):
            by_ms = {}
        for ms in (0, 1, 2, 6):
            case = by_ms.get(ms, {})
            for method in ('strict', 'verdict'):
                outcome = case.get(method, 'unavailable')
                if outcome not in ('open', 'miss', 'unknown'):
                    outcome = 'unavailable'
                key = (model, ms, 'economic' if method == 'verdict' else method, outcome)
                counts[key] += 1
                held[key] += Decimal(str(hold))
    return [(*k, counts[k], str(held[k])) for k in sorted(counts)]

def export(rows, stream):
    w = csv.writer(stream, lineterminator='\n')
    w.writerow(['model','band_ms','method','shadow_only','orders','actual_held_usd'])
    w.writerows(summarize(rows))

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('file', type=Path)
    args = parser.parse_args()
    with closing(sqlite3.connect(args.file.resolve().as_uri()+'?mode=ro', uri=True)) as db:
        db.execute('PRAGMA query_only=ON')
        export(db.execute("SELECT model,hold,detail FROM trades WHERE state='unknown' AND reason='late_book'"), sys.stdout)
