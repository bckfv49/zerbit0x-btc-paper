# VPS snapshot, 15 December 2026

This directory contains the deployed BTC paper trading sources, service definitions, and the Pulse dashboard. Historical replay data remains in the existing repository. The deployment snapshot excludes credentials, service environment files, private links, and operational databases.

The chart plateau came from the original timed trials ending. Replica stopped at 08:35 Moscow time on December 14, V3 at 07:57, and both Fast trials at 19:10 on December 13. The four services resumed at 23:27 Moscow time on December 14. They now run continuously.

The Vega Paper experiment uses virtual funds, one attempt per market, a $20 target, a 3–10 cent ask and seconds 200–285, with modeled 175 ms execution and available book depth. It tests a visible price and time pattern. The original trader's selection signal is unknown.

Thirty days before the restart showed 1,715 Vega7 BTC 5m trade records across 1,099 markets, including 552 sales. In the late 1–10 cent purchase subset there were 363 records across 334 markets. The nine post-restart buys observed during the audit ranged from 3 to 10 cents, around $21 median. These describe the account's activity and are not an execution backtest.

Pulse aligns selected wallet and model PnL and drawdown by a common date range. Wallet estimates use public trade cash flows and resolved outcomes. Rebates and non-trade activity are excluded.
