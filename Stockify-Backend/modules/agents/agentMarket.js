export const clean = (s) => String(s).toUpperCase().replace(/\.NS$/, "");
export const minute = () => Math.floor(Date.now() / 60000) * 60;

export function timestamp(value) {
  if (!value) return NaN;
  return typeof value === "number" && value < 1e12 ? value * 1000 : new Date(value).getTime();
}

export function usable(tick, now = Date.now()) {
  const age = now - timestamp(tick?.timestamp);
  const price = Number(tick?.ltp);
  return Number.isFinite(price) && price > 0 && age >= 0 && age < 60000;
}

export function exitReason(agent, pos, price) {
  const avg = Number(pos?.avgPrice);
  if (!(avg > 0 && pos.quantity > 0 && price > 0)) return null;
  const policy = pos.exitPolicy || agent;
  const target = policy.takeProfitPct ?? (agent.riskTolerance === "aggressive" ? 0.8 : 1.5);
  if (policy.trailingPct && price <= (pos.highWater || avg) * (1 - policy.trailingPct / 100) + 1e-10)
    return "Trailing stop";
  const change = (100 * (price - avg)) / avg;
  if (change <= -Number(policy.stopLossPct ?? agent.dailyLossLimitPct ?? 2) + 1e-10) return "Stop loss";
  if (change >= target - 1e-10) return "Take profit";
  return null;
}

// Shared by all agents. Only the final observation in a completed bucket is exposed.
export class MinuteBook {
  rows = new Map();
  record(tick, now = Date.now()) {
    if (!usable(tick, now)) return;
    const symbol = clean(tick.symbol);
    const t = timestamp(tick.timestamp);
    const bucket = Math.floor(t / 60000) * 60;
    const rows = this.rows.get(symbol) || [];
    const last = rows.at(-1);
    if (last && t <= last.t) return;
    if (last?.bucket === bucket) rows.pop();
    rows.push({ bucket, t, price: Number(tick.ltp), percent: Number(tick.percent || 0) });
    if (rows.length > 121) rows.shift();
    this.rows.set(symbol, rows);
  }
  snapshot(symbols, cutoff = minute()) {
    const quotes = [],
      candles = {};
    for (const sym of new Set(symbols.map(clean))) {
      const rows = (this.rows.get(sym) || []).filter((r) => r.bucket < cutoff);
      const last = rows.at(-1);
      if (last?.bucket !== cutoff - 60) continue;
      candles[sym] = rows.slice(-120).map((r) => [r.bucket, r.price]);
      quotes.push({ symbol: sym + ".NS", price: last.price, timestamp: last.t, changePct: last.percent });
    }
    return { quotes, candles, cutoff };
  }
}
export const book = new MinuteBook();
