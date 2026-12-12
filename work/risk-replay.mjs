import fs from 'node:fs';
import assert from 'node:assert/strict';

// Counterfactual sizing of observed fills, NOT a tradable strategy/backtest.
// Public observed cash values are scaled including their observed fees.
// No execution model, minimum-order validation, latency, or resting orders.
const activity = JSON.parse(fs.readFileSync('work/month-activity.json'));
const resolutions = new Map(JSON.parse(fs.readFileSync('work/month-resolutions.json')).map(r => [r.condition_id, r]));
const trades = activity.filter(r => r.type === 'TRADE');
assert(trades.every(t => t.side === 'BUY'));
const conditions = new Set(trades.map(t => t.condition_id));
assert([...conditions].every(id => resolutions.get(id)?.status === 'resolved'));
const day = timestamp => new Date((timestamp + 10800) * 1000).toISOString().slice(0, 10);
const risk = p => Math.max(0, p.cost - Math.min(...p.shares));
assert.equal(risk({ cost: 38.41, shares: [32.77, 50] }).toFixed(2), '5.64');
assert.equal(risk({ cost: 9.2, shares: [10, 10] }), 0);

function replay({scale, dailyLimit = Infinity, perMarketLimit = Infinity, start = 0, end = Infinity}) {
  const selected = trades.filter(t => t.timestamp >= start && t.timestamp <= end);
  const selectedIds = new Set(selected.map(t => t.condition_id));
  const events = selected.map(t => ({timestamp: t.timestamp, type: 'fill', t}));
  for (const id of selectedIds) {
    const r = resolutions.get(id);
    events.push({timestamp: Date.parse(r.resolved_at) / 1000, type: 'settle', id, r});
  }
  events.sort((a, b) => a.timestamp - b.timestamp || (a.type === 'fill' ? -1 : 1));
  let pnl = 0, peak = 0, drawdown = 0, accepted = 0, skipped = 0;
  let open = new Map(), days = {}, turnover = 0, peakRisk = 0;
  for (const event of events) {
    const d = day(event.timestamp);
    days[d] ??= 0;
    if (event.type === 'fill') {
      const t = event.t, cost = t.usdc_size * scale;
      const prior = open.get(t.condition_id) ?? {cost: 0, shares: [0, 0]};
      const next = {cost: prior.cost + cost, shares: [...prior.shares]};
      next.shares[t.outcome_index] += t.size * scale;
      const nextRisk = [...open.values()].reduce((s, p) => s + risk(p), 0) - risk(prior) + risk(next);
      const openCost = [...open.values()].reduce((s, p) => s + p.cost, 0);
      if (next.cost > perMarketLimit + 1e-8 || nextRisk - days[d] > dailyLimit + 1e-8 || openCost + cost > 3000 + pnl) {
        skipped++;
        continue;
      }
      open.set(t.condition_id, next);
      accepted++;
      turnover += cost;
      peakRisk = Math.max(peakRisk, nextRisk);
    } else {
      const p = open.get(event.id);
      if (!p) continue;
      const result = p.shares.reduce((s, size, i) => s + size * event.r.payouts[i] / 1e6, 0) - p.cost;
      pnl += result;
      days[d] += result;
      peak = Math.max(peak, pnl);
      drawdown = Math.max(drawdown, peak - pnl);
      open.delete(event.id);
    }
  }
  assert.equal(open.size, 0, 'Unsettled positions: incomplete replay');
  // Any positions carried into a new day also need reserving in a real bot.
  // This cohort has no overnight unresolved exposure causing a limit breach.
  return {scale, dailyLimit: Number.isFinite(dailyLimit) ? dailyLimit : null,
    perMarketLimit: Number.isFinite(perMarketLimit) ? perMarketLimit : null,
    pnl, drawdown, worstDay: Math.min(...Object.values(days)),
    accepted, skipped, turnover, peakRisk, days};
}

const baseline = replay({scale: 1});
assert(Math.abs(baseline.pnl - 1458.125843) < 1e-6);
assert(Math.abs(baseline.drawdown - 2031.749838) < 1e-6);
assert.equal(baseline.accepted, 13738);
const scaled = replay({scale: 0.1});
assert(Math.abs(scaled.pnl - baseline.pnl * 0.1) < 1e-6);
assert(Math.abs(scaled.drawdown - baseline.drawdown * 0.1) < 1e-6);
const scenarios = [baseline, scaled, replay({scale: 0.15}), replay({scale: 0.25})];
for (const dailyLimit of [30, 45, 60]) {
  const config = {scale: 0.1, dailyLimit, perMarketLimit: 10};
  const result = replay(config);
  assert(result.worstDay >= -dailyLimit - 1e-6);
  scenarios.push({...result,
    earlierPeriod: replay({...config, end: 1796319042}),
    lastWeek: replay({...config, start: 1796319043})});
}
const report = {
  kind: 'counterfactual_observed_fill_sizing_not_strategy_backtest',
  wallet: '0xfffac3b4d2db94d7c61a67bef8ac6542d48becfe',
  windowStart: 1794331843, windowEnd: 1796923843,
  dayTimezone: 'Europe/Moscow', bankrollAssumptionUSD: 3000,
  assumptions: [
    'Observed BUY fills only; payouts from official resolved outcome arrays.',
    'Activity cash costs already include observed fees; no extra fee added.',
    'Exact historical execution prices and times, fractional scaling without minimum-size checks.',
    'Missing signals, unfilled/cancelled orders, latency, slippage, queue position are not modeled.',
    'Rebates, infrastructure costs, deposits, withdrawals and external hedges excluded.',
    'Daily risk gate reserves the maximum possible loss of accepted open positions.',
    'No real orders; no proof these trades could be reproduced by another bot.',
    'Chronological subperiods are descriptive; no independently validated strategy has been selected.'
  ], scenarios
};
fs.writeFileSync('work/risk-report.json', JSON.stringify(report, null, 2));
console.log(JSON.stringify(scenarios.map(({days, earlierPeriod, lastWeek, ...s}) => ({...s,
  earlierPnL: earlierPeriod?.pnl, lastWeekPnL: lastWeek?.pnl})), null, 2));
