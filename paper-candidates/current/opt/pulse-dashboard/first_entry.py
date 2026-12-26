"""Forward paper comparison from the existing signal and execution journal."""
import math
from guard import simulate, at_signal_price

START = 1797844200  # 21 December 2026 12:10 MSK
LEGS = {'Replica Fast': 'big', 'V3 + Gravia': 'early'}


def select(row, leg):
    """Only fields available at signal time. Never retry a failed entry."""
    if row['leg'] != leg:
        return 'secondary'
    order = row['order']
    if order.get('shares') != 50 or order.get('maxPrice') != .46 or row['side'] not in (0, 1):
        raise ValueError('unexpected primary order')
    gap = row.get('refGap')
    if gap is None or not math.isfinite(gap):
        return 'missing'
    if gap * (1 - 2*row['side']) < -25:
        return 'distant'
    # Do not read the future depth proof to decide whether to submit.
    initial = row.get('initial')
    if not initial or not at_signal_price(dict(initial=initial, order=order))[0]:
        return 'thin'
    return None


def filled(row, cutoff):
    """Share the recorded taker fill only if the whole clip fitted at the cap."""
    proof = (row.get('depth') or {}).get('175') or {}
    tr = row.get('control') or {}
    target = row['at'] + 175
    if (proof.get('at') != target or tr.get('at') != target
            or not target <= proof.get('observedAt', 0) <= cutoff
            or not at_signal_price(row)[1]):
        return False
    f = tr.get('fill')
    if not f or tr.get('resting') or tr.get('prints') or abs(f['qty'] - 50) > 1e-7:
        return False
    cap = min(row['initial'][0][0], row['order']['maxPrice'])
    if not (0 < f['gross'] <= 50 * cap + 1e-7 and f['fee'] >= 0
            and abs(f['gross'] + f['fee'] - f['cost']) < 1e-6):
        raise ValueError('unexpected execution')
    return True


def derive_first(accounts, journals, cutoff):
    tabs = {}
    for name, leg in LEGS.items():
        base, selected, seen = [], [], set()
        counts = dict(secondary=0, missing=0, distant=0, thin=0, failed=0)
        for r, k in journals[name]:
            if r['start'] < START or r['at'] >= cutoff:
                continue
            if k != 'control':
                raise ValueError('wrong source')
            base.append((r, k))
            why = select(r, leg)
            if why:
                counts[why] += 1
                continue
            if r['start'] in seen:
                raise ValueError('duplicate primary signal')
            seen.add(r['start'])
            # Reserve at the actual limit, even on non-fills. Never inherit
            # a resting remainder, partial clip or a more expensive execution.
            order = dict(r['order'], maxPrice=min(.46, r['initial'][0][0]))
            trade = r[k] if filled(r, cutoff) else {}
            if not trade and (r.get(k) or r.get('depth', {}).get('175')):
                counts['failed'] += 1
            selected.append((dict(r, order=order, control=trade), k))
        for label, rows, mode in [('база', base, 'base'), ('отбор', selected, 'first')]:
            result = simulate(rows, 'base', cutoff)
            if mode == 'first':
                result.update(counts, signals=len(base))
            account = accounts[name]
            gaps = [[max(START, left), right, why] for left, right, why in account.get('gaps', []) if right > START]
            balance = round(4114 + math.fsum(p for _, p, _ in result['points']), 7)
            tabs['first|' + name + ' · ' + label] = {
                **account, **result, 'started': START * 1000, 'shadow': mode, 'gaps': gaps,
                'balance': balance, 'available': round(balance-result['reserved'], 7)}
    return tabs
