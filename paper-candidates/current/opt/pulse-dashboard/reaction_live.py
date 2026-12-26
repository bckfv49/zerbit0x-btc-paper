"""Read the three new accounts. Hold both sides to their last shared closing."""
from pathlib import Path
import math
import json
import time

from minute import validate

MODELS = {'v3': 'V3', 'v3Fast': 'V3 Fast', 'v3Gravia': 'V3 + Gravia'}


def divergence(points, reference, start, ignore):
    actual = {t: (p, n) for t, p, n in points}
    ref = {t: (p, n) for t, p, n in reference if t > start}
    for t in sorted((actual.keys() | ref.keys()) - ignore):
        if (t not in actual or t not in ref or actual[t][1] != ref[t][1]
                or abs(actual[t][0] - ref[t][0]) > 1e-5):
            return t - 300
    return None


def read_live(accounts, pending, unfunded, state=Path('/var/lib'), *, clock=time.time):
    now = int(clock())
    end = now // 300 * 300
    start = None
    extra, missing, waiting = {}, [], []
    for model, name in MODELS.items():
        try:
            item = json.loads((state / ('pulse-reaction-' + model) / 'status.json').read_bytes())
            s = validate(item, model, name)
            skips = item['skips']
            if (start not in (None, s) or set(skips) != {'absent','blocked','cash','insufficient'}
                    or any(type(v) is not int or v < 0 for v in skips.values())
                    or not all(math.isfinite(item[k]) for k in ('balance','open','available'))):
                raise ValueError('incompatible account')
            base = accounts[name]
            item['connected'] = bool(item['connected'] and all(
                -2500 <= now*1000 - tick < 45000
                for tick in (item['now'], item['time'], base['time'])))
            item['gaps'] = [[max(s,l), h, why] for l,h,why in base.get('gaps',[]) if h > s]
            # Both readers see the same executions. Avoid briefly comparing a
            # settled market on one side with a still pending one on the other.
            bound = end
            if pending.get(name, -1) >= s:
                bound = min(bound, pending[name])
            ref = accounts.get('reaction|' + name + ' · фильтр')
            if ref and not skips['cash'] and not ref.get('stopped'):
                cutoff = divergence(item['points'], ref['points'], s, unfunded.get(name,set()))
                if cutoff is not None:
                    bound = min(bound, cutoff)
                    waiting.append(name)
            item['filtered'] = item['blocked'] - skips['cash']
            extra['rx|' + name] = item
            start = s
            end = bound
        except (OSError, KeyError, TypeError, ValueError, OverflowError):
            missing.append(name)
    return extra, dict(start=start, through=end, missing=missing, waiting=waiting)

