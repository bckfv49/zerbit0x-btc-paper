"""Build a reproducible Russian Markdown summary from a local paper snapshot."""

import argparse
import random
from collections import Counter, defaultdict
from dataclasses import dataclass
from pathlib import Path
from statistics import median

from replay import (A1, A1_START, ARCHIVE, CORE, CORE_START, EPS, FROZEN, INITIAL, SPLIT,
                    V3, check, date, filters, latency_scenarios, load, market_totals, period)

DRAWS = 2000
SEED = 22122026


@dataclass(frozen=True)
class Stats:
    markets: int
    trades: int
    pnl: float
    dd: float
    paid: float
    fees: float
    no_best: float

    def compact(self):
        return f"{self.markets} / {self.trades} / {self.pnl:+.2f} / {self.dd:.2f}"


def stats(rows):
    by_market = market_totals(rows)
    pnl = high = dd = 0.0
    for value, _ in by_market.values():
        pnl += value
        high = max(high, pnl)
        dd = max(dd, high - pnl)
    hits = [t.fill for t in rows if t.fill]
    best = max((x[0] for x in by_market.values()), default=0.0)
    return Stats(len(by_market), len(hits), pnl, dd, sum(f.cost for f in hits),
                 sum(f.fee for f in hits), pnl - max(best, 0.0))


def robust_delta(control, variant):
    base = market_totals(control)
    test = market_totals(variant)
    delta = [test.get(k, (0,))[0] - base.get(k, (0,))[0] for k in set(base) | set(test)]
    return sum(delta) - max([0.0] + delta)


def random_thinning(control, variant, draws=DRAWS):
    """Match retained fill counts within Moscow day and submitted size stratum."""
    def key(t):
        return date(t.market).date(), t.size

    want = Counter(key(t) for t in variant if t.fill)
    pools = defaultdict(list)
    for t in control:
        if t.fill:
            pools[key(t)].append(t.pnl)
    groups = [(pools[k], n) for k, n in sorted(want.items())]
    rng = random.Random(SEED)
    values = [sum(sum(rng.sample(pool, n)) for pool, n in groups) for _ in range(draws)]
    actual = stats(variant).pnl
    return median(values), sum(v >= actual - EPS for v in values) / draws


