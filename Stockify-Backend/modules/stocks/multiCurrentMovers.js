// modules/stocks/multiCurrentMovers.js
import redis from "../../cache/redisClient.js";
import { MultiStockYahoo } from "./multiStockIndia.js";
import { resolveToCleanSymbol, isInstrumentKey, purgeInstrumentKeysFromLeaderboard } from "./instrumentResolver.js";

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
  "SIEMENS", "SUNPHARMA", "TATACONSUM", "TMPV", "TATAPOWER", "TATASTEEL", "TCS",
  "TECHM", "TITAN", "TORNTPHARM", "TRENT", "TVSMOTOR", "ULTRACEMCO", "UNIONBANK", "UNITDSPR",
  "VBL", "VEDL", "WIPRO", "ETERNAL", "ZYDUSLIFE"
];

// Set for quick constituent checking
const NIFTY_100_SET = new Set(NIFTY_100_SYMBOLS);

// In-memory fallback score map (symbol -> percent)
const inMemoryScores = new Map();

// Optional hook to notify feed service of seeded ticks
let onSeedTickCallback = null;
export function registerSeedCallback(cb) {
  onSeedTickCallback = cb;
}

export function getMoverScore(symbol) {
  if (!symbol) return null;
  const clean = symbol.replace(/\.NS$/, "").toUpperCase();
  return inMemoryScores.get(clean) ?? null;
}

