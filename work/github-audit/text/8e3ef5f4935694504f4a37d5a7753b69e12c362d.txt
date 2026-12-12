#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Buscar mercados de Bitcoin en Polymarket con formato correcto."""

import sys
import io
import requests
import random
import json

if sys.platform == 'win32':
    sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', errors='replace')

PROXIES_LIST = [
    "31.59.20.176:6754:tjiijlxq:yw6pc64k6gin",
    "23.95.150.145:6114:tjiijlxq:yw6pc64k6gin",
]

def parse_proxy(proxy_str):
    parts = proxy_str.split(":")
    ip, port, user, pwd = parts
    return {"http": f"http://{user}:{pwd}@{ip}:{port}", "https": f"http://{user}:{pwd}@{ip}:{port}"}

print("\n" + "=" * 70)
print("🔍 BUSCANDO MERCADOS EN POLYMARKET")
print("=" * 70)

session = requests.Session()
session.headers.update({"User-Agent": "Mozilla/5.0"})
proxy = parse_proxy(random.choice(PROXIES_LIST))

# CLOB API
url = "https://clob.polymarket.com/markets"
resp = session.get(url, proxies=proxy, timeout=15)

if resp.status_code == 200:
    data = resp.json()
    
    # Estructura: {"data": [...], "next_cursor": "..."}
    markets = data.get("data", [])
    total = data.get("count", len(markets))
    
    print(f"\n📊 Total mercados: {total}")
    print(f"   En esta página: {len(markets)}")
    
    # Filtrar activos
    active_markets = [m for m in markets if m.get("active") and not m.get("closed")]
    print(f"   Activos: {len(active_markets)}")
    
    print("\n📋 MERCADOS ACTIVOS:")
    print("-" * 70)
    
    btc_markets = []
    
    for m in active_markets:
        question = m.get("question", "")
        slug = m.get("market_slug", "")
        condition_id = m.get("condition_id", "")
        
        status = "🟢" if m.get("accepting_orders") else "🟡"
        print(f"\n{status} {question[:60]}...")
        
        # Check if Bitcoin related
        if "bitcoin" in question.lower() or "btc" in question.lower() or "bitcoin" in slug.lower():
            btc_markets.append(m)
            print(f"   ⚠️ BITCOIN MARKET!")
            print(f"   Slug: {slug}")
            print(f"   ID: {condition_id[:40]}...")
    
    # Si no hay suficientes, buscar más páginas
    next_cursor = data.get("next_cursor")
    if next_cursor and next_cursor != "MA==":
        print(f"\n   ... Hay más páginas disponibles")
    
    print("\n" + "=" * 70)
    print(f"📊 RESUMEN:")
    print(f"   Mercados Bitcoin encontrados: {len(btc_markets)}")
    
    if btc_markets:
        print("\n   📌 MERCADOS BITCOIN:")
        for m in btc_markets:
            print(f"      - {m.get('question', 'N/A')[:50]}...")
    else:
        print("\n   ❌ No hay mercados de Bitcoin activos ahora mismo")
        print("   ℹ️  Los mercados 'Bitcoin Up or Down' se crean temporalmente")
        print("   ℹ️  El bot está listo para detectarlos cuando aparezcan")
    
else:
    print(f"Error: Status {resp.status_code}")

print("\n" + "=" * 70)
