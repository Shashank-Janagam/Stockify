/**
 * upstoxFeed.service.js  (Redis pub/sub edition)
 *
 * Drop-in replacement for the old WebSocket-based feed service.
 * Now consumes tick data from the upstox-feed microservice via Redis pub/sub
 * instead of connecting directly to the Upstox Market Data WebSocket.
 *
 * PUBLIC API IS UNCHANGED — wsManager.js needs zero modifications:
 *   upstoxFeedService.subscribe(symbols)
 *   upstoxFeedService.unsubscribe(symbols)
 *   upstoxFeedService.getTick(symbol)
 *   upstoxFeedService.getTicks(symbols)
 *   upstoxFeedService.onTick(callback) → returns unsubscribe fn
 *   upstoxFeedService.isConnected       (boolean)
 *   upstoxFeedService.isMarketLive()
 *
 * Redis contract with upstox-feed service:
 *   PUBLISH  upstox:control  { action, serviceId, symbols }
 *   SUBSCRIBE ticks:<instrument_key>  → LIVE_TICK JSON
 *   GET      ticks:latest (hash)      → snapshot cache
 *
 * Symbol resolution:
 *   - wsManager passes display symbols like "RELIANCE", "^NSEI", "TCS.NS"
 *   - We publish those directly to the feed service (it resolves via subscriptions.json)
 *   - We also subscribe to ticks:* channels after getting the instrument_key from /api/resolve
 */

import redis, { getSubscriber } from "../../cache/redisClient.js";
import YahooFinance from "yahoo-finance2";
import axios from "axios";
import { updateMoverScore, registerSeedCallback } from "../stocks/multiCurrentMovers.js";
import { resolveToCleanSymbol, resolveCompanyName, isInstrumentKey, mapToYahooSymbol } from "../stocks/instrumentResolver.js";

const yahooFinance = new YahooFinance({ suppressNotices: ["yahooSurvey"] });

const REDIS_URL       = process.env.REDIS_URL;
const FEED_API_URL    = process.env.FEED_API_URL || "http://localhost:4141";
const CONTROL_CHANNEL = "upstox:control";
const SERVICE_ID      = "stockify-backend";
const HEARTBEAT_TTL   = 15_000; // ms

class UpstoxFeedService {
  constructor() {
    // Public state
    this.isConnected = false;

    // Internal state
    this._pub         = null;   // Redis publisher
    this._sub         = null;   // Redis subscriber
    this._ready       = false;

    // symbol (clean, no .NS) → tick payload
    this.latestTicks  = new Map();

    // Ref-counted: clean symbol → number of active wsManager subscribers
    this.symbolRefCounts = new Map();

    // clean symbol → instrument_key (resolved via REST)
    this._symbolToKey = new Map();
    // instrument_key → clean symbol (reverse)
    this._keyToSymbol = new Map();




    // Tick listeners registered by wsManager
    this.listeners    = new Set();

    // Debounced unsubscription timers (cleanSymbol -> timerId) to avoid thrashing during page transitions
    this._pendingUnsubTimers = new Map();

    // Yahoo fallback
    this.offlinePricesFetched = new Set();
    this.isPolling    = false;
    this.pollInterval = setInterval(() => this.fallbackPolling(), 5000);

    registerSeedCallback((tick) => this.setTickFallback(tick.symbol, tick));

    this._init();
  }

  setTickFallback(symbol, tickData) {
    if (!symbol || !tickData) return;
    const clean = resolveToCleanSymbol(symbol);
    if (!clean || isInstrumentKey(clean)) return;

    const existing = this.latestTicks.get(clean);
    if (!existing || existing.price == null) {
      const displayName = resolveCompanyName(tickData.instrument_key || clean, tickData.name || clean);
      const formatted = {
        symbol: clean,
        symbolNS: `${clean}.NS`,
        name: displayName,
        instrument_key: tickData.instrument_key || "",
        price: tickData.price ?? tickData.ltp ?? null,
        ltp: tickData.price ?? tickData.ltp ?? null,
        prev_close: tickData.prev_close ?? null,
        open: tickData.open ?? null,
        high: tickData.high ?? null,
        low: tickData.low ?? null,
        close: tickData.close ?? tickData.price ?? null,
        change: tickData.change ?? 0,
        percent: tickData.percent ?? 0,
        timestamp: tickData.timestamp ?? null,
      };
      this.latestTicks.set(clean, formatted);
      this.latestTicks.set(`${clean}.NS`, formatted);
    }
  }

