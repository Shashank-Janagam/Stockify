// A valuation can use a previous close, but must disclose its actual age.
export function resolveQuotes(symbols, results, getTick, now = Date.now()) {
  const quotes = new Map();
  let oldest = now;
  for (const symbol of symbols) {
    const name = /\.(NS|BO)$/i.test(symbol) ? symbol : symbol + ".NS";
    const tick = name.endsWith(".BO") ? null : getTick(symbol);
    const yahoo = results.find(q => q?.symbol === name);
    const candidates = [
      [tick?.ltp ?? tick?.price, tick?.prev_close, tick?.timestamp, 60000],
      [yahoo?.regularMarketPrice, yahoo?.regularMarketPreviousClose, yahoo?.regularMarketTime, 7 * 86400000],
    ];
    for (const [price, previous, timestamp, maxAge] of candidates) {
      if (![price, previous].every(n => Number.isFinite(n) && n > 0)) continue;
      const time = typeof timestamp === "number" && timestamp < 1e12
        ? timestamp * 1000 : new Date(timestamp).getTime();
      if (!(time <= now && now - time < maxAge)) continue;
      oldest = Math.min(oldest, time);
      quotes.set(symbol, { price, previous, change: price - previous });
      break;
    }
    if (!quotes.has(symbol)) return {};
  }
  return { quotes, asOf: quotes.size ? new Date(oldest).toISOString() : null };
}
