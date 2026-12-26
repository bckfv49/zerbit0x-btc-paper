"""One pre-trade decision per market, separate virtual balance and no expiry."""
from guard import simulate

START = 1797534300  # 17 Dec 2026 22:05 MSK, first full market after activation.


def select(items, cutoff):
    counts = dict(small=0, early=0, far=0, weak=0, missing=0, passed=0)
    verdicts = {}
    selected = []
    # SQLite row order changes during execution and settlement. At equal signal
    # times, the producer evaluates the primary order before the small order.
    for row, key in sorted(items, key=lambda it: (it[0]['at'], it[0]['leg'] != 'big')):
        t = row['start']
        if t < START or row['at'] >= cutoff:
            continue
        if t not in verdicts:
            verdict = row.get('strictV1')
            if verdict not in ('small', 'early', 'far', 'weak', 'pass'):
                verdict = 'missing'
            verdicts[t] = verdict
            counts['passed' if verdict == 'pass' else verdict] += 1
        if verdicts[t] == 'pass':
            selected.append((row, key))
    return selected, counts


def derive(source, items, cutoff):
    selected, counts = select(items, cutoff)
    # Reuse the identical recorded execution, including misses, partial fills,
    # fees and unresolved risk. Never credit the historical selection study.
    result = simulate(selected, 'base', cutoff)
    return {**source, **result, 'started': START * 1000, 'strict': counts,
            'gaps': [g for g in source.get('gaps', []) if g[1] > START]}

