"""Audit Pulse A1 predictions vs actual fills, misses and missing data, offline.
python -B entry_quality.py paper.gz [--split 2026-12-22] [--output audit.md]
Input: frozen JSON.gz {orders, outcomes, cut} or a local copy of pulse-ab/paper.sqlite.
"""
import argparse, datetime as dt, json, gzip, sqlite3, math
from contextlib import closing
from collections import defaultdict, Counter
from pathlib import Path
from statistics import fmean

MSK = dt.timezone(dt.timedelta(hours=3))
NAMES = ('fav','fav150','fav240','adaptive','adaptive150','adaptive240')

def load(path):
    if path.suffix == '.gz':
        with gzip.open(path) as file:
            data = json.load(file)
        return data['orders'], data['outcomes'], data['cut']
    with closing(sqlite3.connect(path.resolve(strict=True).as_uri()+'?mode=ro', uri=True)) as db:
        db.execute('BEGIN')
        cutoff = int(dt.datetime.now(MSK).timestamp()) // 300 * 300 - 300
        orders = [json.loads(v) for v, in db.execute('SELECT body FROM orders WHERE market<? ORDER BY id',(cutoff,))]
        outcomes = {str(m):json.loads(v) for m,v in db.execute('SELECT market,body FROM outcomes WHERE market<?',(cutoff,))}
        return orders, outcomes, cutoff

def classify(orders, outcomes, cutoff):
    seen = set()
    rows = []
    skipped = Counter()
    for o in orders:
        if o['model'] not in NAMES or o['market']>=cutoff:
            continue
        key = (o['model'],o['id'])
        if key in seen:
            raise ValueError(f'Duplicate {key}')
        seen.add(key)
        outcome = outcomes.get(str(o['market']))
        if not outcome or outcome.get('side') not in (0,1):
            skipped['unsettled'] += 1
            continue
        if outcome['condition'] != o['condition'] or o['side'] not in (0,1):
            raise ValueError(f'Mismatched outcome {key}')
        if o['release']-o['at'] != 175:
            skipped['other_delay'] += 1
            continue
        if not (0 <= o['q'] <= 1 and 0 < o['ask'] < 1 and o['qty'] >= 0):
            raise ValueError(f'Bad quote {key}')
        filled = o['qty'] > 0
        if filled != (o['ended']=='taken'):
            raise ValueError(f'Check partial fill {key}')
        if filled and not math.isclose(o['cost'],o['gross']+o['fees'],abs_tol=1e-6):
            raise ValueError(f'Cost mismatch {key}')
        status = 'fill' if filled else 'miss' if o['ended']=='miss' else 'unknown'
        rows.append((o, status, int(outcome['side']==o['side'])))
    return rows, skipped

def scores(group):
    # Repeated entries within one window are correlated. Never pool accounts.
    n = len(group)
    markets = len({o['market'] for o,_,_ in group})
    q = fmean(o['q'] for o,_,_ in group)
    hit = fmean(win for _,_,win in group)
    brier = fmean((o['q']-win)**2 for o,_,win in group)
    price = fmean(o['ask'] for o,_,_ in group)
    quote = fmean((o['ask']-win)**2 for o,_,win in group)
    qty = sum(o['qty'] for o,_,_ in group)
    cost = sum(o['cost'] for o,_,_ in group)
    pnl = sum(o['qty']*win-o['cost'] for o,_,win in group)
    return n,markets,q,hit,brier,price,quote,(cost/qty if qty else None),(pnl if qty else None)

def equal_weight(group):
    # Repeated orders in the same market count once in each diagnostic group.
    by_market = defaultdict(list)
    for o,_,win in group:
        by_market[o['market']].append((o['q'],win,(o['q']-win)**2,(o['ask']-win)**2))
    def avg(index):
        return fmean(fmean(row[index] for row in rows) for rows in by_market.values())
    return len(by_market),avg(0),avg(1),avg(2),avg(3)

def analyze(path, split):
    orders,outcomes,cut = load(path)
    rows, skipped = classify(orders,outcomes,cut)
    def stamp(ts):
        return dt.datetime.fromtimestamp(ts,MSK).strftime('%d.%m.%Y %H:%M')
    title = f'Рынки с {stamp(min(o["market"] for o,_,_ in rows))} до {stamp(cut)} МСК, правая граница исключена.'
    text = ['# Pulse · Проверка качества входов A1', '', title,
        f'Задержка 175 мс. Исключено из-за иной задержки {skipped["other_delay"]}, без результата {skipped["unsettled"]}.',
        'Прогноз относится к купленной стороне. Brier — средний квадрат ошибки, меньше лучше. Для сравнения взята цена продажи из стакана в момент решения (ask), с учётом спреда. Это не середина стакана.',
        '«Промах» — нет исполнения в проверенном стакане. «Нет данных» — в том числе таймауты. Их исход известен, возможность исполнения неизвестна. Прибыль этим группам не приписывается.',
        'Каждая строка описывает отдельный счёт. Средние даны по заявкам. Себестоимость одной доли взвешена по объёму, комиссия уже включена. Повторы внутри одного рынка зависимы.','']
    for heading,after in [(f'До {stamp(split)}',False),(f'С {stamp(split)}',True)]:
        text += ['## '+heading+' МСК','',
            '| Модель | Статус | Заявки | Рынки | Прогноз | Выиграли | Brier | Ask | Brier ask | Себест. | PnL, $ |',
            '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|']
        groups = defaultdict(list)
        for o,status,win in rows:
            if (o['market']>=split)==after:
                groups[o['model'],status].append((o,status,win))
        for name in NAMES:
            for status,desc in [('fill','Исполнено'),('miss','Промах'),('unknown','Нет данных')]:
                group = groups[name,status]
                if not group:continue
                n,m,q,h,b,p,base,cost,pnl = scores(group)
                tail = '— | —' if cost is None else f'{cost:.1%} | {pnl:+.2f}'
                text.append(f'| {name} | {desc} | {n} | {m} | {q:.1%} | {h:.1%} | {b:.4f} | {p:.1%} | {base:.4f} | {tail} |')
        text.extend(['','### Один голос на рынок','',
            'Берём только исполненные заявки. Сначала усредняем оценки внутри рынка, потом между рынками. Так серия покупок в одном окне не получает повышенный вес.','',
            '| Модель | Рынки | Прогноз | Выиграли | Brier | Brier ask |',
            '|---|---:|---:|---:|---:|---:|'])
        for name in NAMES:
            if groups[name,'fill']:
                m,q,h,b,r = equal_weight(groups[name,'fill'])
                text.append(f'| {name} | {m} | {q:.1%} | {h:.1%} | {b:.4f} | {r:.4f} |')
        text.append('')
    return '\n'.join(text)

if __name__ == '__main__':
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument('input',type=Path)
    args.add_argument('--split',default='2026-12-22',type=dt.date.fromisoformat)
    args.add_argument('--output',type=Path)
    a = args.parse_args()
    report = analyze(a.input, int(dt.datetime.combine(a.split,dt.time(),tzinfo=MSK).timestamp()))
    if a.output:
        if a.output.suffix != '.md':raise ValueError('Specify a Markdown report')
        a.output.write_text(report,encoding='utf-8')
    else:
        print(report)