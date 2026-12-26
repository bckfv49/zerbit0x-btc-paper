"""Offline BTC 5m filters on frozen paper decisions. Python >= 3.9, stdlib only."""

import gzip
import hashlib
import json
import math
from collections import Counter, defaultdict, deque
from dataclasses import dataclass, replace
from datetime import datetime, timedelta, timezone
from pathlib import Path
from statistics import NormalDist
from typing import Optional

A1 = ("fav", "fav150", "fav240", "adaptive", "adaptive150", "adaptive240")
V3 = ("v3", "v3Fast", "v3Gravia")
CORE = V3 + ("replica", "replicaFast", "replicaGravia")
MSK = timezone(timedelta(hours=3))
A1_START = 1797793800
CORE_START = 1797865200
SPLIT = 1797886800
INITIAL = 4114
EPS = 1e-7
ARCHIVE = Path(__file__).resolve().parents[3] / "paper.gz"
FROZEN = "af3159a726797e19b809a2232ff6972db28bda6afb1bab6a2243e7e5878be0a6"


def check(ok, what):
    if not ok:
        raise ValueError(what)


@dataclass(frozen=True)
class Fill:
    qty: float
    gross: float
    fee: float
    cost: float


@dataclass(frozen=True)
class Ticket:
    model: str
    market: int
    at: int
    side: int
    observed: int
    settled: int
    payout: float
    size: tuple
    # None = known non-fill or missing evidence, distinguished by status
    fill: Optional[Fill] = None
    status: str = "unknown"
    short: Optional[Fill] = None
    short_status: str = "unknown"
    short_observed: int = 0
    gap_ok: bool = False
    normal_ok: bool = False
    student_ok: bool = False

    @property
    def pnl(self):
        return self.fill.qty * self.payout - self.fill.cost if self.fill else 0.0


def fok(offers, order, ceiling, rate, minimum):
    """Independently consume the saved asks to the limit. No partial or passive fills."""
    in_shares = "shares" in order
    left = order["shares" if in_shares else "dollars"]
    gross = qty = fee = prev = 0.0
    for px, volume in offers:
        check(0 < px < 1 and px >= prev and volume >= 0, "invalid ladder")
        if px > ceiling + 1e-8:
            break
        prev = px
        n = min(volume, left if in_shares else left / px)
        left -= n if in_shares else n * px
        qty += n
        gross += n * px
        fee += n * rate * px * (1 - px)
        if left <= 1e-8:
            break
    if left > EPS or qty + 1e-8 < minimum:
        return None
    fee = math.floor(fee * 1e5 + 0.5) / 1e5
    return Fill(qty, gross, fee, gross + fee)


def recorded(fill, order, cap, rate, minimum):
    f = Fill(*(fill[k] for k in ("qty", "gross", "fee", "cost")))
    check(f.qty + 1e-8 >= minimum > 0 and 0 < f.gross <= cap * f.qty + EPS,
          "quantity or limit violation")
    key = "dollars" if "dollars" in order else "shares"
    check(abs((f.gross if key == "dollars" else f.qty) - order[key]) <= EPS,
          "partial fill in FOK account")
    check(abs(f.cost - f.gross - f.fee) < EPS, "fee mismatch")
    # Multiple execution prices may be absent from the archive. Bound the exact
    # sum of fees by the limit and the average price, allowing 5-digit rounding.
    check(rate * f.gross * (1 - cap) - 5.1e-6 <= f.fee <=
          rate * f.gross * (1 - f.gross / f.qty) + 5.1e-6, "fee outside bounds")
    return f


def student5(z):
    """CDF of a Student t(5) scaled to variance one."""
    a = math.atan(z / math.sqrt(3))
    return 0.5 + (a + 2 * math.sin(2*a) / 3 + math.sin(4*a) / 12) / math.pi


def logit(p):
    p = max(1e-8, min(1 - 1e-8, p))
    return math.log(p / (1 - p))


def repriced(q, p_up, side, left):
    check(0 < p_up < 1 and 0 < q < 1, "cannot recover an unbounded normal quantile")
    alt = student5(NormalDist().inv_cdf(p_up))
    weight = 0.5 * min(1, left / 60)
    # q is already on the purchased side. Only replace the model component.
    change = (1 - 2*side) * (1 - weight) * (logit(alt) - logit(p_up))
    return 1 / (1 + math.exp(-logit(q) - change))