  // ── Connection lifecycle ──────────────────────────────────────────────────

  connect() {
    if (!this._ready) {
      return this._init();
    }
  }

  // ── Init ──────────────────────────────────────────────────────────────────

  async _init() {
    if (!REDIS_URL) {
      console.error("❌ [UpstoxFeedService] REDIS_URL not set — ticks will use Yahoo fallback only");
      return;
    }

    try {
      if (this._sub) return;
      this._pub = redis;
      this._sub = getSubscriber();
      this._sub.on("pmessage", (pattern, channel, message) => {
        if (pattern === "ticks:*") this._handleTick(message);
      });

      let listening = false;
      const refresh = () => {
        const ready = listening && this._pub.status === "ready" && this._sub.status === "ready";
        if (this._ready === ready) return;
        this._ready = this.isConnected = ready;
        if (!ready) return;
        this._heartbeat();
        if (this.depthRefCounts.size) {
          this._control({action: "subscribe", serviceId: SERVICE_ID + ":depth",
            symbols: [...this.depthRefCounts.keys()], mode: "full"}).catch(() => {});
        }
        const pending = [...this.symbolRefCounts.keys()];
        if (pending.length) this._redisSubscribe(pending).catch(() =>
          console.error("[UpstoxFeed] Unable to restore symbol subscriptions"));
      };
      const subscribeTicks = () => {
        this._sub.psubscribe("ticks:*").then(() => {
          listening = true;
          refresh();
        }).catch(() => console.error("[UpstoxFeed] Tick subscription failed"));
      };
      this._pub.on("ready", refresh);
      this._pub.on("close", refresh);
      this._sub.on("close", () => { listening = false; refresh(); });
      this._sub.on("ready", subscribeTicks);
      if (this._sub.status === "ready") subscribeTicks();
      setInterval(() => this._heartbeat(), HEARTBEAT_TTL);
    } catch (err) {
      console.error("❌ [UpstoxFeedService] Redis init failed:", err.message);
    }
  }

  // ── Tick handler ──────────────────────────────────────────────────────────

