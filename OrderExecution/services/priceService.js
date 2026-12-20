import YahooFinance from "yahoo-finance2";
import { freshQuoteTime } from "./quoteTime.js";
import redis from "../cache/redisClient.js";

const yahoo = new YahooFinance({ suppressNotices: ["yahooSurvey"] });

/**
 * Resolves the latest market price for a given stock symbol.
 * Checks Upstox Redis snapshot cache first, falling back to Yahoo Finance.
 */
export async function getCurrentPrice(symbol) {
  const cleanSymbol = symbol.replace(/\.(NS|BO)$/i, "").toUpperCase().trim();
  const finalSymbol = `${cleanSymbol}.NS`;

  // 1. Check Redis tick snapshot cache only if fresh (< 60s old)
  try {
    const snapshotRaw = await redis.hget("ticks:latest", cleanSymbol);
    if (snapshotRaw) {
      const snap = JSON.parse(snapshotRaw);
      const ltp = Number(snap.ltp || snap.price);
      const createdAt = freshQuoteTime(snap.timestamp);
      if (Number.isFinite(ltp) && ltp > 0 && createdAt) {
        return {
          symbol: finalSymbol,
          cleanSymbol,
          pricePerShare: ltp,
          name: snap.name || cleanSymbol,
          exchange: "NSE",
          tickSize: 0.05,
          createdAt,
          source: "UPSTOX_REDIS",
        };
      }
    }
  } catch (err) {
    console.warn(`[PriceService] Redis snapshot lookup failed for ${cleanSymbol}:`, err.message);
  }

  // 2. Fallback to Yahoo Finance
  const quote = await yahoo.quote(finalSymbol);
  const createdAt = freshQuoteTime(quote?.regularMarketTime);
  if (!createdAt || !Number.isFinite(quote?.regularMarketPrice) || quote.regularMarketPrice <= 0) {
    throw new Error("No fresh market quote available for " + finalSymbol);
  }

  return {
    symbol: finalSymbol,
    cleanSymbol,
    pricePerShare: quote.regularMarketPrice,
    name: quote.shortName || quote.longName || cleanSymbol,
    exchange: quote.exchange || "NSE",
    tickSize: 0.05,
    createdAt,
    source: "YAHOO_FALLBACK",
  };
}