// Default fallback lists for cold-start resilience
let cachedGainers = [
  "RELIANCE.NS", "TCS.NS", "HDFCBANK.NS", "INFY.NS", "ICICIBANK.NS",
  "ITC.NS", "SBIN.NS", "BHARTIARTL.NS", "KOTAKBANK.NS", "LT.NS"
];
let cachedLosers = [
  "TMPV.NS", "WIPRO.NS", "AXISBANK.NS", "HINDALCO.NS", "ADANIENT.NS",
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

  const clean = resolveToCleanSymbol(symbol);
  if (!clean || clean.startsWith("^") || isInstrumentKey(clean) || INDEX_SYMBOLS.has(clean)) {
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
 * Returns array of clean formatted symbols (e.g. ["RELIANCE.NS", "TCS.NS", ...])
 */
export async function getNSETopGainers(limit = 10) {
  try {
    if (redis && redis.status === "ready") {
      const topSymbols = await redis.zrevrange(LEADERBOARD_KEY, 0, limit * 2);
      if (topSymbols && topSymbols.length > 0) {
        const cleanList = [];
        for (const s of topSymbols) {
          const c = resolveToCleanSymbol(s);
          if (c && !isInstrumentKey(c) && !cleanList.includes(`${c}.NS`)) {
            cleanList.push(`${c}.NS`);
            if (cleanList.length >= limit) break;
          }
        }
        if (cleanList.length > 0) {
          cachedGainers = cleanList;
          return cachedGainers;
        }
      }
    }
  } catch (err) {
    // Fall back to memory
  }

  // In-memory fallback
  if (inMemoryScores.size > 0) {
    const cleanList = [];
    const sorted = [...inMemoryScores.entries()]
      .sort((a, b) => b[1] - a[1]);
    for (const [s] of sorted) {
      const c = resolveToCleanSymbol(s);
      if (c && !isInstrumentKey(c) && !cleanList.includes(`${c}.NS`)) {
        cleanList.push(`${c}.NS`);
        if (cleanList.length >= limit) break;
      }
    }
    if (cleanList.length > 0) {
      cachedGainers = cleanList;
      return cachedGainers;
    }
  }

  return cachedGainers.slice(0, limit);
}

/**
 * Fetch Top Losers (lowest percentage changes).
 * Returns array of clean formatted symbols (e.g. ["TATAMOTORS.NS", ...])
 */
export async function getNSETopLosers(limit = 10) {
  try {
    if (redis && redis.status === "ready") {
      const lowSymbols = await redis.zrange(LEADERBOARD_KEY, 0, limit * 2);
      if (lowSymbols && lowSymbols.length > 0) {
        const cleanList = [];
        for (const s of lowSymbols) {
          const c = resolveToCleanSymbol(s);
          if (c && !isInstrumentKey(c) && !cleanList.includes(`${c}.NS`)) {
            cleanList.push(`${c}.NS`);
            if (cleanList.length >= limit) break;
          }
        }
        if (cleanList.length > 0) {
          cachedLosers = cleanList;
          return cachedLosers;
        }
      }
    }
  } catch (err) {
    // Fall back to memory
  }

  // In-memory fallback
  if (inMemoryScores.size > 0) {
    const cleanList = [];
    const sorted = [...inMemoryScores.entries()]
      .sort((a, b) => a[1] - b[1]);
    for (const [s] of sorted) {
      const c = resolveToCleanSymbol(s);
      if (c && !isInstrumentKey(c) && !cleanList.includes(`${c}.NS`)) {
        cleanList.push(`${c}.NS`);
        if (cleanList.length >= limit) break;
      }
    }
    if (cleanList.length > 0) {
      cachedLosers = cleanList;
      return cachedLosers;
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
    let populatedCount = 0;

    if (redis && redis.status === "ready") {
      // Purge any raw instrument keys from previous runs
      await purgeInstrumentKeysFromLeaderboard(redis);

      // 1. Try reading from ticks:latest hash
      const snapshot = await redis.hgetall("ticks:latest");
      if (snapshot && Object.keys(snapshot).length > 0) {
        const pipeline = redis.pipeline();

        for (const [key, rawJson] of Object.entries(snapshot)) {
          try {
            const parsed = JSON.parse(rawJson);
            const sym = resolveToCleanSymbol(parsed.symbol || key);
            if (sym && !INDEX_SYMBOLS.has(sym) && !sym.startsWith("^") && !isInstrumentKey(sym)) {
              const ltp = parsed.ltp ?? parsed.price;
              const prev = parsed.prev_close;
              if (ltp != null && prev != null && prev !== 0) {
                const pct = Number((((ltp - prev) / prev) * 100).toFixed(2));
                pipeline.zadd(LEADERBOARD_KEY, pct, sym);
                inMemoryScores.set(sym, pct);
                populatedCount++;

                if (onSeedTickCallback) {
                  onSeedTickCallback({
                    symbol: sym,
                    symbolNS: `${sym}.NS`,
                    name: parsed.name || sym,
                    price: ltp,
                    ltp,
                    prev_close: prev,
                    change: parsed.change ?? Number((ltp - prev).toFixed(2)),
                    percent: pct,
                  });
                }
              }
            }
          } catch (_) {}
        }

        if (populatedCount > 0) {
          await pipeline.exec();
          console.log(`🚀 [Leaderboard] Seeded ${populatedCount} stocks from Redis ticks:latest snapshot`);
        }
      }
    }

    // 2. Fallback or augment: Seed first 40 constituents via MultiStockYahoo if under-populated
    if (populatedCount < 10 || inMemoryScores.size < 10) {
      const seedQuotes = await MultiStockYahoo(NIFTY_100_SYMBOLS.slice(0, 40));
      if (seedQuotes && seedQuotes.length > 0) {
        for (const q of seedQuotes) {
          if (q.symbol && q.percent != null) {
            await updateMoverScore(q.symbol, q.percent);
            if (onSeedTickCallback) {
              onSeedTickCallback(q);
            }
          }
        }
        console.log(`🚀 [Leaderboard] Seeded ${seedQuotes.length} stocks from Yahoo quote snapshot`);
      }
    }
  } catch (err) {
    console.warn("⚠️ [Leaderboard] Cold-start seed warning:", err.message);
  }
}

// Automatically trigger initial seeding in background
setTimeout(() => {
  seedLeaderboard().catch(() => {});
}, 500);
