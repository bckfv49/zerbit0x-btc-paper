#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
BACKTEST COMPLETO con polybot.db (64 MB)
Estrategia: Arbitraje de Vencimiento - comparar precio BTC inicio vs fin
"""

import sqlite3
import sys
import io
from pathlib import Path
from collections import defaultdict
from datetime import datetime
import random

if sys.platform == 'win32':
    sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', errors='replace')
    sys.stderr = io.TextIOWrapper(sys.stderr.buffer, encoding='utf-8', errors='replace')

DB_PATH = Path(r"C:\Users\edisson\Desktop\polybot.db")

def parse_ts(ts_str):
    """Parse timestamp string to datetime."""
    if not ts_str:
        return None
    ts_str = str(ts_str)
    # Normalizar
    ts_str = ts_str.replace('Z', '+00:00').replace('+00:00', '')
    ts_str = ts_str.split('+')[0].split('.')[0]
    for fmt in ['%Y-%m-%dT%H:%M:%S', '%Y-%m-%d %H:%M:%S']:
        try:
            return datetime.strptime(ts_str, fmt)
        except:
            continue
    return None

print("=" * 90)
print("🎯 BACKTEST COMPLETO - POLYBOT.DB (64.53 MB)")
print("=" * 90)

conn = sqlite3.connect(str(DB_PATH))
c = conn.cursor()

# ========================================
# CARGAR DATOS
# ========================================
print("\n⏳ Cargando mercados...")
c.execute("""
    SELECT condition_id, question, timeframe, window_start, window_end, outcome, resolved_at
    FROM markets
    WHERE resolved_at IS NOT NULL OR outcome IS NOT NULL
""")
markets_raw = c.fetchall()
print(f"  Mercados potencialmente resueltos: {len(markets_raw)}")

print("\n⏳ Cargando odds snapshots...")
c.execute("""
    SELECT condition_id, price_yes, price_no, btc_spot, ts
    FROM odds_snapshots
    ORDER BY condition_id, ts
