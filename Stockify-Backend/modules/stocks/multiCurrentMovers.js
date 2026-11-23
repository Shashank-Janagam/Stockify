// modules/stocks/multiCurrentMovers.js
import redis from "../../cache/redisClient.js";
import { MultiStockYahoo } from "./multiStockIndia.js";

const LEADERBOARD_KEY = "movers:leaderboard";

/**
 * 100 constituent universe (Nifty 50 + Nifty Next 50)
 * Highly liquid, eliminates odd-lot penny stock circuit spam.
 */
export const NIFTY_100_SYMBOLS = [
  "ABB", "ADANIENT", "ADANIGREEN", "ADANIPORTS", "ADANIPOWER", "AMBUJACEM", "APOLLOHOSP",
  "ASIANPAINT", "ATGL", "AUBANK", "AUROPHARMA", "AXISBANK", "BAJAJ-AUTO", "BAJAJFINSV",
  "BAJAJHLDNG", "BAJFINANCE", "BANKBARODA", "BEL", "BERGEPAINT", "BHARATFORG", "BHARTIARTL",
  "BHEL", "BOSCHLTD", "BPCL", "BRITANNIA", "CANBK", "CHOLAFIN", "CIPLA", "COALINDIA",
  "COFORGE", "COLPAL", "DABUR", "DIVISLAB", "DLF", "DMART", "DRREDDY", "EICHERMOT",
  "GAIL", "GODREJCP", "GODREJPROP", "GRASIM", "HAL", "HAVELLS", "HCLTECH", "HDFCAMC",
  "HDFCBANK", "HDFCLIFE", "HEROMOTOCO", "HINDALCO", "HINDUNILVR", "ICICIBANK", "ICICIGI",
  "ICICIPRULI", "INDIANB", "INDIGO", "INDUSINDBK", "INFY", "IOC", "IRCTC", "IRFC",
  "ITC", "JINDALSTEL", "JIOFIN", "JSWENERGY", "JSWSTEEL", "KOTAKBANK", "LICI", "LT",
  "LTIM", "LUPIN", "M&M", "MARICO", "MARUTI", "MAXHEALTH", "MOTHERSON", "NAUKRI",
  "NESTLEIND", "NTPC", "ONGC", "PERSISTENT", "PFC", "PIDILITIND", "POLYCAB", "POWERGRID",
  "PNB", "RECLTD", "RELIANCE", "SBICARD", "SBILIFE", "SBIN", "SHREECEM", "SHRIRAMFIN",
  "SIEMENS", "SUNPHARMA", "TATACONSUM", "TATAMOTORS", "TATAPOWER", "TATASTEEL", "TCS",
  "TECHM", "TITAN", "TORNTPHARM", "TRENT", "TVSMOTOR", "ULTRACEMCO", "UNIONBANK", "UNITDSPR",
  "VBL", "VEDL", "WIPRO", "ZOMATO", "ZYDUSLIFE"
];

// Set for quick constituent checking
const NIFTY_100_SET = new Set(NIFTY_100_SYMBOLS);

// In-memory fallback score map (symbol -> percent)
const inMemoryScores = new Map();

// Default fallback lists for cold-start resilience
let cachedGainers = [
  "RELIANCE.NS", "TCS.NS", "HDFCBANK.NS", "INFY.NS", "ICICIBANK.NS",
  "ITC.NS", "SBIN.NS", "BHARTIARTL.NS", "KOTAKBANK.NS", "LT.NS"
];
let cachedLosers = [
  "TATAMOTORS.NS", "WIPRO.NS", "AXISBANK.NS", "HINDALCO.NS", "ADANIENT.NS",
  "ONGC.NS", "JSWSTEEL.NS", "MARUTI.NS", "BAJFINANCE.NS", "TITAN.NS"
];

// Non-equity index symbols that must not enter the leaderboard
const INDEX_SYMBOLS = new Set([
  "^NSEI", "^BSESN", "^NSEBANK", "NIFTY_FIN_SERVICE", "NIFTY_MIDCAP_100",
  "NIFTY", "NIFTY 50", "NIFTY50", "NSE", "SENSEX", "BSESN",
  "BANKNIFTY", "NIFTY BANK", "FINNIFTY", "MIDCPNIFTY"
]);

/**
 * Updates the mover score for a symbol in real-time.
 * Called directly on every incoming live tick.
 */
export async function updateMoverScore(symbol, percent) {
  if (!symbol || typeof percent !== "number" || isNaN(percent) || !isFinite(percent)) {
    return;
  }

  const clean = symbol.replace(/\.NS$/, "").toUpperCase();
  if (clean.startsWith("^") || INDEX_SYMBOLS.has(clean)) {
    return;
  }

  // Update in-memory fallback
  inMemoryScores.set(clean, percent);

  // Update Redis ZSET
  try {
    if (redis && redis.status === "ready") {
      await redis.zadd(LEADERBOARD_KEY, percent, clean);
    }
  } catch (err) {
    // Redis write failure is handled gracefully by inMemoryScores fallback
  }
}

