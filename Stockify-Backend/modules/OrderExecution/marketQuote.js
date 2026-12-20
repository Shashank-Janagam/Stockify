import redis from "../../cache/redisClient.js";
import { upstoxFeedService } from "../websocket/upstoxFeed.service.js";
import { getYahooIndiaQuote } from "../stocks/yahooIndiaQuote.service.js";

function snapshot(tick, defaults) {
  const price = Number(tick?.ltp ?? tick?.price);
  const stamp = tick?.timestamp;
  const time = typeof stamp === "number" && stamp < 1e12 ? stamp * 1000 : new Date(stamp).getTime();
  const age = Date.now() - time;
  if (!Number.isFinite(price) || price <= 0 || !(age >= 0 && age < 60000)) return null;
  return { ...defaults, pricePerShare: price, name: tick.name || defaults.name, quoteTime: new Date(time).toISOString() };
}

export async function getCurrentPrice(symbol) {
  const clean = symbol.replace(/\.(NS|BO)$/i, "").toUpperCase();
  const defaults = { symbol: clean + ".NS", name: clean, exchange: "NSE", tickSize: 0.05, pricePerShare: null };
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