  _handleTick(message) {
    try {
      const parsed = JSON.parse(message);
      const rawSymbol = parsed.symbol || parsed.instrument_key || "";
      let cleanSymbol = resolveToCleanSymbol(rawSymbol);

      // If still looks like an instrument key, try resolving via instrument_key
      if (!cleanSymbol || isInstrumentKey(cleanSymbol)) {
        if (parsed.instrument_key) {
          cleanSymbol = resolveToCleanSymbol(parsed.instrument_key);
        }
      }
      if (!cleanSymbol || isInstrumentKey(cleanSymbol)) {
        return; // drop raw exchange internal keys
      }

      const displayName = resolveCompanyName(parsed.instrument_key || cleanSymbol, parsed.name || cleanSymbol);

      const tickData = {
        symbol:       cleanSymbol,
        symbolNS:     `${cleanSymbol}.NS`,
        name:         displayName,
        instrument_key: parsed.instrument_key || "",
        price:        parsed.ltp ?? null,
        ltp:          parsed.ltp ?? null,
        prev_close:   parsed.prev_close ?? null,
        open:         parsed.open ?? null,
        high:         parsed.high ?? null,
        low:          parsed.low ?? null,
        close:        parsed.close ?? null,
        change:       parsed.ltp && parsed.prev_close
                        ? Number((parsed.ltp - parsed.prev_close).toFixed(2))
                        : 0,
        percent:      parsed.ltp && parsed.prev_close && parsed.prev_close !== 0
                        ? Number((((parsed.ltp - parsed.prev_close) / parsed.prev_close) * 100).toFixed(2))
                        : 0,
        timestamp:    parsed.timestamp ?? null,
      };

      const previous = this.latestTicks.get(cleanSymbol);
      if (previous?.timestamp && tickData.timestamp &&
          new Date(previous.timestamp) > new Date(tickData.timestamp)) return;
      if (Object.hasOwn(parsed, "depth")) {
        if (parsed.depth) this.latestDepth.set(cleanSymbol, parsed.depth);
        else this.latestDepth.delete(cleanSymbol);
      }
      this.latestTicks.set(cleanSymbol, tickData);
      this.latestTicks.set(`${cleanSymbol}.NS`, tickData);
      if (parsed.instrument_key) {
        this.latestTicks.set(parsed.instrument_key, tickData);
      }

      // Alias index symbols so any lookup finds them
      const aliases = {
        "^NSEI": ["NIFTY", "NIFTY 50", "NIFTY50", "NSE"],
        "NIFTY": ["^NSEI", "NIFTY 50"],
        "NIFTY 50": ["^NSEI", "NIFTY"],
        "^BSESN": ["SENSEX", "BSESN"],
        "SENSEX": ["^BSESN", "BSESN"],
        "^NSEBANK": ["BANKNIFTY", "NIFTY BANK"],
        "BANKNIFTY": ["^NSEBANK", "NIFTY BANK"],
        "FINNIFTY": ["NIFTY_FIN_SERVICE", "NIFTY FIN SERVICE"],
        "NIFTY_FIN_SERVICE": ["FINNIFTY", "NIFTY FIN SERVICE"],
        "MIDCPNIFTY": ["NIFTY_MIDCAP_100", "NIFTY MID SELECT"],
        "NIFTY_MIDCAP_100": ["MIDCPNIFTY", "NIFTY MID SELECT"]
      };
      if (aliases[cleanSymbol]) {
        aliases[cleanSymbol].forEach(alias => {
          this.latestTicks.set(alias, tickData);
          this.latestTicks.set(`${alias}.NS`, tickData);
        });
      }

      // Update real-time movers leaderboard for equities
      if (tickData.percent != null && !cleanSymbol.startsWith("^")) {
        updateMoverScore(cleanSymbol, tickData.percent);
      }

      this.listeners.forEach((cb) => { try { cb(tickData); } catch {} });
    } catch {}
  }

  // ── subscribe / unsubscribe (called by wsManager) ─────────────────────────

  subscribe(symbols = []) {
    if (!Array.isArray(symbols) || symbols.length === 0) return;

    const toSubscribe = [];
    symbols.forEach((sym) => {
      if (!sym) return;
      const clean = sym.replace(/\.NS$/, "").toUpperCase();

      // If this symbol was queued for release during a page transition, cancel the unsubscription!
      if (this._pendingUnsubTimers.has(clean)) {
        clearTimeout(this._pendingUnsubTimers.get(clean));
        this._pendingUnsubTimers.delete(clean);
      }

      const prev = this.symbolRefCounts.get(clean) || 0;
      this.symbolRefCounts.set(clean, prev + 1);

      // Always re-subscribe and fetch fresh snapshot for zero latency
      toSubscribe.push(clean);
    });

    if (toSubscribe.length > 0) {
      console.log(`📡 [UpstoxFeedService] Subscribing via Redis: ${toSubscribe.join(", ")}`);
      this._redisSubscribe(toSubscribe).catch(() => {});
    }
  }

  unsubscribe(symbols = []) {
    if (!Array.isArray(symbols) || symbols.length === 0) return;

    symbols.forEach((sym) => {
      if (!sym) return;
      const clean = sym.replace(/\.NS$/, "").toUpperCase();
      const prev = this.symbolRefCounts.get(clean) || 0;

      if (prev <= 1) {
        this.symbolRefCounts.delete(clean);

        // NOTE: We deliberately DO NOT delete this.latestTicks!
        // Keeping latestTicks in RAM ensures instant 0ms price rendering
        // whenever the user navigates back or opens the stock page.

        // Cancel any existing timer for this symbol
        if (this._pendingUnsubTimers.has(clean)) {
          clearTimeout(this._pendingUnsubTimers.get(clean));
        }

        // Grace period (5 seconds): don't immediately drop Upstox / Redis feed.
        // If the user navigates from Explore directly to this stock page,
        // the stock page will re-subscribe within ~50ms and cancel this timer seamlessly.
        const timer = setTimeout(() => {
          this._pendingUnsubTimers.delete(clean);
          const currentCount = this.symbolRefCounts.get(clean) || 0;
          if (currentCount <= 0) {
            console.log(`📴 [UpstoxFeedService] Grace period ended. Releasing via Redis: ${clean}`);
            this._redisUnsubscribe([clean]).catch(() => {});
          }
        }, 5000);

        this._pendingUnsubTimers.set(clean, timer);
      } else {
        this.symbolRefCounts.set(clean, prev - 1);
      }
    });
  }