""")
odds_raw = c.fetchall()
print(f"  Total odds snapshots: {len(odds_raw):,}")

# Agrupar odds por mercado
odds_by_market = defaultdict(list)
for row in odds_raw:
    cond_id, price_yes, price_no, btc_spot, ts = row
    if btc_spot:
        odds_by_market[cond_id].append({
            'price_yes': price_yes,
            'price_no': price_no,
            'btc_spot': btc_spot,
            'ts': ts
        })

print(f"  Mercados con BTC spot: {len(odds_by_market)}")

# ========================================
# RECONSTRUIR RESULTADOS
# ========================================
print("\n⏳ Reconstruyendo resultados...")

results = []
for row in markets_raw:
    cond_id, question, tf, window_start, window_end, outcome, resolved_at = row
    
    # Verificar si tenemos odds para este mercado
    odds = odds_by_market.get(cond_id, [])
    if len(odds) < 2:
        continue
    
    # Obtener primer y último snapshot
    first = odds[0]
    last = odds[-1]
    
    btc_start = first['btc_spot']
    btc_end = last['btc_spot']
    
    if btc_start is None or btc_end is None:
        continue
    
    # Calcular resultado
    btc_gap = btc_end - btc_start
    winner = "UP" if btc_gap > 0 else "DOWN"
    
    # Verificar si el outcome registrado coincide
    recorded_winner = None
    if outcome and outcome not in ['UNKNOWN', None]:
        recorded_winner = outcome
    
    results.append({
        'condition_id': cond_id,
        'question': question,
        'timeframe': tf,
        'btc_start': btc_start,
        'btc_end': btc_end,
        'btc_gap': btc_gap,
        'winner': winner,
        'recorded_outcome': recorded_winner,
        'odds_first': first,
        'odds_last': last,
        'num_snapshots': len(odds)
    })

print(f"\n✅ Mercados reconstruidos: {len(results)}")

# ========================================
# VERIFICAR CALIDAD DE DATOS
# ========================================
print("\n" + "=" * 90)
print("📊 VERIFICACIÓN DE CALIDAD")
print("=" * 90)

# Comparar con outcomes registrados
matched = 0
for r in results:
    if r['recorded_outcome'] and r['recorded_outcome'] == r['winner']:
        matched += 1

print(f"\n  Mercados con outcome registrado: {sum(1 for r in results if r['recorded_outcome'])}")
print(f"  Outcomes que coinciden con BTC gap: {matched}")

# ========================================
# ESTADÍSTICAS GENERALES
# ========================================
print("\n" + "=" * 90)
print("📈 ESTADÍSTICAS GENERALES")
print("=" * 90)

# Por timeframe
tf_stats = defaultdict(lambda: {'total': 0, 'up': 0, 'down': 0, 'gaps': []})
for r in results:
    tf = r['timeframe']
    tf_stats[tf]['total'] += 1
    tf_stats[tf]['gaps'].append(r['btc_gap'])
    if r['winner'] == 'UP':
        tf_stats[tf]['up'] += 1
    else:
        tf_stats[tf]['down'] += 1

print("\n📊 Por TIMEFRAME:")
print(f"{'Timeframe':<12} | {'Total':>6} | {'UP':>5} | {'DOWN':>5} | {'UP%':>6} | {'Avg Gap':>10} | {'Max Gap':>10}")
print("-" * 80)
for tf, stats in sorted(tf_stats.items(), key=lambda x: -x[1]['total']):
    if stats['total'] > 0:
        up_pct = stats['up'] / stats['total'] * 100
        avg_gap = sum(stats['gaps']) / len(stats['gaps'])
        max_gap = max(abs(g) for g in stats['gaps'])
        print(f"{tf:<12} | {stats['total']:>6} | {stats['up']:>5} | {stats['down']:>5} | {up_pct:>5.1f}% | ${avg_gap:>8.0f} | ${max_gap:>8.0f}")

# ========================================
# BACKTEST DE ESTRATEGIAS
# ========================================
print("\n" + "=" * 90)
print("🎲 BACKTEST DE ESTRATEGIAS")
print("=" * 90)

strategies = {
    # Follow odds YES
    'Odds YES > 70% (follow)': {'wins': 0, 'losses': 0, 'pnl': 0, 'details': []},
    'Odds YES > 80% (follow)': {'wins': 0, 'losses': 0, 'pnl': 0, 'details': []},
    'Odds YES > 90% (follow)': {'wins': 0, 'losses': 0, 'pnl': 0, 'details': []},
    # Follow odds NO
    'Odds NO > 70% (follow)': {'wins': 0, 'losses': 0, 'pnl': 0, 'details': []},
    'Odds NO > 80% (follow)': {'wins': 0, 'losses': 0, 'pnl': 0, 'details': []},
    # Contrarian
    'Odds YES < 30% (contrarian UP)': {'wins': 0, 'losses': 0, 'pnl': 0, 'details': []},
    'Odds YES < 20% (contrarian UP)': {'wins': 0, 'losses': 0, 'pnl': 0, 'details': []},
    'Odds NO < 30% (contrarian DOWN)': {'wins': 0, 'losses': 0, 'pnl': 0, 'details': []},
    # BTC Gap - entrar al inicio
    'BTC Gap > $50 (follow gap)': {'wins': 0, 'losses': 0, 'pnl': 0, 'details': []},
    'BTC Gap > $100 (follow gap)': {'wins': 0, 'losses': 0, 'pnl': 0, 'details': []},
    'BTC Gap > $200 (follow gap)': {'wins': 0, 'losses': 0, 'pnl': 0, 'details': []},
    'BTC Gap > $500 (follow gap)': {'wins': 0, 'losses': 0, 'pnl': 0, 'details': []},
    # Estrategia base
    'Random 50/50': {'wins': 0, 'losses': 0, 'pnl': 0, 'details': []},
}

# Reset random seed para reproducibilidad
random.seed(42)

for r in results:
    odds_yes = r['odds_last']['price_yes']
    odds_no = r['odds_last']['price_no']
    winner = r['winner']
    gap = r['btc_gap']
    
    # Follow odds YES > 70%
    if odds_yes > 0.70:
        if winner == 'UP':
            strategies['Odds YES > 70% (follow)']['wins'] += 1
            strategies['Odds YES > 70% (follow)']['pnl'] += (1 - odds_yes) / odds_yes
        else:
            strategies['Odds YES > 70% (follow)']['losses'] += 1
            strategies['Odds YES > 70% (follow)']['pnl'] -= 1
    
    if odds_yes > 0.80:
        if winner == 'UP':
            strategies['Odds YES > 80% (follow)']['wins'] += 1
            strategies['Odds YES > 80% (follow)']['pnl'] += (1 - odds_yes) / odds_yes
        else:
            strategies['Odds YES > 80% (follow)']['losses'] += 1
            strategies['Odds YES > 80% (follow)']['pnl'] -= 1
    
    if odds_yes > 0.90:
        if winner == 'UP':
            strategies['Odds YES > 90% (follow)']['wins'] += 1
            strategies['Odds YES > 90% (follow)']['pnl'] += (1 - odds_yes) / odds_yes
        else:
            strategies['Odds YES > 90% (follow)']['losses'] += 1
            strategies['Odds YES > 90% (follow)']['pnl'] -= 1
    
    # Follow odds NO > 70%
    if odds_no > 0.70:
        if winner == 'DOWN':
            strategies['Odds NO > 70% (follow)']['wins'] += 1
            strategies['Odds NO > 70% (follow)']['pnl'] += (1 - odds_no) / odds_no
        else:
            strategies['Odds NO > 70% (follow)']['losses'] += 1
            strategies['Odds NO > 70% (follow)']['pnl'] -= 1
    
    if odds_no > 0.80:
        if winner == 'DOWN':
            strategies['Odds NO > 80% (follow)']['wins'] += 1
            strategies['Odds NO > 80% (follow)']['pnl'] += (1 - odds_no) / odds_no
        else:
            strategies['Odds NO > 80% (follow)']['losses'] += 1
            strategies['Odds NO > 80% (follow)']['pnl'] -= 1
    
    # Contrarian YES < 30%
    if odds_yes < 0.30:
        if winner == 'UP':
            strategies['Odds YES < 30% (contrarian UP)']['wins'] += 1
            strategies['Odds YES < 30% (contrarian UP)']['pnl'] += (1 - odds_yes) / odds_yes
        else:
            strategies['Odds YES < 30% (contrarian UP)']['losses'] += 1
            strategies['Odds YES < 30% (contrarian UP)']['pnl'] -= 1
    
    if odds_yes < 0.20:
        if winner == 'UP':
            strategies['Odds YES < 20% (contrarian UP)']['wins'] += 1
            strategies['Odds YES < 20% (contrarian UP)']['pnl'] += (1 - odds_yes) / odds_yes
        else:
            strategies['Odds YES < 20% (contrarian UP)']['losses'] += 1
            strategies['Odds YES < 20% (contrarian UP)']['pnl'] -= 1
    
    # Contrarian NO < 30%
    if odds_no < 0.30:
        if winner == 'DOWN':
            strategies['Odds NO < 30% (contrarian DOWN)']['wins'] += 1
            strategies['Odds NO < 30% (contrarian DOWN)']['pnl'] += (1 - odds_no) / odds_no
        else:
            strategies['Odds NO < 30% (contrarian DOWN)']['losses'] += 1
            strategies['Odds NO < 30% (contrarian DOWN)']['pnl'] -= 1
    
    # BTC Gap follow (entrar DESPUÉS de que se forme el gap)
    # NOTA: Esto simula entrar DURANTE la ventana cuando ya hay gap
    if abs(gap) > 50:
        direction = 'UP' if gap > 0 else 'DOWN'
        if winner == direction:
            strategies['BTC Gap > $50 (follow gap)']['wins'] += 1
            strategies['BTC Gap > $50 (follow gap)']['pnl'] += 1
        else:
            strategies['BTC Gap > $50 (follow gap)']['losses'] += 1
            strategies['BTC Gap > $50 (follow gap)']['pnl'] -= 1
    
    if abs(gap) > 100:
        direction = 'UP' if gap > 0 else 'DOWN'
        if winner == direction:
            strategies['BTC Gap > $100 (follow gap)']['wins'] += 1
            strategies['BTC Gap > $100 (follow gap)']['pnl'] += 1
        else:
            strategies['BTC Gap > $100 (follow gap)']['losses'] += 1
            strategies['BTC Gap > $100 (follow gap)']['pnl'] -= 1
    
    if abs(gap) > 200:
        direction = 'UP' if gap > 0 else 'DOWN'
        if winner == direction:
            strategies['BTC Gap > $200 (follow gap)']['wins'] += 1
            strategies['BTC Gap > $200 (follow gap)']['pnl'] += 1
        else:
            strategies['BTC Gap > $200 (follow gap)']['losses'] += 1
            strategies['BTC Gap > $200 (follow gap)']['pnl'] -= 1
    
    if abs(gap) > 500:
        direction = 'UP' if gap > 0 else 'DOWN'
        if winner == direction:
            strategies['BTC Gap > $500 (follow gap)']['wins'] += 1
            strategies['BTC Gap > $500 (follow gap)']['pnl'] += 1
        else:
            strategies['BTC Gap > $500 (follow gap)']['losses'] += 1
            strategies['BTC Gap > $500 (follow gap)']['pnl'] -= 1
    
    # Random 50/50
    if random.random() > 0.5:
        if winner == 'UP':
            strategies['Random 50/50']['wins'] += 1
            strategies['Random 50/50']['pnl'] += 1
        else:
            strategies['Random 50/50']['losses'] += 1
            strategies['Random 50/50']['pnl'] -= 1
    else:
        if winner == 'DOWN':
            strategies['Random 50/50']['wins'] += 1
            strategies['Random 50/50']['pnl'] += 1
        else:
            strategies['Random 50/50']['losses'] += 1
            strategies['Random 50/50']['pnl'] -= 1

# ========================================
# MOSTRAR RESULTADOS
# ========================================
print("\n📊 RESULTADOS POR ESTRATEGIA:")
print("=" * 100)
print(f"{'Estrategia':<35} | {'Trades':>6} | {'Wins':>5} | {'Losses':>6} | {'WinRate':>8} | {'ROI Total':>12} | {'ROI/Trade':>10}")
print("-" * 100)

sorted_strats = sorted(strategies.items(), key=lambda x: x[1]['pnl'], reverse=True)

for name, s in sorted_strats:
    total = s['wins'] + s['losses']
    if total > 0:
        win_rate = s['wins'] / total * 100
        roi_total = s['pnl'] * 100
        roi_per_trade = s['pnl'] / total * 100
        
        # Highlight mejores estrategias
        marker = " ⭐" if win_rate >= 70 and total >= 5 else ""
        marker = " 🎯" if win_rate >= 90 and total >= 3 else marker
        
        print(f"{name:<35} | {total:>6} | {s['wins']:>5} | {s['losses']:>6} | {win_rate:>7.1f}% | {roi_total:>+11.1f}% | {roi_per_trade:>+8.2f}%{marker}")

# ========================================
# ANÁLISIS DE ODDS CORRECTAS
# ========================================
print("\n" + "=" * 90)
print("🔍 ANÁLISIS: ¿CUÁNDO SON CORRECTAS LAS ODDS?")
print("=" * 90)

# Clasificar por rango de odds
odds_accuracy = defaultdict(lambda: {'correct': 0, 'incorrect': 0})

for r in results:
    odds_yes = r['odds_last']['price_yes']
    winner = r['winner']
    
    # Determinar qué rango
    if odds_yes > 0.95:
        rango = '>95%'
    elif odds_yes > 0.90:
        rango = '90-95%'
    elif odds_yes > 0.80:
        rango = '80-90%'
    elif odds_yes > 0.70:
        rango = '70-80%'
    elif odds_yes > 0.60:
        rango = '60-70%'
    elif odds_yes > 0.50:
        rango = '50-60%'
    elif odds_yes > 0.40:
        rango = '40-50%'
    elif odds_yes > 0.30:
        rango = '30-40%'
    elif odds_yes > 0.20:
        rango = '20-30%'
    elif odds_yes > 0.10:
        rango = '10-20%'
    else:
        rango = '<10%'
    
    if winner == 'UP':
        odds_accuracy[rango]['correct'] += 1
    else:
        odds_accuracy[rango]['incorrect'] += 1

print("\n📊 Precisión por rango de odds YES:")
print(f"{'Rango Odds':<12} | {'Correctas (UP)':>14} | {'Incorrectas':>11} | {'Accuracy':>10}")
print("-" * 55)
for rango in ['>95%', '90-95%', '80-90%', '70-80%', '60-70%', '50-60%', '40-50%', '30-40%', '20-30%', '10-20%', '<10%']:
    acc = odds_accuracy[rango]
    total = acc['correct'] + acc['incorrect']
    if total > 0:
        pct = acc['correct'] / total * 100
        print(f"{rango:<12} | {acc['correct']:>14} | {acc['incorrect']:>11} | {pct:>9.1f}%")

conn.close()

print("\n" + "=" * 90)
print("✅ BACKTEST COMPLETADO")
print("=" * 90)