def a1_gates(row):
    snap = row["snapshot"]
    side = row["side"]
    gap_ok = snap["exact"] is True and (snap["avg"] - snap["K"]) * (1 - 2*side) >= 15
    left = row["market"] + 300 - row["at"] / 1000
    strict = row["model"].endswith(("150", "240"))
    floor = 0.05 if strict and left > 60 else 0.03
    cap = row["order"]["maxPrice"]
    threshold = cap + row["rate"] * cap * (1 - cap) + floor - 1e-10
    q5 = repriced(row["q"], snap["p"], side, left)
    return gap_ok, row["q"] >= threshold, q5 >= threshold


def verify_timing(row, market, settled):
    check(market % 300 == 0 and market * 1000 <= row["at"] < (market + 300) * 1000
          <= settled and row["side"] in (0, 1), "bad signal or settlement time")


def a1_ticket(o, result):
    start, at, side = o["market"], o["at"], o["side"]
    verify_timing(o, start, result["ms"])
    check(o["condition"] == result["condition"] and result["side"] in (0, 1),
          "outcome mismatch")
    check(o["release"] == at + 175 and not o["prints"] and
          not o.get("live") and not o.get("waiting"), "unexpected execution path")
    f = None
    status = "unknown"
    if o["qty"] > 0:
        check(o["ended"] == "taken" and abs(o["taken"] - o["qty"]) < EPS,
              "unproven taker fill")
        f = recorded(dict(o, fee=o["fees"]), o["order"], o["order"]["maxPrice"],
                     o["rate"], o["min"])
        status = "fill"
    elif o["ended"] == "miss":
        status = "miss"
    if status != "unknown":
        check(0 <= o["observed"] - o["release"] <= 500 and 0 <= o["age"] <= 175,
              "unverified A1 timestamp")
    gap, normal, student = a1_gates(o)
    return Ticket(o["model"], start, at, side, o.get("observed", 0), result["ms"],
                  int(side == result["side"]), ("dollars", int(o["order"]["dollars"] // 5)),
                  f, status, gap_ok=gap, normal_ok=normal, student_ok=student)


def core_execution(j, event, delay):
    if not event:
        return None, "unknown"
    recorded_hit = event.get("fill")
    if not recorded_hit and event.get("reason") != "cap_or_depth":
        return None, "unknown"
    # delivery.mjs may commit a verified backup after the primary times out.
    # In that case observedAt is the commit, not the original proof timestamp.
    elapsed = event["observedAt"] - event["at"]
    check(event["at"] == j["at"] + delay and event["ms"] == delay and
          elapsed >= 0 and (delay == 175 or elapsed <= 500) and 0 <= event["age"] <= delay,
          "unverified timing")
    check(not event.get("resting") and not (recorded_hit and event.get("reason")),
          "unexpected fill state")
    if not recorded_hit:
        return None, "miss"
    return recorded(recorded_hit, j["order"], j["entryRisk"]["ceiling"],
                    j["rate"], j["min"]), "fill"


def core_ticket(j):
    verify_timing(j, j["start"], j["settledMs"])
    check(len(j["payouts"]) == 2 and min(j["payouts"]) >= 0 and sum(j["payouts"]) == 10**6,
          "invalid payout")
    cap = j["entryRisk"]["ceiling"]
    check(cap == j["initial"][0][0] <= j["order"]["maxPrice"] + EPS and
          fok(j["initial"], j["order"], cap, j["rate"], j["min"]),
          "order could not have been placed")
    control = j["control"]
    check(control["at"] == j["at"] + 175 and control["ms"] == 175, "wrong control")
    f, status = core_execution(j, control, 175)
    depth = j["actual"]
    check(depth["valid"] == (status != "unknown"), "control evidence mismatch")
    if depth["valid"]:
        check(all(depth[k] == control[k] for k in ("at", "observedAt", "seq", "age")),
              "depth evidence from another event")
        rebuilt = fok(depth["offers"], j["order"], cap, j["rate"], j["min"])
        check(bool(rebuilt) == bool(f), "control not reproduced")
        if f:
            check(all(abs(getattr(f, k) - getattr(rebuilt, k)) < EPS
                      for k in ("qty", "gross", "fee", "cost")), "execution mismatch")
    probe = j.get("probes", {}).get("125") if j["model"] in V3 else None
    short, short_status = core_execution(j, probe, 125)
    units = "dollars" if "dollars" in j["order"] else "shares"
    return Ticket(j["model"], j["start"], j["at"], j["side"], control.get("observedAt", 0),
                  j["settledMs"], j["payouts"][j["side"]] / 10**6,
                  (units, j["order"][units]), f, status, short, short_status,
                  (probe or {}).get("observedAt", 0))


def load(path=ARCHIVE):
    raw = Path(path).read_bytes()
    signature = hashlib.sha256(raw).hexdigest()
    data = json.loads(gzip.decompress(raw))
    accounts = {m: [] for m in A1 + CORE}
    excluded = Counter()
    for o in data["orders"]:
        if o["model"] not in A1 or not A1_START <= o["market"] < data["cut"]:
            continue
        outcome = data["outcomes"].get(str(o["market"]))
        if not outcome or "ms" not in outcome:
            check(not o["qty"], "missing settlement for an A1 fill")
            excluded["empty_a1"] += 1
            continue
        accounts[o["model"]].append(a1_ticket(o, outcome))
    for j in data["signals"]:
        if j["model"] not in CORE or not CORE_START <= j["start"] < data["cut"]:
            continue
        gate = j.get("entryRisk") or {}
        if gate.get("version") != "entry-21.1":
            excluded["version"] += 1
        elif gate.get("reason"):
            excluded["veto"] += 1
        elif j["model"] in j.get("cashSkips", []):
            excluded["cash"] += 1
        else:
            accounts[j["model"]].append(core_ticket(j))
    payouts = {}
    for model, rows in accounts.items():
        rows.sort(key=lambda t: t.at)
        check(len({t.at for t in rows}) == len(rows), f"ambiguous decisions for {model}")
        for t in rows:
            up = t.payout if t.side == 0 else 1 - t.payout
            check(abs(payouts.setdefault(t.market, up) - up) < EPS, "conflicting payouts")
    return accounts, data["cut"], signature, excluded


def market_totals(rows):
    totals = defaultdict(lambda: [0.0, 0.0])
    for t in rows:
        if t.fill:
            z = totals[t.settled, t.market]
            z[0] += t.pnl
            z[1] += t.fill.cost
    return dict(sorted(totals.items()))


def one_side(rows):
    # A decision already in flight cannot be recalled. Ties are treated as unknown.
    first = {}
    for t in sorted((t for t in rows if t.fill), key=lambda t: (t.observed, t.at)):
        first.setdefault(t.market, (t.observed, t.side))
    for t in rows:
        known, side = first.get(t.market, (math.inf, None))
        if known >= t.at or t.side == side:
            yield t


def breaker(rows, length=12):
    closed = iter(market_totals(rows).items())
    point = next(closed, None)
    history = deque(maxlen=length)
    for t in rows:
        # Only the unmodified control stream can reopen the gate.
        while point and point[0][0] < t.at:
            pnl, paid = point[1]
            history.append(pnl / paid)
            point = next(closed, None)
        if len(history) < length or math.fsum(history) >= 0:
            yield t


def filters(model, rows):
    variants = {"control": rows, "one_side": list(one_side(rows)), "breaker": list(breaker(rows))}
    if model in A1:
        variants.update(gap15=[t for t in rows if t.gap_ok],
                        normal=[t for t in rows if t.normal_ok],
                        student5=[t for t in rows if t.student_ok])
    return variants


def paired(rows):
    return [t for t in rows if t.status != "unknown" and t.short_status != "unknown"]


def latency_scenarios(rows):
    pairs = paired(rows)
    return {
        "175": pairs,
        "125": [replace(t, fill=t.short, status=t.short_status, observed=t.short_observed)
                for t in pairs],
        # Retrospective depth persistence diagnostic only. Never send or resize
        # an order based on whether either future snapshot will confirm it.
        "both": [t for t in pairs if t.short and t.fill],
    }


def period(rows, start, end):
    return [t for t in rows if start <= t.market < end]


def date(start):
    return datetime.fromtimestamp(start, MSK)
