import redis from "../../cache/redisClient.js";
import { upstoxFeedService } from "../websocket/upstoxFeed.service.js";
import { getYahooIndiaQuote } from "../stocks/yahooIndiaQuote.service.js";

function snapshot(tick, defaults) {
  const price = Number(tick?.ltp ?? tick?.price);
  const stamp = tick?.timestamp;
  const time = typeof stamp === "number" && stamp < 1e12 ? stamp * 1000 : new Date(stamp).getTime();
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(time)) return null;
  return { ...defaults, pricePerShare: price, name: tick.name || defaults.name, quoteTime: new Date(time).toISOString() };
}

export async function getCurrentPrice(symbol, { simulatorOnly = false } = {}) {
  const clean = symbol.replace(/\.(NS|BO)$/i, "").toUpperCase();
  const defaults = { symbol: clean + ".NS", name: clean, exchange: "NSE", tickSize: 0.05, pricePerShare: null };
  if (simulatorOnly) {
    // Prefer the latest Simulatedata.py tick in Redis so simulated orders execute at the
    // exact simulated price (no 5s expiry or clock-skew rejection).
    try {
      const tick = JSON.parse(await redis.hget("ticks:latest", clean));
      if (tick?.source === "paperbull_simulator") {
        const simQuote = snapshot(tick, defaults);
        if (simQuote) return simQuote;
      }
    } catch (error) {
      console.warn("Simulator quote cache unavailable:", error.message);
    }
  }
  const live = snapshot(upstoxFeedService.getTick(clean), defaults);
  if (live) return live;
  try {
    const cached = snapshot(JSON.parse(await redis.hget("ticks:latest", clean)), defaults);
    if (cached) return cached;
  } catch (error) {
    console.warn("Quote cache unavailable:", error.message);
  }
  const quote = await getYahooIndiaQuote(defaults.symbol);
  return snapshot({
    price: quote?.regularMarketPrice,
    timestamp: quote?.regularMarketTime,
    name: quote?.shortName || quote?.longName,
  }, defaults) ?? defaults;
}
