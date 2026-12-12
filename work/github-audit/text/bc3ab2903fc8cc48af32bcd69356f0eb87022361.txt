---
name: polymarket-sniper
description: Bot de sniping para mercados de predicción de Polymarket usando Arbitraje de Vencimiento - compara el precio real de BTC al inicio de la ventana vs el actual para detectar oportunidades.
homepage: https://polymarket.com
user-invocable: true
disable-model-invocation: true
metadata:
  openclaw:
    emoji: "🎯"
    requires:
      bins: [python3]
---

# Polymarket Sniper Bot v3

**Estrategia: Arbitraje de Vencimiento** con datos en tiempo real de Polymarket.

## 🎯 Cómo Funciona

```
Mercado: "Bitcoin Up or Down - March 29, 12:05AM-12:10AM ET"
         ↓
    INICIO de ventana
         ↓
    Guardar precio BTC = $66,800
         ↓
    Durante ventana (ej: a los 3 minutos)
         ↓
    Precio BTC actual = $66,950
         ↓
    Gap = +$150 (BTC subió)
         ↓
    Si odds UP < 85% → COMPRAR "UP"
         ↓
    Al cierre, BTC sigue arriba → GANAS
```

## 📊 APIs Utilizadas

| API | URL | Uso |
|-----|-----|-----|
| Data API | `data-api.polymarket.com` | Trades en tiempo real, identificar mercados |
| CLOB API | `clob.polymarket.com` | Orderbook, odds actuales |
| Binance | `api.binance.com` | Precio de BTC |

## 🚀 Scripts Principales

### Dashboard en Vivo
```bash
python3 {baseDir}/scripts/dashboard_v3.py
```

### Backtesting con Datos Reales
```bash
python3 {baseDir}/scripts/backtest_real_db.py
python3 {baseDir}/scripts/backtest_strategies.py
```

### Análisis y Exploración
```bash
python3 {baseDir}/scripts/explore_apis.py
python3 {baseDir}/scripts/analyze_markets.py
python3 {baseDir}/scripts/compare_prices.py
```

### Test de Conexión
```bash
python3 {baseDir}/scripts/test_proxies.py
python3 {baseDir}/scripts/test_v3.py
```

## ⚙️ Configuración

| Parámetro | Valor | Descripción |
|-----------|-------|-------------|
| Gap mínimo | $50 o 0.075% | Diferencia mínima para entrar |
| Odds mínimas | 55% | No entrar si el mercado está muy indeciso |
| Odds máximas | 85% | No entrar si ya está muy seguro |
| Timing | 30s - 240s | Ventana de entrada antes del cierre |
| Stake | $50 | USD por trade |

## 📁 Archivos

| Archivo | Propósito |
|---------|-----------|
| `dashboard_v3.py` | Dashboard en vivo |
| `sniper_v3_final.py` | Motor de arbitraje |
| `backtest_real_db.py` | Backtest con datos reales |
| `backtest_strategies.py` | Comparar estrategias |
| `test_proxies.py` | Verificar conexión |
| `explore_apis.py` | Explorar APIs |
| `compare_prices.py` | Comparar precios BTC |

---
*Estrategia de Arbitraje de Vencimiento con datos reales de Polymarket*
