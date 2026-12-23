import { mapToYahooSymbol } from "../stocks/instrumentResolver.js";

// A valuation can use a previous close, but must disclose its actual age.
export function resolveQuotes(symbols, results, getTick, now = Date.now()) {
  const quotes = new Map();
  let oldest = now;
  for (const symbol of symbols) {
    const name = mapToYahooSymbol(symbol);
    const tick = name.endsWith(".BO") ? null : getTick(symbol) ?? getTick(name);
    const yahoo = results.find(q => q?.symbol === name);
    const candidates = [
      [tick?.ltp ?? tick?.price, tick?.prev_close, tick?.timestamp, 7 * 86400000],
      [yahoo?.regularMarketPrice, yahoo?.regularMarketPreviousClose, yahoo?.regularMarketTime, 7 * 86400000],
    ];
    const valid = [];
    for (const [price, previous, timestamp, maxAge] of candidates) {
      if (![price, previous].every(n => Number.isFinite(n) && n > 0)) continue;
      if (timestamp == null) continue;
      const time = typeof timestamp === "number" && timestamp < 1e12
        ? timestamp * 1000 : new Date(timestamp).getTime();
      if (!(time <= now && now - time < maxAge)) continue;
      valid.push({ price, previous, time });
    }
    const best = valid.sort((a, b) => b.time - a.time)[0];
    if (best) {
      oldest = Math.min(oldest, best.time);
      quotes.set(symbol, { price: best.price, previous: best.previous, change: best.price - best.previous });
    }
  }
  return { quotes, missingSymbols: symbols.filter(symbol => !quotes.has(symbol)), asOf: quotes.size ? new Date(oldest).toISOString() : null };
}