  // ── Redis pub/sub helpers ─────────────────────────────────────────────────

  /**
   * Tell the feed service to subscribe these symbols for us,
   * then subscribe to their Redis tick channels.
   */
  async _redisSubscribe(cleanSymbols) {
    if (!this._ready) return;

    // 1. Tell the feed service we want these
    await this._control({ action: "subscribe", serviceId: SERVICE_ID, symbols: cleanSymbols });

    // 2. Resolve instrument keys in background batches so this function returns immediately
    (async () => {
      const BATCH_SIZE = 10;
      for (let i = 0; i < cleanSymbols.length; i += BATCH_SIZE) {
        const batch = cleanSymbols.slice(i, i + BATCH_SIZE);
        await Promise.allSettled(
          batch.map(async (sym) => {
            const key = await this._resolveKey(sym);
            if (key) {
              this._fetchSnapshot(key).catch(() => {});
            }
          })
        );
      }
    })().catch(() => {});
  }

  /**
   * Fetches the latest cached snapshot for an instrument key from the feed service
   * and dispatches it as an immediate tick.
   */
  async _fetchSnapshot(instrumentKey) {
    try {
      const { data } = await axios.get(
        `${FEED_API_URL}/api/snapshot/${encodeURIComponent(instrumentKey)}`,
        { timeout: 3000 }
      );
      if (data && data.ltp) {
        this._handleTick(JSON.stringify(data));
      }
    } catch {}
  }

  /**
   * Tell the feed service to unsubscribe these symbols.
   * We keep the Redis channel subscribed if the channel resolves to an
   * instrument key still referenced by other symbols (edge case — safe to leave).
   */
  async _redisUnsubscribe(cleanSymbols) {
    if (!this._ready) return;
    await this._control({ action: "unsubscribe", serviceId: SERVICE_ID, symbols: cleanSymbols });

    // The pattern subscription covers all ticks. Release local symbol mappings.
    for (const sym of cleanSymbols) {
      const key = this._symbolToKey.get(sym);
      if (key) {
        this._symbolToKey.delete(sym);
        this._keyToSymbol.delete(key);
      }
    }
  }

  async _control(msg) {
    if (!this._pub) return;
    await this._pub.publish(CONTROL_CHANNEL, JSON.stringify(msg));
  }

  async _heartbeat() {
    if (!this._ready) return;
    if (this.depthRefCounts.size) {
      await this._control({action: "heartbeat", serviceId: SERVICE_ID + ":depth"}).catch(() => {});
    }
    await this._control({ action: "heartbeat", serviceId: SERVICE_ID })
      .catch(() => console.error("[UpstoxFeed] Heartbeat failed"));
  }

  /**
   * Resolve a clean symbol (e.g. "RELIANCE") to its instrument_key
   * by calling the feed service REST API.
   * Result is cached in _symbolToKey.
   */
  async _resolveKey(cleanSymbol) {
    if (this._symbolToKey.has(cleanSymbol)) return this._symbolToKey.get(cleanSymbol);

    try {
      const { data } = await axios.get(
        `${FEED_API_URL}/api/resolve/${encodeURIComponent(cleanSymbol)}`,
        { timeout: 3000 }
      );
      if (data.found && data.instrument_key) {
        this._symbolToKey.set(cleanSymbol, data.instrument_key);
        this._keyToSymbol.set(data.instrument_key, cleanSymbol);
        return data.instrument_key;
      }
    } catch {}

    return null;
  }

  depthRefCounts = new Map();
  latestDepth = new Map();

  subscribeDepth(symbol) {
    const clean = symbol.toUpperCase().replace(/\.NS$/, "");
    const count = this.depthRefCounts.get(clean) || 0;
    this.depthRefCounts.set(clean, count + 1);
    if (!count) {
      this.subscribe([clean]);
      this._control({action: "heartbeat", serviceId: SERVICE_ID + ":depth"}).catch(() => {});
      this._control({action: "subscribe", serviceId: SERVICE_ID + ":depth",
        symbols: [clean], mode: "full"}).catch(() => {});
    }
  }

