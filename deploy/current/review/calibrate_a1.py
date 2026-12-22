"""Pulse A1. Historical diagnostic only. Fit once before local midnight.
One logit intercept per account on known fills. Evaluate every later fill
without changing selection, prices or sizes. Never read a future outcome at fit.
"""
import argparse, datetime as dt, math
from collections import defaultdict
from pathlib import Path
from statistics import fmean
from entry_quality import MSK, NAMES, classify, equal_weight, load


def adjust(q, shift):
    odds = q * math.exp(shift)
    return odds / (1 - q + odds)


def fit(rows, outcomes, cutoff_ms, minimum=30):
    groups = defaultdict(list)
    for o, status, win in rows:
        result = outcomes[str(o['market'])]
        if (status == 'fill' and o['market']*1000 < cutoff_ms and
                0 < o['observed'] < cutoff_ms and o['observed'] <= result['ms'] < cutoff_ms):
            groups[o['market']].append((o['q'],win))
    if len(groups) < minimum:
        return len(groups), None
    lo, hi = -10., 10.
    for _ in range(50):
        mid = (lo + hi) / 2
        residual = fmean(fmean(adjust(q,mid)-win for q,win in group) for group in groups.values())
        if residual > 0:
            hi = mid
        else:
            lo = mid
    return len(groups), (lo+hi)/2


def report(path, split):
    orders, outcomes, cut = load(path)
    rows, skipped = classify(orders,outcomes,cut)
    text = ['# Перенос поправки на следующий отрезок', '',
        'Отдельно для каждого счёта подбираем одну поправку к логарифму шансов по исполненным заявкам. У каждого рынка одинаковый вес. Нужны хотя бы 30 рынков с подтверждением до границы.',
        'На более поздних исполнениях сравниваем среднеквадратичную ошибку вероятности. Меньшее значение лучше. Никаких изменений сделок или подбора порога по результату.',
        f'Граница в МСК {dt.datetime.fromtimestamp(split,MSK):%d.%m.%Y %H:%M}. Рынки до {dt.datetime.fromtimestamp(cut,MSK):%d.%m.%Y %H:%M} исключительно. Это дополнительная разведочная проверка после просмотра сводки, нужна ещё одна независимая дата.',
        '', '| Счёт | Рынков до | Поправка | Рынков после | Прогноз | Исправленный | Факт | Ошибка до | После |',
        '|---|---:|---:|---:|---:|---:|---:|---:|---:|']
    for name in NAMES:
        subset = [r for r in rows if r[0]['model']==name]
        n,shift = fit(subset,outcomes,split*1000)
        check = [r for r in subset if r[1]=='fill' and r[0]['market']>=split]
        if shift is None or not check:
            text.append(f'| {name} | {n} | — | {len({o["market"] for o,_,_ in check})} | — | — | — | — | — |')
            continue
        m,q,hit,b,_ = equal_weight(check)
        alt = [(dict(o,q=adjust(o['q'],shift)),s,x) for o,s,x in check]
        _,a,_,ab,_ = equal_weight(alt)
        text.append(f'| {name} | {n} | {shift:+.3f} | {m} | {q:.1%} | {a:.1%} | {hit:.1%} | {b:.5f} | {ab:.5f} |')
    return '\n'.join(text)+'\n'


if __name__ == '__main__':
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument('input',type=Path)
    args.add_argument('--split',default='2026-12-22',type=dt.date.fromisoformat)
    args.add_argument('--output',type=Path)
    a = args.parse_args()
    msg = report(a.input,int(dt.datetime.combine(a.split,dt.time(),tzinfo=MSK).timestamp()))
    if a.output:
        if a.output.suffix != '.md':
            raise ValueError('Specify a Markdown report')
        a.output.write_text(msg,encoding='utf-8')
    else:
        print(msg)