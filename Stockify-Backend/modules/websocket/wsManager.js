
import { WebSocketServer } from "ws";
import admin from "../../Middleware/admin.js";
import { getYahooIndiaHistory } from "../stocks/yahooIndiaHistory.service.js";
import { getYahooIndiaQuote } from "../stocks/yahooIndiaQuote.service.js";
import { getDb } from "../../db/mongo.js";
import { db } from "../../db/sql.js";
import { getNSETopGainers, getNSETopLosers, NIFTY_100_SYMBOLS, getMoverScore, seedLeaderboard } from "../stocks/multiCurrentMovers.js";
import { resolveToCleanSymbol, resolveCompanyName, isInstrumentKey } from "../stocks/instrumentResolver.js";
import { upstoxFeedService } from "./upstoxFeed.service.js";
import { getSubscriber } from "../../cache/redisClient.js";
import { sendPushToUser } from "../notifications/webPush.service.js";
import { syncUserAgentsAfterManualSell } from "../agents/agentOrders.js";

// We'll need these from holdings.js, so we should export them there or duplicate/refactor
// For speed, let's assume we can refactor holdings.js to export its logic

let holdingsService = null;

export function setHoldingsService(service) {
  holdingsService = service;
}

export  class WebSocketManager {
  constructor(server) {
    this.wss = new WebSocketServer({ noServer: true });
    this.clients = new Map();
    this.exploreSubscribers = new Set();
    this.lastExploreData = null;
    // Tracks currently-subscribed Upstox symbols for the Explore feed
    this.exploreSymbolsActive = new Set();
    // Shared tick listener for Explore (registered once, removed when last subscriber leaves)
    this._exploreTickUnsubscribe = null;
    // Cached mover lists (refreshed every 5 min by _refreshMoverLists)
    this._moverListsCache = { mostTraded: [], movers: [], losers: [] };
    this._moverRefreshTimer = null;

    // Indices shared broadcast
    this.indicesSubscribers = new Set();
    this._indicesTickUnsubscribe = null;
    this.lastIndicesData = null;
    this.INDICES = [
      { symbol: "^NSEI",             label: "NIFTY 50" },
      { symbol: "^BSESN",            label: "SENSEX" },
      { symbol: "^NSEBANK",          label: "BANKNIFTY" },
      { symbol: "NIFTY_FIN_SERVICE", label: "FINNIFTY" },
      { symbol: "NIFTY_MIDCAP_100",  label: "MIDCPNIFTY" },
    ];

    try {
      this.redisSub = getSubscriber();
      const subscribeEvents = () => {
        this.redisSub.subscribe("NEW_STOPLOSS", "UPDATE_STOPLOSS", "CANCEL_STOPLOSS", "ORDER_EXECUTED", "ORDER_FAILED", "IN_APP_ALERT", "ALERT_TRIGGERED")
          .catch(() => console.error("[Redis/events] Notification subscription failed"));
      };
      this.redisSub.on("ready", subscribeEvents);
      if (this.redisSub.status === "ready") subscribeEvents();
      this.redisSub.on("message", (channel, message) => {
        if (["NEW_STOPLOSS", "UPDATE_STOPLOSS", "CANCEL_STOPLOSS"].includes(channel)) {
          try { holdingsService?.holdingStream.invalidate(JSON.parse(message).userId); }
          catch (err) { console.warn("Invalid stop update:", err.message); }
          return;
        }
        if (channel === "ORDER_EXECUTED") {
          try {
            const data = JSON.parse(message);
            const { userId, symbol, stockName, category, isStoploss, side, quantity, price, orderId, tradeId, orderType, realizedPnl } = data;
            holdingsService?.holdingStream.invalidate(userId);
            const stoplossTriggered = isStoploss === true || (category && String(category).toUpperCase() === "STOPLOSS");

            // Native OS push notification (Windows / Android / iOS notification bar)
            const totalValue = Number(quantity || 0) * Number(price || 0);
            const cleanSym = String(symbol || "").replace(/\.(NS|BO)$/i, "");
            const isSell = String(side || "").toUpperCase() === "SELL";
            // Keep AEGIS agents in sync when the user sells shares manually outside the agent
            if (isSell && String(category || "").toUpperCase() !== "AEGIS_AGENT") {
              syncUserAgentsAfterManualSell(getDb(), userId, symbol).catch(() => {});
            }
            const hasPnl = isSell && realizedPnl != null && Number.isFinite(Number(realizedPnl));
            const pnlVal = hasPnl ? Number(realizedPnl) : 0;
            const pnlLine = hasPnl
              ? ` · P&L ${pnlVal >= 0 ? "+" : "-"}₹${Math.abs(pnlVal).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
              : "";
            sendPushToUser(userId, {
              title: `${stoplossTriggered ? "Stoploss Triggered" : "Order Executed"} · ${cleanSym}`,
              body: `${side} ${quantity} share${Number(quantity) === 1 ? "" : "s"} @ ₹${Number(price || 0).toFixed(2)}\nTotal ₹${totalValue.toLocaleString("en-IN", { maximumFractionDigits: 2 })}${pnlLine}`,
              symbol: cleanSym,
              url: "/portfolio",
              tag: `order-${orderId || cleanSym}`,
              actionLabel: "View Portfolio",
            }).catch(() => {});

            this.clients.forEach((client, ws) => {
              if (String(client.sqlUserId) === String(userId) || String(client.userId) === String(userId)) {
                if (ws.readyState === ws.OPEN) {
                  ws.send(JSON.stringify({
                    type: "ORDER_EXECUTED",
                    symbol,
                    stockName: stockName || symbol,
                    category: category || "REGULAR",
                    isStoploss: !!stoplossTriggered,
                    side,
                    quantity,
                    price,
                    orderId,
                    tradeId,
                    orderType: orderType || "Market",
                    status: "EXECUTED"
                  }));
                }
              }
            });
          } catch (err) {}
        } else if (channel === "ORDER_FAILED") {
          try {
            const data = JSON.parse(message);
            const { userId, userUid, symbol, side, orderId, quantity, error, message: failMessage } = data;
            const cleanFailSym = String(symbol || "").replace(/\.(NS|BO)$/i, "");
            sendPushToUser(userUid || userId, {
              title: `Order Failed · ${cleanFailSym || side || "Trade"}`,
              body: `${side ? `${side} ` : ""}${quantity ? `${quantity} ` : ""}${cleanFailSym ? `${cleanFailSym} — ` : ""}${failMessage || error || "Execution failed."}`,
              symbol: cleanFailSym,
              url: "/portfolio",
              tag: `order-fail-${orderId || cleanFailSym}`,
              actionLabel: "Check Orders",
              requireInteraction: true,
            }).catch(() => {});
            this.clients.forEach((client, ws) => {
              const matchesUser =
                (userId != null && (String(client.sqlUserId) === String(userId) || String(client.userId) === String(userId))) ||
                (userUid && String(client.userId) === String(userUid));
              if (matchesUser && ws.readyState === ws.OPEN) {
                ws.send(JSON.stringify({
                  type: "ORDER_FAILED",
                  symbol,
                  side,
                  orderId,
                  quantity,
                  status: "FAILED",
                  error,
                  message: failMessage || "Order execution failed",
                }));
              }
            });
          } catch (err) {}
        } else if (channel === "IN_APP_ALERT" || channel === "ALERT_TRIGGERED") {
          try {
            const data = JSON.parse(message);
            const { userId, symbol, stockName, price, reason, strategyName, strategy_name, indicators, timestamp } = data;
            const alertPayload = {
              type: "ALERT_TRIGGERED",
              category: data.category || "ALERT",
              symbol: symbol,
              stockName: stockName || symbol,
              price: price != null ? Number(price) : null,
              reason: reason || data.message || "Condition met",
              strategyName: data.agentName || strategyName || strategy_name || "Smart Watcher Alert",
              indicators: indicators || {},
              timestamp: timestamp || new Date().toISOString(),
            };

            this.clients.forEach((client, ws) => {
              if (ws.readyState === ws.OPEN) {
                if (userId) {
                  if (String(client.sqlUserId) === String(userId) || String(client.userId) === String(userId)) {
                    ws.send(JSON.stringify(alertPayload));
                  }
                } else {
                  // Broadcast to all active sessions if no specific user targeted
                  ws.send(JSON.stringify(alertPayload));
                }
              }
            });
          } catch (err) {
            console.error("WS In-App Alert dispatch error:", err);
          }
        }
      });
    } catch (err) {
      console.error("WS Redis sub error:", err);
    }

    const heartbeat = setInterval(() => {
      this.wss.clients.forEach((ws) => {
        if (ws.isAlive === false) return ws.terminate();
        ws.isAlive = false;
        ws.ping();
      });
    }, 30000);

    this.wss.on("connection", (ws, req) => {
      console.log("🟢 WS client connected");
      ws.isAlive = true;
      ws.on("pong", () => { ws.isAlive = true; });

      const cookies = this.parseCookies(req.headers.cookie || "");
      this.clients.set(ws, { 
        subscriptions: new Map(), 
        userId: null, 
        token: null,
        authPromise: null,
        cookies 
      });

      ws.on("message", (message) => this.handleMessage(ws, message));
      ws.on("close", () => {
        console.log("🔴 WS client disconnected");
        this.cleanupClient(ws);
      });
    });

    this.wss.on("close", () => {
      clearInterval(heartbeat);
    });
  }

  parseCookies(cookieStr) {
    const cookies = {};
    cookieStr.split(";").forEach((cookie) => {
      const parts = cookie.split("=");
      if (parts.length === 2) {
        cookies[parts[0].trim()] = parts[1].trim();
      }
    });
    return cookies;
  }

  async handleMessage(ws, message) {
    try {
      const data = JSON.parse(message);
      const { type, topic, ...params } = data;

      switch (type) {
        case "SUBSCRIBE":
          await this.subscribe(ws, topic, params);
          break;
        case "UNSUBSCRIBE":
          this.unsubscribe(ws, topic, params);
          break;
        case "PING":
          ws.send(JSON.stringify({ type: "PONG" }));
          break;
      }
    } catch (err) {
      console.error("WS Message Error:", err);
    }
  }

  async subscribe(ws, topic, params) {
    const client = this.clients.get(ws);
    if (!client) return;

    // Verify token if needed
    if (params.token) {
      if (client.authPromise) {
        try {
          await client.authPromise;
        } catch (err) {
          // Promise failed, let switch handle or return
        }
      } else if (!client.userId) {
        client.authPromise = (async () => {
          const decoded = await admin.auth().verifyIdToken(params.token);
          client.userId = decoded.uid;
          client.token = params.token;
          
          // Resolve SQL userId
          const userRes = await db.query(`SELECT id FROM users WHERE uid=$1`, [decoded.uid]);
          if (userRes.rows.length > 0) {
              client.sqlUserId = userRes.rows[0].id;
          }
        })();

        try {
          await client.authPromise;
        } catch (err) {
          console.error("WS Auth Error:", err);
          ws.send(JSON.stringify({ type: "ERROR", message: "Unauthorized" }));
          return;
        } finally {
          client.authPromise = null;
        }
      }
    }

    const symbolKey = typeof params?.symbol === 'string' ? params.symbol : "";
    const subKey = `${topic}:${symbolKey}`;

    if (topic === "STOCK_LIVE") {
      // Always re-subscribe fresh: clean up any existing STOCK_LIVE subscription on this connection
      for (const [key, handle] of client.subscriptions.entries()) {
        if (key.startsWith("STOCK_LIVE:")) {
          if (typeof handle === "function") handle();
          else clearInterval(handle);
          client.subscriptions.delete(key);
        }
      }
    } else {
      if (client.subscriptions.has(subKey)) return;
    }

    console.log(`📡 Subscribing to ${topic} ${params.symbol || ""}`);

    let interval;
    switch (topic) {
      case "MARKET_DEPTH":
        if (typeof params.symbol === "string" && /^[A-Z0-9][A-Z0-9&_\-]*(?:\.NS)?$/i.test(params.symbol)) {
          interval = this.startMarketDepth(ws, params.symbol);
        }
        break;
      case "STOCK_LIVE":
        interval = this.startStockLive(ws, params.symbol, params.interval);
        break;
      case "EXPLORE_LIVE":
        this.startExploreLive(ws);
        break;
      case "FOLLOWED_LIVE":
        interval = this.startFollowedLive(ws, client);
        break;
      case "HOLDINGS_LIVE":
        interval = this.startHoldingsLive(ws, client);
        break;
      case "POSITIONS_LIVE":
        interval = this.startPositionsLive(ws, client);
        break;
      case "REPLAY_LIVE":
        interval = this.startReplayLive(ws, params.symbol, params.speed);
        break;
      case "INDICES_LIVE":
        this.startIndicesLive(ws);
        break;
    }

    if (interval) {
      client.subscriptions.set(subKey, interval);
    }
  }

  unsubscribe(ws, topic, params) {
    const client = this.clients.get(ws);
    if (!client) return;

    const symbolKey = typeof params?.symbol === 'string' ? params.symbol : "";
    const subKey = `${topic}:${symbolKey}`;
    
    console.log(`[WS DEBUG] Attempting to unsubscribe from subKey: ${subKey}`);

    if (client.subscriptions.has(subKey)) {
      if (topic === "EXPLORE_LIVE") {
        console.log(`[WS DEBUG] EXPLORE_LIVE exact match. Deleting from exploreSubscribers...`);
        this.exploreSubscribers.delete(ws);
        console.log(`[WS DEBUG] exploreSubscribers size is now: ${this.exploreSubscribers.size}`);
        
        if (this.exploreSubscribers.size === 0) {
          console.log(`[WS DEBUG] No more explore subscribers. Clearing tick listener and unsubscribing from Upstox.`);
          if (this._exploreTickUnsubscribe) { this._exploreTickUnsubscribe(); this._exploreTickUnsubscribe = null; }
          if (this._moverRefreshTimer) { clearInterval(this._moverRefreshTimer); this._moverRefreshTimer = null; }
          upstoxFeedService.unsubscribe([...this.exploreSymbolsActive]);
          this.exploreSymbolsActive.clear();
        }
      } else if (topic === "INDICES_LIVE") {
        this.indicesSubscribers.delete(ws);
        if (this.indicesSubscribers.size === 0) {
          if (this._indicesTickUnsubscribe) { this._indicesTickUnsubscribe(); this._indicesTickUnsubscribe = null; }
          if (this._indicesBroadcastTimer) { clearInterval(this._indicesBroadcastTimer); this._indicesBroadcastTimer = null; }
          upstoxFeedService.unsubscribe(this.INDICES.map(i => i.symbol));
        }
      } else {
        const handle = client.subscriptions.get(subKey);
        if (typeof handle === "function") handle();
        else clearInterval(handle);
      }
      client.subscriptions.delete(subKey);
      console.log(`🔕 Unsubscribed from ${subKey}`);
    }
  }

  cleanupClient(ws) {
    const client = this.clients.get(ws);
    if (client) {
      client.subscriptions.forEach((interval, subKey) => {
        if (subKey.startsWith("EXPLORE_LIVE")) {
            this.exploreSubscribers.delete(ws);
        } else if (subKey.startsWith("INDICES_LIVE")) {
            this.indicesSubscribers.delete(ws);
        } else {
            if (typeof interval === "function") interval();
            else clearInterval(interval);
        }
      });

      if (this.exploreSubscribers.size === 0) {
        if (this._exploreTickUnsubscribe) { this._exploreTickUnsubscribe(); this._exploreTickUnsubscribe = null; }
        if (this._moverRefreshTimer) { clearInterval(this._moverRefreshTimer); this._moverRefreshTimer = null; }
        upstoxFeedService.unsubscribe([...this.exploreSymbolsActive]);
        this.exploreSymbolsActive.clear();
      }
      if (this.indicesSubscribers.size === 0) {
        if (this._indicesTickUnsubscribe) { this._indicesTickUnsubscribe(); this._indicesTickUnsubscribe = null; }
        if (this._indicesBroadcastTimer) { clearInterval(this._indicesBroadcastTimer); this._indicesBroadcastTimer = null; }
        upstoxFeedService.unsubscribe(this.INDICES.map(i => i.symbol));
      }
    }
    this.clients.delete(ws);
  }

  // --- Topic Implementations ---

  depthSubscribers = new Map();

  startMarketDepth(ws, symbol) {
    const clean = symbol.toUpperCase().replace(/\.NS$/, "");
    let stream = this.depthSubscribers.get(clean);
    const send = () => {
      if (ws.readyState === 1) ws.send(JSON.stringify({
        type: "MARKET_DEPTH", symbol: clean, data: upstoxFeedService.getDepth(clean)
      }));
    };
    if (!stream) {
      stream = {viewers: new Set(), timer: null};
      this.depthSubscribers.set(clean, stream);
      stream.off = upstoxFeedService.onTick(tick => {
        if (tick.symbol !== clean || stream.timer) return;
        stream.timer = setTimeout(() => {
          stream.timer = null;
          for (const notify of stream.viewers) notify();
        }, 250);
      });
      upstoxFeedService.subscribeDepth(clean);
    }
    stream.viewers.add(send);
    send();
    return () => {
      stream.viewers.delete(send);
      if (stream.viewers.size) return;
      clearTimeout(stream.timer);
      stream.off();
      this.depthSubscribers.delete(clean);
      upstoxFeedService.unsubscribeDepth(clean);
    };
  }

  startStockLive(ws, symbol, customInterval = null) {
    upstoxFeedService.subscribe([symbol]);

    // Index symbols (^NSEI, ^BSESN, etc.) — Upstox ticks preferred, reliable quote backup.
    // The frontend fetches its own candle history via HTTP. We just push live TICK_PRICE events.
    const isIndex = symbol.startsWith("^") || symbol === "NSE" || symbol === "NIFTY" || symbol.includes("NIFTY") || symbol.includes("SENSEX");

    // ── Cached state ──────────────────────────────────────────────────────────
    let cachedYahooQuote = null;
    let cachedCandles    = null;
    let lastYahooFetch   = 0;
    let lastCandleFetch  = 0;
    let heavyReady       = false;
    const YAHOO_TTL_MS   = 120_000; // 2 minutes
    const CANDLE_TTL_MS  = 60_000;  // 1 minute — candles don't change per-tick

    // ── Heavy fetch: Yahoo quote + candles (rate-limited, NOT per-tick) ───────
    // Skipped entirely for index symbols — they use Upstox ticks only.
    const fetchHeavy = async () => {
      if (isIndex) { heavyReady = true; return; }
      const now = Date.now();
      const promises = [];

      if (!cachedYahooQuote || now - lastYahooFetch > YAHOO_TTL_MS) {
        promises.push(
          getYahooIndiaQuote(symbol)
            .then((q) => { cachedYahooQuote = q; lastYahooFetch = Date.now(); })
            .catch(() => {})
        );
      }

      if (!cachedCandles || now - lastCandleFetch > CANDLE_TTL_MS) {
        promises.push(
          getYahooIndiaHistory(symbol, 1, customInterval)
            .then((c) => { cachedCandles = c.map(d => ({ x: d.x, o: d.o, h: d.h, l: d.l, c: d.c })); lastCandleFetch = Date.now(); })
            .catch(() => {})
        );
      }

      if (promises.length > 0) await Promise.all(promises);
      heavyReady = true;
    };

    // ── TICK_PRICE: price-only, tiny payload, fires on every Upstox tick ────────
    // Does NOT send candles — avoids serializing hundreds of candles per second.
    const sendTickUpdate = () => {
      if (ws.readyState !== 1) return; // 1 = WebSocket.OPEN
      try {
        const upstoxTick = upstoxFeedService.getTick(symbol);
        if (!upstoxTick || upstoxTick.price == null) return;
        ws.send(JSON.stringify({
          type: "TICK_PRICE",
          symbol,
          data: {
            price:      upstoxTick.price,
            change:     upstoxTick.change,
            percent:    upstoxTick.percent,
            high:       upstoxTick.high,
            low:        upstoxTick.low,
            open:       upstoxTick.open,
            prev_close: upstoxTick.prev_close,
            timestamp:  upstoxTick.timestamp ?? null,
          },
        }));
      } catch (err) {
        console.error("WS TICK_PRICE Error:", err);
      }
    };

    // ── STOCK_UPDATE: full candles + merged quote — fires on connect + 60s ─────
    const sendFullUpdate = async () => {
      await fetchHeavy();
      if (ws.readyState !== 1) return;
      try {
        const upstoxTick = upstoxFeedService.getTick(symbol);
        const quote = upstoxTick ? {
          ...(cachedYahooQuote || {}),
          symbol: symbol.startsWith("^") ? symbol : (symbol.endsWith(".NS") ? symbol : `${symbol}.NS`),
          shortName: upstoxTick.name || cachedYahooQuote?.shortName,
          longName:  upstoxTick.name || cachedYahooQuote?.longName,
          regularMarketPrice:         upstoxTick.price      ?? cachedYahooQuote?.regularMarketPrice,
          regularMarketChange:        upstoxTick.change     ?? cachedYahooQuote?.regularMarketChange,
          regularMarketChangePercent: upstoxTick.percent    ?? cachedYahooQuote?.regularMarketChangePercent,
          regularMarketPreviousClose: upstoxTick.prev_close ?? cachedYahooQuote?.regularMarketPreviousClose,
          regularMarketOpen:          upstoxTick.open       ?? cachedYahooQuote?.regularMarketOpen,
          regularMarketDayHigh:       upstoxTick.high       ?? cachedYahooQuote?.regularMarketDayHigh,
          regularMarketDayLow:        upstoxTick.low        ?? cachedYahooQuote?.regularMarketDayLow,
          marketState: "REGULAR",
        } : cachedYahooQuote;
        ws.send(JSON.stringify({
          type: "STOCK_UPDATE",
          symbol,
          data: { candles: cachedCandles || [], quote },
        }));
      } catch (err) {
        console.error("WS STOCK_UPDATE Error:", err);
      }
    };

    // Initial full load:
    // 1. Immediately send cached tick from RAM if available (both regular stocks and indices!)
    sendTickUpdate();

    if (isIndex) {
      // If RAM tick is not yet available, immediately fetch quote as reliable initial tick
      if (!upstoxFeedService.getTick(symbol)) {
        getYahooIndiaQuote(symbol).then(q => {
          if (q && q.regularMarketPrice != null && ws.readyState === 1) {
            ws.send(JSON.stringify({
              type: "TICK_PRICE",
              symbol,
              data: {
                price:      q.regularMarketPrice,
                change:     q.regularMarketChange ?? 0,
                percent:    q.regularMarketChangePercent ?? 0,
                high:       q.regularMarketDayHigh ?? q.regularMarketPrice,
                low:        q.regularMarketDayLow ?? q.regularMarketPrice,
                open:       q.regularMarketOpen ?? q.regularMarketPrice,
                prev_close: q.regularMarketPreviousClose,
                timestamp:  q.regularMarketTime ?? null,
              },
            }));
          }
        }).catch(() => {});
      }
    } else {
      // If RAM tick is not yet available for regular stock, also push quick quote so UI never waits
      if (!upstoxFeedService.getTick(symbol)) {
        getYahooIndiaQuote(symbol).then(q => {
          if (q && q.regularMarketPrice != null && ws.readyState === 1) {
            ws.send(JSON.stringify({
              type: "TICK_PRICE",
              symbol,
              data: {
                price:      q.regularMarketPrice,
                change:     q.regularMarketChange ?? 0,
                percent:    q.regularMarketChangePercent ?? 0,
                high:       q.regularMarketDayHigh ?? q.regularMarketPrice,
                low:        q.regularMarketDayLow ?? q.regularMarketPrice,
                open:       q.regularMarketOpen ?? q.regularMarketPrice,
                prev_close: q.regularMarketPreviousClose,
                timestamp:  q.regularMarketTime ?? null,
              },
            }));
          }
        }).catch(() => {});
      }
      sendFullUpdate(); // regular stocks: asynchronously load full Yahoo candles + quote
    }

    // Refresh interval:
    // For indices: reassurance check every 3s so index never freezes
    // For regular stocks: 60s full candle/quote sync
    const refreshInterval = setInterval(async () => {
      if (isIndex) {
        const tick = upstoxFeedService.getTick(symbol);
        if (tick && tick.price != null) {
          sendTickUpdate();
        } else {
          try {
            const q = await getYahooIndiaQuote(symbol);
            if (q && q.regularMarketPrice != null && ws.readyState === 1) {
              ws.send(JSON.stringify({
                type: "TICK_PRICE",
                symbol,
                data: {
                  price:      q.regularMarketPrice,
                  change:     q.regularMarketChange ?? 0,
                  percent:    q.regularMarketChangePercent ?? 0,
                  high:       q.regularMarketDayHigh ?? q.regularMarketPrice,
                  low:        q.regularMarketDayLow ?? q.regularMarketPrice,
                  open:       q.regularMarketOpen ?? q.regularMarketPrice,
                  prev_close: q.regularMarketPreviousClose,
                  timestamp:  q.regularMarketTime ?? null,
                },
              }));
            }
          } catch (_) {}
        }
      } else {
        sendFullUpdate();
      }
    }, isIndex ? 3000 : 60_000);

    // ── Event-driven: on every live tick just push the price — no remote fetch ─
    const cleanSym = symbol.replace(/\.NS$/, "").toUpperCase();
    const isNifty50 = (s) => ["^NSEI", "NIFTY", "NIFTY 50", "NIFTY50", "NSE"].includes(s);
    const isSensex = (s) => ["^BSESN", "SENSEX", "BSESN"].includes(s);
    const isBankNifty = (s) => ["^NSEBANK", "BANKNIFTY", "NIFTY BANK", "NSEBANK"].includes(s);
    const isFinNifty = (s) => ["FINNIFTY", "NIFTY_FIN_SERVICE", "^CNXFIN"].includes(s);
    const isMidcap = (s) => ["MIDCPNIFTY", "NIFTY_MIDCAP_100", "^CRSMID", "^CNXMIDCAP"].includes(s);

    const matchesSymbol = (tickSym) => {
      if (!tickSym) return false;
      const cleanTickSym = tickSym.replace(/\.NS$/, "").toUpperCase();
      if (cleanTickSym === cleanSym) return true;
      if (isIndex) {
        if (isNifty50(cleanSym) && isNifty50(cleanTickSym)) return true;
        if (isSensex(cleanSym) && isSensex(cleanTickSym)) return true;
        if (isBankNifty(cleanSym) && isBankNifty(cleanTickSym)) return true;
        if (isFinNifty(cleanSym) && isFinNifty(cleanTickSym)) return true;
        if (isMidcap(cleanSym) && isMidcap(cleanTickSym)) return true;
      }
      return false;
    };

    const removeListener = upstoxFeedService.onTick((tick) => {
      if (matchesSymbol(tick.symbol)) sendTickUpdate();
    });

    // Fallback polling if Upstox is offline
    let fallbackInterval = null;
    if (!upstoxFeedService.isConnected) {
      fallbackInterval = setInterval(sendFullUpdate, 1500);
    }

    return () => {
      removeListener();
      if (refreshInterval) clearInterval(refreshInterval);
      if (fallbackInterval) clearInterval(fallbackInterval);
      upstoxFeedService.unsubscribe([symbol]);
    };
  }

  async startExploreLive(ws) {
    const client = this.clients.get(ws);
    if (!client) return;

    this.exploreSubscribers.add(ws);
    client.subscriptions.set("EXPLORE_LIVE:", true);

    // Send cached data immediately if available
    if (this.lastExploreData) {
      ws.send(JSON.stringify({ type: "EXPLORE_UPDATE", data: this.lastExploreData }));
    }

    // If the shared tick listener is already running, nothing else to do
    if (this._exploreTickUnsubscribe) return;

    const mostTradedList = ["HDFCBANK.NS", "TCS.NS", "INFY.NS", "ITC.NS"];

    // Subscribe NIFTY 100 universe + most traded list so ticks flow for all constituents
    const universe = new Set([
      ...mostTradedList.map(s => s.replace(/\.NS$/, "").toUpperCase()),
      ...NIFTY_100_SYMBOLS
    ]);
    this.exploreSymbolsActive = universe;
    upstoxFeedService.subscribe([...universe]);

    // ── Helper: build payload from current Upstox ticks ──────────────────────
    const buildExplorePayload = () => {
      const { mostTradedList: mt, moversList: mv, losersList: ls } = this._moverListsCache;
      const mapList = (symList) => (symList || []).map(sym => {
        const clean = resolveToCleanSymbol(sym);
        if (!clean || isInstrumentKey(clean)) return null;

        const tick  = upstoxFeedService.getTick(clean);
        const scorePct = getMoverScore(clean);
        const formatted = (clean.endsWith(".NS") || clean.endsWith(".BO") || clean.startsWith("^"))
          ? clean : `${clean}.NS`;
        const pct = tick?.percent ?? scorePct ?? 0;
        const price = tick?.price ?? null;
        const change = tick?.change ?? (price && pct ? Number((price * pct / 100).toFixed(2)) : 0);
        const displayName = tick?.name && !isInstrumentKey(tick.name)
          ? tick.name
          : resolveCompanyName(clean, clean);

        return {
          symbol:      formatted,
          name:        displayName,
          price:       price,
          change:      change,
          percent:     pct,
          marketState: "REGULAR",
        };
      }).filter(Boolean);
      return { mostTraded: mapList(mt), movers: mapList(mv), losers: mapList(ls) };
    };

    // ── Broadcast current snapshot to all explore subscribers ────────────────
    const broadcast = () => {
      if (this.exploreSubscribers.size === 0) return;
      const data = buildExplorePayload();
      this.lastExploreData = data;
      const payload = JSON.stringify({ type: "EXPLORE_UPDATE", data });
      this.exploreSubscribers.forEach(sub => {
        if (sub.readyState === sub.OPEN) sub.send(payload);
      });
    };

    // ── Refresh the mover symbol lists from Redis ZSET leaderboard ──────────
    const refreshMovers = async () => {
      try {
        const [moversList, losersList] = await Promise.all([
          getNSETopGainers(10),
          getNSETopLosers(10),
        ]);

        this._moverListsCache = { mostTradedList, moversList, losersList };

        // Ensure missing prices get backfilled
        const missing = [...(moversList || []), ...(losersList || [])]
          .map(s => s.replace(/\.NS$/, "").toUpperCase())
          .filter(s => upstoxFeedService.getTick(s)?.price == null);
        if (missing.length > 0) {
          upstoxFeedService.fetchYahooPrices(missing).catch(() => {});
        }

        broadcast();
      } catch (err) {
        console.error("WS Explore Mover Refresh Error:", err);
      }
    };

    // Initial fetch of movers from Redis ZSET
    await refreshMovers();

    // Re-evaluate top gainers/losers every 2.5 seconds dynamically
    this._moverRefreshTimer = setInterval(refreshMovers, 2500);

    // ── Event-driven: broadcast on Upstox tick for explore symbols (throttled) ──
    let broadcastScheduled = false;
    this._exploreTickUnsubscribe = upstoxFeedService.onTick((tick) => {
      if (this.exploreSymbolsActive.has(tick.symbol)) {
        if (!broadcastScheduled) {
          broadcastScheduled = true;
          setTimeout(() => {
            broadcastScheduled = false;
            broadcast();
          }, 250);
        }
      }
    });

    // Send initial snapshot immediately (ticks may already be in RAM)
    broadcast();
  }

  async startIndicesLive(ws) {
    const client = this.clients.get(ws);
    if (!client) return;

    this.indicesSubscribers.add(ws);
    client.subscriptions.set("INDICES_LIVE:", true);

    // Send cached data immediately
    if (this.lastIndicesData) {
      ws.send(JSON.stringify({ type: "INDICES_UPDATE", data: this.lastIndicesData }));
    }

    // If the shared tick listener is already running, nothing else to do
    if (this._indicesTickUnsubscribe) return;

    // Subscribe once to all index symbols — released when last subscriber leaves
    upstoxFeedService.subscribe(this.INDICES.map(i => i.symbol));

    // ── Build and broadcast current index snapshot from RAM ticks ────────────
    const broadcast = () => {
      if (this.indicesSubscribers.size === 0) return;
      const mapped = this.INDICES.map(idx => {
        const tick = upstoxFeedService.getTick(idx.symbol);
        return {
          symbol:  idx.symbol,
          label:   idx.label,
          price:   tick?.price  ?? null,
          change:  tick?.change ?? 0,
          percent: tick?.percent ?? 0,
          high:    tick?.high ?? null,
          low:     tick?.low ?? null,
          open:    tick?.open ?? null,
          prev_close: tick?.prev_close ?? null,
          timestamp: tick?.timestamp ?? null,
        };
      });
      this.lastIndicesData = mapped;
      const payload = JSON.stringify({ type: "INDICES_UPDATE", data: mapped });
      this.indicesSubscribers.forEach(sub => {
        if (sub.readyState === sub.OPEN) sub.send(payload);
      });
    };

    // ── Event-driven: broadcast on every tick for any index symbol ───────────
    const indexCleanSymbols = new Set(this.INDICES.map(i => i.symbol.replace(/\.NS$/, "").toUpperCase()));
    this._indicesTickUnsubscribe = upstoxFeedService.onTick((tick) => {
      if (indexCleanSymbols.has(tick.symbol)) broadcast();
    });

    if (!this._indicesBroadcastTimer) {
      this._indicesBroadcastTimer = setInterval(broadcast, 3000);
    }

    // Send initial snapshot (may already have ticks in RAM from snapshot fetch)
    broadcast();
  }

  startFollowedLive(ws, client) {
    if (!client.userId) return null;

    // Track which symbols this client has subscribed to Upstox
    client.recentUpstoxSymbols = new Set();
    let stopped = false;
    let allSymbols       = [];
    let removeTickListener = null;
    // Refresh DB lists every 30 s (not every tick)
    let dbRefreshTimer   = null;

    // ── Fetch followed symbol lists from DB ────────────────────────
    const refreshSymbolLists = async () => {
      try {
        const dbMongo = getDb();
        const users = dbMongo.collection("users");
        const user = await users.findOne({ _id: client.userId }, { projection: { followedStocks: 1 } });
        if (stopped) return;
        const followedSymbols = (user?.followedStocks || []).map(r => r.symbol);
        const newAll = [...new Set(followedSymbols)];

        // Diff-subscribe Upstox only for changed symbols
        const neededNow = new Set(newAll.map(s => s.replace(/\.NS$/, "").toUpperCase()));
        const toAdd    = [...neededNow].filter(s => !client.recentUpstoxSymbols.has(s));
        const toRemove = [...client.recentUpstoxSymbols].filter(s => !neededNow.has(s));
        if (toAdd.length > 0)    upstoxFeedService.subscribe(toAdd);
        if (toRemove.length > 0) upstoxFeedService.unsubscribe(toRemove);
        client.recentUpstoxSymbols = neededNow;

        allSymbols = newAll;
      } catch (err) {
        console.error("WS Followed DB Refresh Error:", err);
      }
    };

    // ── Build and send current followed prices from RAM ticks ────────
    const broadcast = () => {
      if (ws.readyState !== ws.OPEN) return;
      if (allSymbols.length === 0) {
        ws.send(JSON.stringify({ type: "FOLLOWED_UPDATE", data: { followedData: [] } }));
        return;
      }
      const quotes = allSymbols.map(sym => {
        const tick = upstoxFeedService.getTick(sym);
        return tick ? {
          symbol:      sym,
          name:        tick.name,
          price:       tick.price,
          change:      tick.change,
          percent:     tick.percent,
          marketState: "REGULAR",
        } : {
          symbol:      sym,
          name:        sym.replace(/\.NS$/, ""),
          price:       null,
          change:      0,
          percent:     0,
          marketState: "REGULAR",
        };
      });
      ws.send(JSON.stringify({ type: "FOLLOWED_UPDATE", data: { followedData: quotes } }));
    };

    // ── Boot: load symbol lists, then hook tick listener ─────────────────────
    const boot = async () => {
      await refreshSymbolLists();
      if (stopped) return;
      broadcast(); // immediate snapshot

      // Fire broadcast on every Upstox tick for any symbol this user cares about
      removeTickListener = upstoxFeedService.onTick((tick) => {
        if (client.recentUpstoxSymbols.has(tick.symbol)) broadcast();
      });

      // Refresh DB lists (followed may change) every 30 s
      dbRefreshTimer = setInterval(refreshSymbolLists, 30_000);
    };

    boot();

    // Cleanup function: release Upstox subscriptions when this client disconnects
    return () => {
      stopped = true;
      if (removeTickListener) removeTickListener();
      if (dbRefreshTimer) clearInterval(dbRefreshTimer);
      if (client.recentUpstoxSymbols?.size > 0) {
        upstoxFeedService.unsubscribe([...client.recentUpstoxSymbols]);
        client.recentUpstoxSymbols.clear();
      }
    };
  }

  startHoldingsLive(ws, client) {
    if (!holdingsService || !client.sqlUserId || this.clients.get(ws) !== client) return null;
    return holdingsService.holdingStream.subscribe(client.sqlUserId, (type, data) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type, data, uid: client.userId }));
    });
  }

  startPositionsLive(ws, client) {
    if (!holdingsService) return null;

    let timerId = null;

    const sendUpdate = async () => {
      try {
        if (!client.sqlUserId) return;
        const lots = await holdingsService.fetchDetailedPositions(client.sqlUserId);
        const payload = await holdingsService.computePositionsPayload(lots, client.sqlUserId);

        if (ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify({
            type: "POSITIONS_UPDATE",
            data: payload
          }));
        }

        if (payload.isMarketClosed) {
          if (timerId) {
            clearInterval(timerId);
            const subKey = `POSITIONS_LIVE:${JSON.stringify("")}`;
            client.subscriptions.delete(subKey);
          }
        }
      } catch (err) {
        console.error("WS Positions Update Error:", err);
      }
    };

    timerId = setInterval(sendUpdate, 5_000);
    sendUpdate();
    return timerId;
  }

  startReplayLive(ws, symbol, speed = 1000) {
    let index = 0;
    let candles = [];

    const init = async () => {
      candles = await getYahooIndiaHistory(symbol, 1);
    };

    const interval = setInterval(() => {
        if (!candles.length) return;
        if (index >= candles.length) {
            if (ws.readyState === ws.OPEN) {
                ws.send(JSON.stringify({ type: "REPLAY_END", symbol }));
            }
            clearInterval(interval);
            return;
        }

        if (ws.readyState === ws.OPEN) {
            ws.send(JSON.stringify({
                type: "REPLAY_UPDATE",
                symbol,
                data: { candle: candles[index] }
            }));
        }
        index++;
    }, speed);

    init();
    return interval;
  }
}