  unsubscribeDepth(symbol) {
    const clean = symbol.toUpperCase().replace(/\.NS$/, "");
    const count = this.depthRefCounts.get(clean) || 0;
    if (count > 1) this.depthRefCounts.set(clean, count - 1);
    else if (count) {
      this.depthRefCounts.delete(clean);
      this._control({action: "unsubscribe", serviceId: SERVICE_ID + ":depth", symbols: [clean]}).catch(() => {});
      this.unsubscribe([clean]);
    }
  }

  getDepth(symbol) {
    return this.latestDepth.get(symbol.toUpperCase().replace(/\.NS$/, "")) ?? null;
  }

  // ── Tick accessors ────────────────────────────────────────────────────────

  getTick(symbol) {
    if (!symbol) return null;
    const clean = symbol.replace(/\.NS$/, "").toUpperCase();
    if (this.latestTicks.has(clean)) return this.latestTicks.get(clean);
    if (this.latestTicks.has(`${clean}.NS`)) return this.latestTicks.get(`${clean}.NS`);

    // Check index alias map
    const aliasMap = {
      "^NSEI": ["NIFTY 50", "NIFTY", "NSE"],
      "NIFTY": ["^NSEI", "NIFTY 50"],
      "NIFTY 50": ["^NSEI", "NIFTY"],
      "^BSESN": ["SENSEX", "BSESN"],
      "SENSEX": ["^BSESN", "BSESN"],
      "^NSEBANK": ["BANKNIFTY", "NIFTY BANK"],
      "BANKNIFTY": ["^NSEBANK", "NIFTY BANK"],
      "FINNIFTY": ["NIFTY_FIN_SERVICE", "NIFTY FIN SERVICE"],
      "NIFTY_FIN_SERVICE": ["FINNIFTY", "NIFTY FIN SERVICE"],
      "MIDCPNIFTY": ["NIFTY_MIDCAP_100", "NIFTY MID SELECT"],
      "NIFTY_MIDCAP_100": ["MIDCPNIFTY", "NIFTY MID SELECT"]
    };
    if (aliasMap[clean]) {
      for (const a of aliasMap[clean]) {
        if (this.latestTicks.has(a)) return this.latestTicks.get(a);
        if (this.latestTicks.has(`${a}.NS`)) return this.latestTicks.get(`${a}.NS`);
      }
    }
    return null;
  }

  getTicks(symbols = []) {
    return symbols.map((s) => this.getTick(s)).filter(Boolean);
  }

  onTick(callback) {
    if (typeof callback === "function") this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }

  // ── Market hours helper (unchanged) ───────────────────────────────────────

  isMarketLive() {
    const now = new Date();
    const utc = now.getTime() + now.getTimezoneOffset() * 60000;
    const ist = new Date(utc + 3600000 * 5.5);
    const day = ist.getDay();
    if (day === 0 || day === 6) return false;
    const mins = ist.getHours() * 60 + ist.getMinutes();
    return mins >= 9 * 60 + 15 && mins <= 15 * 60 + 30;
  }

  // ── Yahoo fallback (used when market is offline or Redis has missing ticks) ──

  async fallbackPolling() {
    if (this.isPolling) return;
    this.isPolling = true;
    try {
      const activeSymbols = [...this.symbolRefCounts.keys()].filter(
        (s) => this.symbolRefCounts.get(s) > 0
      );
      if (activeSymbols.length === 0) return;

      const marketLive = this.isMarketLive();
      if (!marketLive) {
        const toFetch = activeSymbols.filter((s) => !this.offlinePricesFetched.has(s));
        if (toFetch.length > 0) {
          toFetch.forEach((s) => this.offlinePricesFetched.add(s));
          console.log(`🌙 [UpstoxFeedService] Market offline. Fetching Yahoo for: ${toFetch.join(", ")}`);
          await this.fetchYahooPrices(toFetch);
        }
      } else {
        this.offlinePricesFetched.clear();
        // Check for any active symbols that have no live tick in RAM yet (e.g. indices or newly subscribed)
        const missingTicks = activeSymbols.filter((s) => {
          const tick = this.getTick(s);
          return !tick || tick.price == null;
        });
        if (missingTicks.length > 0) {
          await this.fetchYahooPrices(missingTicks);
        }
        // Only poll Yahoo if Redis/feed is not delivering ticks
        if (!this.isConnected) {
          await this.fetchYahooPrices(activeSymbols);
        }
      }
    } finally {
      this.isPolling = false;
    }
  }