/**
 * Fetch Top Gainers (highest percentage changes).
 * Returns array of formatted symbols (e.g. ["RELIANCE.NS", "TCS.NS", ...])
 */
export async function getNSETopGainers(limit = 10) {
  try {
    if (redis && redis.status === "ready") {
      const topSymbols = await redis.zrevrange(LEADERBOARD_KEY, 0, limit - 1);
      if (topSymbols && topSymbols.length > 0) {
        cachedGainers = topSymbols.map(s => (s.endsWith(".NS") ? s : `${s}.NS`));
        return cachedGainers;
      }
    }
  } catch (err) {
    // Fall back to memory
  }

  // In-memory fallback
  if (inMemoryScores.size > 0) {
    const sorted = [...inMemoryScores.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([s]) => (s.endsWith(".NS") ? s : `${s}.NS`));
    if (sorted.length > 0) {
      cachedGainers = sorted;
      return sorted;
    }
  }

  return cachedGainers.slice(0, limit);
}

/**
 * Fetch Top Losers (lowest percentage changes).
 * Returns array of formatted symbols (e.g. ["TATAMOTORS.NS", ...])
 */
export async function getNSETopLosers(limit = 10) {
  try {
    if (redis && redis.status === "ready") {
      const lowSymbols = await redis.zrange(LEADERBOARD_KEY, 0, limit - 1);
      if (lowSymbols && lowSymbols.length > 0) {
        cachedLosers = lowSymbols.map(s => (s.endsWith(".NS") ? s : `${s}.NS`));
        return cachedLosers;
      }
    }
  } catch (err) {
    // Fall back to memory
  }

  // In-memory fallback
  if (inMemoryScores.size > 0) {
    const sorted = [...inMemoryScores.entries()]
      .sort((a, b) => a[1] - b[1])
      .slice(0, limit)
      .map(([s]) => (s.endsWith(".NS") ? s : `${s}.NS`));
    if (sorted.length > 0) {
      cachedLosers = sorted;
      return sorted;
    }
  }

  return cachedLosers.slice(0, limit);
}

/**
 * Seed leaderboard from Redis snapshot hash 'ticks:latest' or Yahoo quotes.
 * Ensures immediate availability even on cold starts or market offline.
 */
export async function seedLeaderboard() {
  try {
    if (redis && redis.status === "ready") {
      const card = await redis.zcard(LEADERBOARD_KEY);
      if (card >= 10) {
        // Already populated
        return;
      }

      // 1. Try reading from ticks:latest hash
      const snapshot = await redis.hgetall("ticks:latest");
      if (snapshot && Object.keys(snapshot).length > 0) {
        const pipeline = redis.pipeline();
        let addedCount = 0;

        for (const [key, rawJson] of Object.entries(snapshot)) {
          try {
            const parsed = JSON.parse(rawJson);
            const sym = (parsed.symbol || "").replace(/\.NS$/, "").toUpperCase();
            if (sym && !INDEX_SYMBOLS.has(sym) && !sym.startsWith("^")) {
              const ltp = parsed.ltp ?? parsed.price;
              const prev = parsed.prev_close;
              if (ltp != null && prev != null && prev !== 0) {
                const pct = Number((((ltp - prev) / prev) * 100).toFixed(2));
                pipeline.zadd(LEADERBOARD_KEY, pct, sym);
                inMemoryScores.set(sym, pct);
                addedCount++;
              }
            }
          } catch (_) {}
        }

        if (addedCount > 0) {
          await pipeline.exec();
          console.log(`🚀 [Leaderboard] Seeded ${addedCount} stocks from Redis ticks:latest snapshot`);
          return;
        }
      }
    }

    // 2. Fallback: Seed first 30 constituents via MultiStockYahoo
    const seedQuotes = await MultiStockYahoo(NIFTY_100_SYMBOLS.slice(0, 30));
    if (seedQuotes && seedQuotes.length > 0) {
      for (const q of seedQuotes) {
        if (q.symbol && q.percent != null) {
          await updateMoverScore(q.symbol, q.percent);
        }
      }
      console.log(`🚀 [Leaderboard] Seeded ${seedQuotes.length} stocks from Yahoo quote snapshot`);
    }
  } catch (err) {
    console.warn("⚠️ [Leaderboard] Cold-start seed warning:", err.message);
  }
}

// Automatically trigger initial seeding in background
setTimeout(() => {
  seedLeaderboard().catch(() => {});
}, 1000);
