"""Derived paper-only comparisons from the same source decisions, without retry."""
from collections import defaultdict, deque
from heapq import heappush, heappop
import math

# The predeclared boundary is the first market in the forward run.
START = 1797409800
DAY = 86400000
CAP = 50000000  # micro dollars
DEPOSIT = 4114000000
LATE_BUDGET = {'plain5': 5, 'plain6': 6, 'gravia5': 5, 'gravia6': 6}


def budget(row, key):
    # Before execution. A marketable limit can cost up to limit x quantity.
    # Reserve the fee on the full notional and one rounding buffer.
    order = row.get('order') or {}
    if 'dollars' in order:
        gross = order['dollars']
    elif 'shares' in order and 'maxPrice' in order:
        gross = order['shares'] * order['maxPrice']
    elif row['leg'] == 'vega':
        gross = 20
    elif row['leg'] == 'late' and key in LATE_BUDGET:
        gross = LATE_BUDGET[key]
    else:
        raise ValueError('unknown_order')
    rate = row['rate']
    if not (0 < gross and .0 <= rate <= .1):
        raise ValueError('bad_risk_inputs')
    return math.ceil(gross * (1 + rate) * 1000000) + 100


def at_signal_price(row):
    """FOK at the signal's best ask. Missing proof or insufficient size = no fill.

    Use the original execution only if every required price level was at or
    below this ceiling. A truncated ladder can only result in rejection.
    """
    initial = row.get('initial') or []
    if not initial:
        return False, False
    order = row['order']
    cap = min(initial[0][0], order['maxPrice'])
    target = order['shares'] if 'shares' in order else order['dollars']

    def enough(levels):
        size = 0.
        last = 0.
        for price, qty in levels:
            if not (last <= price <= cap + 1e-8 and 0 < price < 1 and
                    0 < qty and math.isfinite(qty)):
                break
            last = price
            size += qty if 'shares' in order else price * qty
            if size >= target-1e-8:
                return True
        return False

    if not enough(initial):
        return False, False
    depth = row.get('depth', {}).get('175') or {}
    return True, bool(depth.get('valid') and enough(depth.get('offers') or []))


def _ordered(items):
    return sorted(items, key=lambda x:(x[0]['at'],x[0]['start'],x[0]['leg'],x[1]))


def simulate(items, mode, cutoff):
    return _simulate_sorted(_ordered(items), mode, cutoff)


def _simulate_sorted(items, mode, cutoff):
    """No later fill, trade result or later quote is an entry feature.

    Full reserve stays locked until a recorded settlement (also on misses).
    Simultaneous settlements are netted. At time t, cap losses since ANY
    balance high in the preceding day, including all unresolved risk.
    """
    if mode not in ('base','guard','near','both','cap','cap50'):
        raise ValueError('mode')
    protect = mode in ('guard','both','cap50')
    ceiling = mode in ('cap','cap50')
    near = mode in ('near','both')
    pending = []
    booked = deque()
    reserved = 0
    out = dict(attempts=0, pending=0, open=0., stopped=0, distant=0, missing=0, thin=0, missed=0,
               points=[], reserved=0, signals=0)
    groups = defaultdict(lambda: [0., 0])
    realized = prev = 0
    peak = deque()
    peak.append((0,0))

    def advance(now):
        nonlocal realized, prev, reserved
        while pending and pending[0][0] < now:
            ts = pending[0][0]
            net = 0
            while pending and pending[0][0] == ts:
                _, _, amount, value = heappop(pending)
                reserved -= amount
                net += value
            realized += net
            if not protect:
                continue
            booked.append((ts, realized))
            while peak and peak[-1][1] <= realized:
                peak.pop()
            peak.append((ts, realized))
        if not protect:
            return
        boundary = now - DAY
        while booked and booked[0][0] < boundary:
            prev = booked.popleft()[1]
        while peak and peak[0][0] < boundary:
            peak.popleft()

    for i, (row, key) in enumerate(items):
        at = row['at']
        if at >= cutoff:
            break
        out['signals'] += 1
        advance(at)
        if near and row['leg'] in ('big','early'):
            gap = row.get('refGap')
            if gap is None or not math.isfinite(gap):
                out['missing'] += 1
                continue
            if gap * (1 - 2*row['side']) < -25:
                out['distant'] += 1
                continue
        executable = True
        if ceiling:
            placed, executable = at_signal_price(row)
            if not placed:
                out['thin'] += 1
                continue
        amount = budget(row,key)
        if protect:
            draw = max(prev,peak[0][1] if peak else prev) - realized
        if reserved + amount > (min(CAP - draw, DEPOSIT + realized) if protect else DEPOSIT + realized):
            out['stopped'] += 1
            continue
        out['attempts'] += 1
        reserved += amount
        tr = row.get(key) or {}
        fill = tr.get('fill')
        if not executable:
            if fill:
                out['missed'] += 1
            fill = None
        if fill and fill['cost']*1e6 > amount:
            raise ValueError('reserve_too_small')
        if fill and tr.get('prints') and at >= cutoff-480000:
            out.setdefault('_impact',[]).append((row,tr))
        ts = row.get('settledMs')
        if not (ts and at < ts < cutoff and row.get('payouts')):
            if fill:
                out['pending'] += 1
                out['open'] += fill['cost']
            continue
        net = 0.
        if fill:
            net = row['payouts'][row['side']]/1e6 * fill['qty'] - fill['cost']
            g = groups[row['start']]
            g[0] += net
            g[1] += 1
        # Round conservatively for loss limits, not for chart PnL.
        heappush(pending,(ts,i,amount,math.floor(net*1e6)))
    advance(cutoff)
    out['points'] = [[t+300,round(p,7),n] for t,(p,n) in sorted(groups.items())]
    out['reserved'] = reserved / 1e6
    return out

def derive(accounts, journals, cutoff):
    """Attach independent $4114 paper comparisons, never update source ledgers."""
    tabs = {}
    for name, items in journals.items():
        a = accounts[name]
        title = name+' · '
        versions = [('guard|', 'база', 'base'), ('guard|', '$50', 'guard')]
        if name in ('Replica','Replica Fast','Replica + Gravia','V3','V3 Fast','V3 + Gravia'):
            versions += [('near|', 'база', 'base'),('near|', 'порог', 'near'),
                         ('near|', 'порог + $50', 'both')]
        if name in ('V3','V3 Fast','V3 + Gravia'):
            versions += [('price|','база','base'), ('price|','цена','cap'),
                         ('price|','цена + $50','cap50')]
        ordered = _ordered(items)
        results = {}
        for group, label, mode in versions:
            if mode not in results:
                results[mode] = _simulate_sorted(ordered,mode,cutoff)
            tabs[group+title+label] = {**a,**results[mode], 'started':START*1000,
                                       'shadow':mode}
    return tabs
