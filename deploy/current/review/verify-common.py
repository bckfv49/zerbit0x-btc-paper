"""Read-only signal, execution and settlement comparison across 11 pairs."""
import argparse
import collections
import json
from pathlib import Path
import sqlite3
import time

ROUTES = {
    'replica': 'replica', 'fast-replica': 'replicaFast', 'gravia-replica': 'replicaGravia',
    'latency-v3': 'v3', 'fast-v3': 'v3Fast', 'gravia-v3': 'v3Gravia'
}
LATE = {'base': 'lateControl', 'plain5': 'late5', 'plain6': 'late6',
        'gravia5': 'lateGravia5', 'gravia6': 'lateGravia6'}
SERVICES = ['competition', *ROUTES, 'late']
SCENARIOS = ['control', 'queue', 'half', 'thin', 'slowHalf']


def ledger(folder):
    db = sqlite3.connect((folder/'paper.sqlite').resolve().as_uri()+'?mode=ro', uri=True)
    try:
        db.execute('BEGIN')
        meta = json.loads(db.execute('select data from meta where id=1').fetchone()[0])
        rows = {key: json.loads(data) for key, data in db.execute('select id,data from samples')}
        return meta, rows
    finally:
        db.close()


def check(condition, message):
    if not condition:
        raise ValueError(message)


def postings(service, rows):
    # Recompute available cash independently from the old entries and payouts.
    keys = [*ROUTES.values(), *LATE.values()]
    if service == 'competition':
        balance = {(m, k):4114.0 for m in keys for k in SCENARIOS}
    else:
        balance = {m:4114.0 for m in (LATE.values() if service=='late' else [ROUTES[service]])}
    for r in rows:
        if service=='competition':
            fields = [((m, k), k) for m in r['accounts'] for k in SCENARIOS]
        elif service=='late':
            fields = [(m, k if r['leg']=='late' else 'trade') for k, m in LATE.items()]
        else:
            fields = [(ROUTES[service], '175' if 'v3' in service else 'trade')]
        for account, column in fields:
            wallet = '/'.join(account) if service=='competition' else account
            if wallet in r.get('cashSkips',[]):continue
            fill = (r.get(column) or {}).get('fill')
            if fill:
                balance[account] -= fill['cost']
                if r.get('payouts'):
                    balance[account] += fill['qty'] * r['payouts'][r['side']] / 1e6
    return balance


def run(root, before=None):
    expected, actual = {}, {}
    verified_cash = 0
    source = {}
    preserved = 0
    lagging = []
    scenarios = collections.Counter()
    for name in SERVICES:
        path = root/('zerbit-'+name)
        meta, rows = ledger(path)
        check(meta.get('paper'), 'wrong ledger '+name)
        common = meta.get('common')
        check(common, 'no shared data '+name)
        if name == 'competition':
            start = common['start']
            paid = common['paid']
            opening = common['cash']
        check(common['start'] == start, 'different starting market '+name)
        if before:
            old, original = ledger(before/path.name)
            check(meta['started'] == old['started'], 'start changed '+name)
            for k, r in original.items():
                if not r.get('payouts') and r['condition'] in paid:
                    r.update(paid[r['condition']])
                # A pre-switch control may have no ordinary position in the same market.
                if name=='competition' and not r.get('payouts') and rows.get(k,{}).get('payouts'):
                    new = rows[k]
                    check(sum(new['payouts'])==1_000_000 and new['settledMs'] >= start*1000,
                          'bad old settlement '+k)
                    r.update(payouts=new['payouts'],settledMs=new['settledMs'])
                check(r == rows.get(k), 'history changed '+name+' '+k)
                preserved += 1
            check(len(original) == sum(r['start'] < start for r in rows.values()), 'extra historical records '+name)
            target = postings(name, original.values())
            actual_cash = postings(name, (r for r in rows.values() if r['start'] < start))
            for account, amount in target.items():
                check(abs(amount-actual_cash[account]) < 1e-6, 'changed cash '+str(account))
                if name!='competition':
                    check(abs(amount-opening[account]) < 1e-6, 'incorrect opening '+account)
                verified_cash += 1
        st = json.loads((path/'status.json').read_text())
        if (time.time()-st['time']/1000>25 or st.get('common',{}).get('start')!=start
                or name!='competition' and st.get('transport')!='shared'):
            lagging.append(name)
        for row in rows.values():
            if row['start'] < start:
                continue
            common_id = row['commonId']
            header = tuple(row.get(k) for k in ('at','start','sec','condition','side','leg','spotLag',
                                                 'move','tradeId','nex','payouts','settledMs'))
            if name=='competition':
                source[common_id] = row
                for key in SCENARIOS:
                    check(key in row and not row[key].get('resting'), 'waiting on execution '+common_id)
                    scenarios[key]+=int(bool(row[key].get('fill')))
                for model in row['accounts']:
                    key = (model,common_id)
                    check(key not in expected, 'duplicate signal '+common_id)
                    expected[key] = (header,{'reason':'cash'} if model in row.get('cashSkips',[]) else row['control'])
            else:
                if name=='late':
                    targets = {model:key for key,model in LATE.items() if key in row} if row['leg']=='late' else {
                        model:'trade' for model in LATE.values()}
                else:
                    targets={ROUTES[name]:'175' if 'v3' in name else 'trade'}
                for model, col in targets.items():
                    sid = row['signal'+col[-1]] if name=='late' and col!='trade' else common_id
                    key = (model,sid)
                    check(key not in actual, 'duplicate in '+name)
                    actual[key] = (header,{'reason':'cash'} if model in row.get('cashSkips',[]) else row.get(col))
    diff = {k for k in expected.keys() | actual.keys() if expected.get(k)!=actual.get(k)}
    if before:
        check(verified_cash==66, 'missing balances')
    check(not lagging, 'stale readers '+str(lagging))
    check(not diff, f'{len(diff)} differences, e.g. {sorted(diff)[:3]}')
    print('start',start,'preserved',preserved,'wallets verified',verified_cash,'source decisions',len(source),'paired records',len(expected))
    for model in [*ROUTES.values(),*LATE.values()]:
        items = [(source[sid],tr) for (m,sid),(_,tr) in actual.items() if m==model]
        fills = [(r,t['fill']) for r,t in items if t.get('fill')]
        resolved = [(r,f) for r,f in fills if 'payouts' in r]
        pnl = sum(f['qty']*r['payouts'][r['side']]/1e6-f['cost'] for r,f in resolved)
        print(model,'signals',len(items),'fills',len(fills),'settled',len(resolved),'net',round(pnl,5))
    print('source fills by scenario',dict(scenarios),'discrepancies',len(diff))


if __name__ == '__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--state',type=Path,default=Path('/var/lib'))
    parser.add_argument('--before',type=Path)
    args=parser.parse_args()
    for attempt in range(6):
        try:
            run(args.state,args.before)
            break
        except (ValueError,KeyError,FileNotFoundError):
            if attempt==5:
                raise
            time.sleep(2)
