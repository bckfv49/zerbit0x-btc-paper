#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Test de proxies para Polymarket."""

import sys
import io
import requests
import time

if sys.platform == 'win32':
    sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', errors='replace')

# Proxies disponibles
PROXIES = [
    "31.59.20.176:6754:tjiijlxq:yw6pc64k6gin",
    "23.95.150.145:6114:tjiijlxq:yw6pc64k6gin",
    "198.23.239.134:6540:tjiijlxq:yw6pc64k6gin",
    "45.38.107.97:6014:tjiijlxq:yw6pc64k6gin",
    "107.172.163.27:6543:tjiijlxq:yw6pc64k6gin",
    "198.105.121.200:6462:tjiijlxq:yw6pc64k6gin",
    "216.10.27.159:6837:tjiijlxq:yw6pc64k6gin",
    "142.111.67.146:5611:tjiijlxq:yw6pc64k6gin",
    "191.96.254.138:6185:tjiijlxq:yw6pc64k6gin",
    "31.58.9.4:6077:tjiijlxq:yw6pc64k6gin",
]

def parse_proxy(proxy_str):
    """Parse proxy string: ip:port:user:pass"""
    parts = proxy_str.split(":")
    if len(parts) == 4:
        ip, port, user, pwd = parts
        return {
            "http": f"http://{user}:{pwd}@{ip}:{port}",
            "https": f"http://{user}:{pwd}@{ip}:{port}"
        }
    return None

def test_proxy(proxy_str, test_url="https://api.ipify.org?format=json", timeout=10):
    """Test if proxy works."""
    proxies = parse_proxy(proxy_str)
    if not proxies:
        return False, "Invalid format"
    
    try:
        start = time.time()
        resp = requests.get(test_url, proxies=proxies, timeout=timeout)
        elapsed = time.time() - start
        
        if resp.status_code == 200:
            ip = resp.json().get("ip", "unknown")
            return True, f"OK - IP: {ip} ({elapsed:.2f}s)"
        else:
            return False, f"Status {resp.status_code}"
            
    except Exception as e:
        return False, str(e)

def test_polymarket(proxy_str):
    """Test if proxy can access Polymarket."""
    proxies = parse_proxy(proxy_str)
    if not proxies:
        return False, "Invalid format"
    
    urls = [
        ("https://clob.polymarket.com/markets", "CLOB API"),
        ("https://data-api.polymarket.com/markets?active=true&closed=false&limit=5", "Data API"),
    ]
    
    results = []
    
    for url, name in urls:
        try:
            start = time.time()
            resp = requests.get(url, proxies=proxies, timeout=15)
            elapsed = time.time() - start
            
            if resp.status_code == 200:
                data = resp.json()
                count = len(data) if isinstance(data, list) else "N/A"
                results.append(f"✅ {name}: {count} markets ({elapsed:.2f}s)")
            else:
                results.append(f"❌ {name}: Status {resp.status_code}")
                
        except Exception as e:
            results.append(f"❌ {name}: {str(e)[:30]}")
    
    return results

print("\n" + "=" * 70)
print("🔍 TESTING PROXIES FOR POLYMARKET")
print("=" * 70)

# Test each proxy
working_proxies = []

for i, proxy in enumerate(PROXIES, 1):
    print(f"\n[{i}/{len(PROXIES)}] Testing: {proxy.split(':')[0]}:{proxy.split(':')[1]}")
    
    # Test basic connectivity
    success, msg = test_proxy(proxy)
    print(f"   Connectivity: {msg}")
    
    if success:
        # Test Polymarket
        print(f"   Polymarket API:")
        results = test_polymarket(proxy)
        for r in results:
            print(f"      {r}")
        
        if "✅" in str(results):
            working_proxies.append(proxy)
            print(f"   🎯 PROXY WORKS!")

print("\n" + "=" * 70)
print("📊 SUMMARY")
print("=" * 70)

print(f"\nWorking proxies: {len(working_proxies)}/{len(PROXIES)}")

if working_proxies:
    print("\n✅ Proxies que funcionan con Polymarket:")
    for p in working_proxies:
        print(f"   {p}")
else:
    print("\n❌ Ningún proxy funcionó para Polymarket")
    print("   Intentando sin proxy...")

print("\n" + "=" * 70)