def build(accounts, cut, signature, excluded):
    lines = []
    put = lines.append

    def table(labels):
        put("\n| " + " | ".join(labels) + " |")
        put("|" + "|".join(["---"] + ["---:"] * (len(labels) - 1)) + "|")

    def row(*values):
        put("| " + " | ".join(map(str, values)) + " |")

    def stamp(t):
        return date(t).strftime("%d.%m.%Y %H:%M")

    def triplet(rows):
        return [stats(w).compact() for w in (rows, period(rows, 0, SPLIT), period(rows, SPLIT, cut))]

    plans = {m: filters(m, rows) for m, rows in accounts.items()}
    paired = {m: latency_scenarios(accounts[m]) for m in V3}
    put("# Pulse · проверка фильтров на виртуальных сделках BTC 5m\n")
    put(f"МСК, по началу рынка. A1 с {stamp(A1_START)}, основные модели с {stamp(CORE_START)}. "
        f"Граница проверки {stamp(SPLIT)}, конец {stamp(cut)} не включён. "
        "Это два отрезка одной истории. Вторая часть ограничена неполным днём. "
        "Данные уже существовали при выборе гипотез, будущей проверки ещё нет.\n")
    if signature == FROZEN:
        put("**Решение по этому срезу — оставить контроль.** Сокращение задержки до 125 мс "
            "снизило результат у всех трёх V3. Двойное подтверждение убрало только одну "
            "прибыльную сделку V3 (+3,10 $, рынок 22.12 01:40). Правило одной стороны улучшило "
            "V3 Gravia на 10,31 $ за счёт двух исключённых убытков. Пауза улучшила Replica "
            "только на втором отрезке, оставив 5 из 24 сделок. В Replica Fast эффект обратный. "
            "На Fav даже после паузы убыток составил 1175,63 $. Порог TWAP дал смешанные результаты. "
            "Замена хвоста на t5 при прежних лимитах сохранила все 2370 решений A1.\n")
    put("## Что вошло в сравнение\n")
    put(f"Каждый счёт рассматривается отдельно с начальной суммой {INITIAL} $. "
        "По основной группе отобраны сигналы entry-21.1 без отказа. "
        f"Исключены по версии {excluded['version']}, по решению фильтра {excluded['veto']}, "
        f"по нехватке средств {excluded['cash']}. A1 без исхода и без покупок — {excluded['empty_a1']}. "
        "Заявки и размеры взяты из журнала. Освободившиеся деньги и места для заявок не используются повторно. "
        "Виртуальные счета могут повторять сделки друг друга, складывать их результаты нельзя.")
    table(["Счёт", "Заявки", "Исполнены", "Цена/объём не подошли", "Нет подтверждения",
           "Затраты с комиссией, $", "Из них комиссия, $"])
    for model, rows in accounts.items():
        s = stats(rows)
        counts = Counter(t.status for t in rows)
        row(model, len(rows), s.trades, counts["miss"], counts["unknown"],
            f"{s.paid:.2f}", f"{s.fees:.2f}")
    main = [t for m in CORE for t in accounts[m]]
    delayed = [t for t in main if t.status != "unknown" and t.observed > t.at + 675]
    put(f"\nОсновная группа — {sum(t.status != 'unknown' for t in main)} подтверждённых "
        "снимков на +175 мс. По уровням продажи перепроверены лимит, объём, минимальное "
        "количество и комиссия. Результаты совпали с журналом. "
        f"У {len(delayed)} подтверждённых записей отметка получения позже цели более чем на 500 мс "
        f"(исполнений {sum(bool(t.fill) for t in delayed)}). Возможен резервный канал, "
        "время его исходного подтверждения в выгрузке отсутствует. "
        "Для A1 и +125 мс полных уровней нет. Проверены сохранённые объёмы, средняя цена, "
        "границы комиссии и равенство полной стоимости сумме покупки и комиссии. "
        "Все заявки требуют немедленного исполнения целиком, частичных покупок и ожидания в очереди нет. "
        "Стакан учтён для каждого сигнала независимо, его истощение чужими заявками не моделируется.\n")
    put("## Задержка и сохранение объёма V3\n")
    put("В пару попадают только сигналы, у которых оба снимка подтверждают покупку или отказ "
        "из-за цены и объёма. Таймауты и неподтверждённые стаканы исключены. Последняя колонка "
        "показывает, в скольких парах ответ на пробу +125 мс пришёл в момент +175 мс или позже.")
    table(["Счёт", "Пар", "Исключено", "Обе исполнились", "Только 125", "Только 175",
           "Обе не прошли", "Ответ ≥175"])
    for m, plan in paired.items():
        pairs = plan["175"]
        counts = Counter((bool(t.short), bool(t.fill)) for t in pairs)
        row(m, len(pairs), len(accounts[m]) - len(pairs), counts[True, True], counts[True, False],
            counts[False, True], counts[False, False], sum(t.short_observed >= t.at + 175 for t in pairs))
    put("\n**Как читать таблицы ниже.** В каждой ячейке подряд указаны число рынков с покупкой, "
        "число исполненных заявок, чистый результат в долларах и максимальная просадка в долларах. "
        "Прибыль равна выплате за количество купленных долей за вычетом полной стоимости. "
        "Просадка считается от максимума реализованного результата, начиная с нуля, "
        "по рынкам в порядке подтверждения исходов. Для отдельных отрезков максимум берётся заново. "
        "Открытый риск внутри рынка в просадку не входит.\n")
    put("Варианты 175 и 125 используют соответствующее время прихода и сохранённые цены. "
        "Вариант «оба» требует полного объёма по исходному лимиту в обеих точках, деньги и цена взяты "
        "на +175 мс. Это ретроспективная проверка устойчивости объёма. Она не доказывает непрерывную "
        "доступность между снимками. Использование будущих подтверждений для решения о входе исключено.")
    table(["Счёт · мс", "Весь период", "До границы", "С границы"])
    for m, plan in paired.items():
        for label, rows in plan.items():
            row(m + " · " + ("оба" if label == "both" else label), *triplet(rows))
    put("\n## Фильтры на тех же заявках с задержкой 175 мс\n")
    put("- **Одна сторона** разрешает после первого известного исполнения на этом рынке только "
        "повторные покупки той же стороны. Время определяется по фактическому получению подтверждения.")
    put("- **Пауза** срабатывает после 12 закрытых рынков с покупками при отрицательной средней "
        "доходности. Каждому рынку соответствует одно значение прибыли, делённой на затраты с комиссией. "
        "Используются только исходы контроля, полученные строго раньше сигнала. Окно контроля продолжает "
        "двигаться во время паузы и сохраняется при переходе через полночь.")
    put("- **TWAP** требует точного ориентира и разницы между прогнозом средней цены и ориентиром "
        "от 15 $ в сторону покупки.")
    put("- **t5** заменяет нормальное распределение в модели на распределение Стьюдента с пятью "
        "степенями свободы и единичной дисперсией. Исходная вероятность переводится в нормальный "
        "квантиль. В логарифме шансов покупки меняется только вклад модели с учётом стороны. "
        "Вес стакана равен половине доли оставшейся минуты, максимум 0,5. На предельной цене "
        "после комиссии требуется запас 3 цента, для окон 150 и 240 при остатке свыше минуты — 5 центов. "
        "Нормальное распределение проверено тем же правилом. Новые сделки не генерируются.")
    labels = {"control": "контроль", "one_side": "одна сторона", "breaker": "пауза",
              "gap15": "TWAP", "normal": "норма", "student5": "t5"}
    table(["Счёт · правило", "Весь период", "До границы", "С границы"])
    for model, plan in plans.items():
        for name, rows in plan.items():
            if name == "normal" and rows == plan["control"]:
                continue
            row(model + " · " + labels[name], *triplet(rows))
    put("\nСтрока нормального распределения объединена с контролем при полном совпадении заявок.\n")
    put("## Зависимость от одного рынка и сокращения числа сделок\n")
    put("Показаны варианты, изменившие хотя бы одно исполнение. Для всего периода приведены разница "
        "с контролем, разница после удаления из обоих вариантов рынка с наибольшим положительным "
        "вкладом в улучшение и прибыль варианта без собственного лучшего прибыльного рынка. "
        "Для каждой задержки база — парный контроль 175 мс. Значения в долларах.\n")
    put(f"Для каждого фильтра из контроля случайно выбирали столько же покупок "
        f"({DRAWS} выборок без возвращения, начальное значение генератора {SEED}). "
        "Число покупок совпадает в каждой группе по дню МСК и размеру заявки. "
        "Для A1 размер сгруппирован с шагом 5 $. Показаны медиана и доля "
        "случайных вариантов, давших как минимум такой же результат. Это ориентир, "
        "зависимость покупок внутри рынка сохраняется не полностью. Для смены задержки "
        "появляются новые цены и покупки, поэтому случайное сокращение неприменимо.")
    table(["Счёт · правило", "Δ", "Δ без лучшего вклада", "Прибыль без лучшего рынка",
           "Медиана случайных", "Не хуже"])
    for model, plan in list(plans.items()) + list(paired.items()):
        base = plan.get("control", plan.get("175"))
        b = stats(base)
        for name, rows in plan.items():
            s = stats(rows)
            if name in ("control", "175") or (b.trades == s.trades and abs(b.pnl - s.pnl) < EPS):
                continue
            ref, share = ("—", "—")
            if name != "125":
                typ, frac = random_thinning(base, rows)
                ref, share = f"{typ:+.2f}", f"{frac:.1%}"
            label = labels.get(name, "оба" if name == "both" else name)
            row(model + " · " + label, f"{s.pnl-b.pnl:+.2f}", f"{robust_delta(base, rows):+.2f}",
                f"{s.no_best:+.2f}", ref, share)
    put("\n## Повторение\n")
    put(f"SHA-256 сжатой выгрузки \x60{signature}\x60. Python 3.9 и новее, только стандартная библиотека. "
        "Выполнить из каталога с файлом paper.gz и подпапкой current. Команда отчёта выводит Markdown "
        "в консоль, параметр --out позволяет указать файл.")
    put("\n\x60\x60\x60powershell\npy -3 -B -m unittest discover -s current/review/pulse_lab\n"
        "py -3 -B current/review/pulse_lab/report.py --source paper.gz --frozen --out lab-report.md\n\x60\x60\x60")
    return "\n".join(lines) + "\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=ARCHIVE)
    parser.add_argument("--out", type=Path)
    parser.add_argument("--frozen", action="store_true", help="require the original design SHA-256")
    args = parser.parse_args()
    data = load(args.source)
    check(not args.frozen or data[2] == FROZEN, "wrong study snapshot")
    text = build(*data)
    if args.out:
        check(args.out.resolve() != args.source.resolve(), "do not overwrite the source")
        args.out.write_text(text, encoding="utf-8")
    else:
        print(text)


if __name__ == "__main__":
    main()
