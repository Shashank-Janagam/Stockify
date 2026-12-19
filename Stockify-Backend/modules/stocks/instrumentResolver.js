// modules/stocks/instrumentResolver.js
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const keyToSymbolMap = new Map();
const symbolToKeyMap = new Map();
const keyToNameMap = new Map();

function findSubscriptionsPath() {
  const candidates = [
    path.resolve(__dirname, "../../subscriptions.json"),
    path.resolve(process.cwd(), "subscriptions.json"),
    path.resolve(__dirname, "../../../simulate/subscriptions.json"),
    path.resolve(__dirname, "../../../Upstox-Backend/subscriptions.json"),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function loadMap() {
  try {
    const filePath = findSubscriptionsPath();
    if (!filePath) {
      console.warn("⚠️ [instrumentResolver] subscriptions.json not found");
      return;
    }
    const raw = fs.readFileSync(filePath, "utf-8");
    const json = JSON.parse(raw);
    const items = Array.isArray(json) ? json : json.instruments || [];

    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      const key = (item.instrument_key || item.key || "").trim();
      const sym = (item.symbol || item.trading_symbol || "").trim().toUpperCase();
      const name = (item.name || sym).trim();

      if (key && sym) {
        keyToSymbolMap.set(key, sym);
        symbolToKeyMap.set(sym, key);
      }
      if (key && name) {
        keyToNameMap.set(key, name);
      }
    }
    console.log(`✅ [instrumentResolver] Loaded ${keyToSymbolMap.size} instrument mappings`);
  } catch (err) {
    console.error("❌ [instrumentResolver] Load error:", err.message);
  }
}

// Initialize on module import
loadMap();

/**
 * Returns true if the string is an exchange instrument key (e.g. NSE_EQ|INE095A01012).
 */
export function isInstrumentKey(str) {
  if (!str || typeof str !== "string") return false;
  return str.includes("|") || str.startsWith("NSE_EQ") || str.startsWith("BSE_EQ");
}

/**
 * Resolves any symbol or instrument key to a clean equity ticker symbol.
 * Example:
 *   "NSE_EQ|INE095A01012" -> "INDUSINDBK"
 *   "NSE_EQ|INE585B01010" -> "MARUTI"
 *   "RELIANCE.NS"         -> "RELIANCE"
 *   "^NSEI"               -> "^NSEI"
 */
export function resolveToCleanSymbol(input) {
  if (!input || typeof input !== "string") return "";

  const trimmed = input.trim();

  // If it's an instrument key like NSE_EQ|INE...
  if (isInstrumentKey(trimmed)) {
    if (keyToSymbolMap.has(trimmed)) {
      return keyToSymbolMap.get(trimmed);
    }
    // Try upper
    const up = trimmed.toUpperCase();
    if (keyToSymbolMap.has(up)) {
      return keyToSymbolMap.get(up);
    }
    // Fallback: extract portion after pipe if not ISIN
    const parts = trimmed.split("|");
    const after = parts[parts.length - 1];
    if (!after.startsWith("INE") && !after.startsWith("INF")) {
      return after.toUpperCase();
    }
  }

  // Strip .NS or .BO suffix
  return trimmed.replace(/\.NS$/i, "").replace(/\.BO$/i, "").toUpperCase();
}

const YAHOO_TICKER_ALIASES = {
  "ZOMATO": "ETERNAL.NS",
  "ZOMOTO": "ETERNAL.NS",
  "TATAMOTORS": "TMPV.NS",
};

/**
 * Maps any stock/index symbol to a valid Yahoo Finance ticker,
 * handling renamed/demerged NSE symbols (e.g. ZOMATO -> ETERNAL.NS, TATAMOTORS -> TMPV.NS).
 */
export function mapToYahooSymbol(symbol) {
  if (!symbol) return "";
  const raw = String(symbol).trim().toUpperCase();
  const clean = raw.replace(/\.NS$/i, "").replace(/\.BO$/i, "");

  if (["^NSEI", "NIFTY", "NIFTY 50", "NIFTY50", "NIFTY_50", "NSE"].includes(clean)) return "^NSEI";
  if (["^NSEBANK", "BANKNIFTY", "NIFTY BANK", "NIFTYBANK", "NIFTY_BANK"].includes(clean)) return "^NSEBANK";
  if (["^BSESN", "SENSEX", "BSE SENSEX", "BSESN"].includes(clean)) return "^BSESN";
  if (["^CNXFIN", "FINNIFTY", "NIFTY FIN SERVICE", "NIFTY_FIN_SERVICE"].includes(clean)) return "^CNXFIN";
  if (["^CNXIT", "NIFTY IT", "NIFTY_IT", "NIFTYIT", "CNXIT"].includes(clean)) return "^CNXIT";
  if (["MIDCPNIFTY", "NIFTY_MIDCAP_100"].includes(clean)) return "NIFTY_MIDCAP_100.NS";

  if (YAHOO_TICKER_ALIASES[clean]) {
    return YAHOO_TICKER_ALIASES[clean];
  }

  if (raw.startsWith("^") || raw.endsWith(".NS") || raw.endsWith(".BO")) {
    return raw;
  }
  return `${clean}.NS`;
}

/**
 * Resolves instrument key or symbol to company name.
 */
export function resolveCompanyName(input, fallback = "") {
  if (!input || typeof input !== "string") return fallback;
  const trimmed = input.trim();
  if (keyToNameMap.has(trimmed)) return keyToNameMap.get(trimmed);
  const clean = resolveToCleanSymbol(trimmed);
  const key = symbolToKeyMap.get(clean);
  if (key && keyToNameMap.has(key)) return keyToNameMap.get(key);
  return fallback || clean;
}

/**
 * Purges all raw instrument keys (NSE_EQ|... or containing '|') from Redis leaderboard
 */
export async function purgeInstrumentKeysFromLeaderboard(redis) {
  if (!redis || redis.status !== "ready") return;
  try {
    const allMembers = await redis.zrange("movers:leaderboard", 0, -1, "WITHSCORES");
    const toRemove = [];
    const toReAdd = [];

    for (let i = 0; i < allMembers.length; i += 2) {
      const member = allMembers[i];
      const score = parseFloat(allMembers[i + 1]);

      if (isInstrumentKey(member)) {
        toRemove.push(member);
        const resolved = resolveToCleanSymbol(member);
        if (resolved && !isInstrumentKey(resolved)) {
          toReAdd.push({ sym: resolved, score });
        }
      }
    }

    if (toRemove.length > 0) {
      await redis.zrem("movers:leaderboard", ...toRemove);
      console.log(`🧹 [instrumentResolver] Purged ${toRemove.length} raw instrument keys from movers:leaderboard`);
    }

    if (toReAdd.length > 0) {
      const pipeline = redis.pipeline();
      for (const item of toReAdd) {
        pipeline.zadd("movers:leaderboard", item.score, item.sym);
      }
      await pipeline.exec();
      console.log(`✨ [instrumentResolver] Re-added ${toReAdd.length} resolved clean symbols to movers:leaderboard`);
    }
  } catch (err) {
    console.warn("⚠️ [instrumentResolver] Purge warning:", err.message);
  }
}