  // Concurrent holdings snapshots and the fallback poll can request the same stock.
  quoteRequests = new Map();

  async fetchYahooPrices(symbols) {
    const unique = [...new Set(symbols.map(s => s.toUpperCase().replace(/\.NS$/, "")))];
    const missing = unique.filter(s => !this.quoteRequests.has(s));
    if (missing.length) {
      const request = this.loadYahooPrices(missing).finally(() => {
        for (const s of missing) this.quoteRequests.delete(s);
      });
      for (const s of missing) this.quoteRequests.set(s, request);
    }
    await Promise.all(new Set(unique.map(s => this.quoteRequests.get(s))));
  }

  async loadYahooPrices(symbols) {
    try {
      const queries = symbols.map((s) => mapToYahooSymbol(s));

      let results = [];
      try {
        const quotes = await yahooFinance.quote(queries);
        results = Array.isArray(quotes) ? quotes : quotes ? [quotes] : [];
      } catch {
        const settled = await Promise.allSettled(
          queries.map((q) => yahooFinance.quote(q).catch(() => null))
        );
        results = settled.filter((r) => r.status === "fulfilled" && r.value).map((r) => r.value);
      }

      results.forEach((quote) => {
        if (!quote?.symbol) return;
        const cleanSymbol = quote.symbol.replace(/\.NS$/, "").toUpperCase();
        const existing = this.latestTicks.get(cleanSymbol);
        if (!(quote.regularMarketPrice > 0)) return;
        if (existing?.price > 0 && existing.timestamp &&
            (!quote.regularMarketTime || new Date(existing.timestamp) > new Date(quote.regularMarketTime))) return;
        const tickData = {
          symbol:       cleanSymbol,
          symbolNS:     `${cleanSymbol}.NS`,
          name:         quote.shortName || cleanSymbol,
          instrument_key: "",
          price:        quote.regularMarketPrice ?? null,
          ltp:          quote.regularMarketPrice ?? null,
          prev_close:   quote.regularMarketPreviousClose ?? null,
          open:         quote.regularMarketOpen ?? null,
          high:         quote.regularMarketDayHigh ?? null,
          low:          quote.regularMarketDayLow ?? null,
          close:        quote.regularMarketPrice ?? null,
          change:       quote.regularMarketChange ?? 0,
          percent:      quote.regularMarketChangePercent ?? 0,
          timestamp:    quote.regularMarketTime ?? null,
        };
        this.latestTicks.set(cleanSymbol, tickData);
        this.latestTicks.set(`${cleanSymbol}.NS`, tickData);

        // Update real-time movers leaderboard for equities
        if (tickData.percent != null && !cleanSymbol.startsWith("^")) {
          updateMoverScore(cleanSymbol, tickData.percent);
        }

        // Alias index symbols
        const aliases = {
          "^NSEI": ["NIFTY", "NIFTY 50", "NIFTY50", "NSE"],
          "^BSESN": ["SENSEX", "BSESN"],
          "^NSEBANK": ["BANKNIFTY", "NIFTY BANK"],
          "^CNXFIN": ["FINNIFTY", "NIFTY_FIN_SERVICE", "NIFTY FIN SERVICE"],
          "NIFTY_MIDCAP_100": ["MIDCPNIFTY", "NIFTY MID SELECT"]
        };
        if (aliases[cleanSymbol]) {
          aliases[cleanSymbol].forEach(alias => {
            this.latestTicks.set(alias, tickData);
            this.latestTicks.set(`${alias}.NS`, tickData);
          });
        }

        this.listeners.forEach((cb) => { try { cb(tickData); } catch {} });
      });
    } catch (err) {
      console.warn("⚠️ [YahooPolling] Warning fetching prices:", err.message);
    }
  }
}

export const upstoxFeedService = new UpstoxFeedService();
