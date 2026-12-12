# BTC15 Cross-Venue Arbitrage Engine

A TypeScript-based trading system that monitors and executes across Bitcoin 15-minute outcome markets on Kalshi and Polymarket. Supports portfolio queries, limit order placement, dual-venue price tracking, and automated cross-exchange arbitrage.

## Capabilities

- **Portfolio balance** — Fetch Kalshi account balance via REST
- **Single-leg orders** — Place limit orders on KXBTC15M (Kalshi) or DOWN token (Polymarket)
- **Live price monitor** — Stream best-ask quotes from both venues, log per 15-minute slot, optional restart at quarter-hour marks
- **Arbitrage execution** — Execute paired orders when opposite-side combined price lies within configurable bounds (one order per leg per market maximum)

## Requirements

Node.js and npm.

## Installation

```bash
cp .env.sample .env
# Configure KALSHI_API_KEY and KALSHI_PRIVATE_KEY_PATH or KALSHI_PRIVATE_KEY_PEM
npm install
```

Polymarket trading and arbitrage legs require `POLYMARKET_PRIVATE_KEY` and `POLYMARKET_PROXY`. Config is validated with polymarket-validator on startup.

## Commands

| Script | Purpose |
|--------|---------|
| `npm start` | Launch dual-venue monitor and arb engine (single instance via lockfile, 15m log rotation) |
| `npm run balance` | Display Kalshi portfolio balance |
| `npm run kalshi-single-order` | Submit one Kalshi limit order on the first open KXBTC15M market |
| `npm run poly-single-order` | Submit one Polymarket limit buy for the DOWN token. Optional args: `[price] [size]` |
| `npm run build` | Compile TypeScript into `dist/` |

## Configuration

**Kalshi (mandatory):** `KALSHI_API_KEY`, `KALSHI_PRIVATE_KEY_PATH` or `KALSHI_PRIVATE_KEY_PEM`. Optional: `KALSHI_DEMO`, `KALSHI_BASE_PATH`.

**Order settings:** `KALSHI_BOT_SIDE`, `KALSHI_BOT_PRICE_CENTS`, `KALSHI_BOT_CONTRACTS`, `KALSHI_BOT_MAX_MARKETS`, `KALSHI_BOT_DRY_RUN`.

**Monitor:** `KALSHI_MONITOR_INTERVAL_MS` (default 200), `KALSHI_MONITOR_TICKER`, `KALSHI_MONITOR_NO_RESTART`.

**Arbitrage:** `ARB_SUM_THRESHOLD` (default 0.92), `ARB_SUM_LOW` (default 0.75), `ARB_PRICE_BUFFER`, `ARB_SIZE`, `ARB_DRY_RUN`.

**Polymarket:** `POLYMARKET_PRIVATE_KEY`, `POLYMARKET_PROXY`; optional overrides for CLOB URL, chain, tick size, neg risk, credential path, min USD.

Reference `.env.sample` for the full variable list.

## Monitor and Arbitrage Flow

`npm start` runs the dual-venue monitor. It polls at `KALSHI_MONITOR_INTERVAL_MS`, logs to the console and `logs/monitor_YYYY-MM-DD_HH-{00|15|30|45}.log`, and triggers arbitrage when the sum of opposite sides (e.g. Kalshi UP + Polymarket DOWN) falls within the configured range. A single monitor instance is enforced by `logs/monitor.lock`. Unless `KALSHI_MONITOR_TICKER` is set, the process may restart at quarter-hour boundaries; use `KALSHI_MONITOR_NO_RESTART=true` to disable restarts.

## Usage Samples

```bash
# Test Kalshi order (no live fill)
KALSHI_BOT_DRY_RUN=true npm run kalshi-single-order

# Kalshi YES at 50 cents, 2 contracts
KALSHI_BOT_SIDE=yes KALSHI_BOT_PRICE_CENTS=50 KALSHI_BOT_CONTRACTS=2 npm run kalshi-single-order

# Polymarket DOWN at 0.45, size 10
npm run poly-single-order 0.45 10
```

## Module Reference

- **Kalshi:** `placeOrder(ticker, side, count, priceCents, options?)` from `./bot` or `./orders`
- **Polymarket:** `placePolymarketOrder(tokenId, price, size, options?)` from `./polymarket-order` or `./orders`; token IDs via `getTokenIdsForSlugCached(slug)` in `./polymarket-monitor`

## Dependencies

Node.js, TypeScript, kalshi-typescript, @polymarket/clob-client, ethers, polymarket-validator.

## External Documentation

[Kalshi REST API](https://docs.kalshi.com/) | [TypeScript SDK](https://docs.kalshi.com/sdks/typescript/quickstart) | [WebSocket API](https://docs.kalshi.com/websockets/websocket-connection)
