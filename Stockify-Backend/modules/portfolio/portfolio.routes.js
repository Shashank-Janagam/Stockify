import express from "express";
import requireAuth from "../../Middleware/requireAuth.js";
import { db } from "../../db/sql.js";
import YahooFinance from "yahoo-finance2";
const yahooFinance = new YahooFinance({ suppressNotices: ['yahooSurvey'] });
import { calculateVWAP, calculateBullScore, calculateDynamicCap, calculateMVOAllocation, calculateEqualWeightAllocation, calculateHRPAllocation } from "./algorithms.js";
import { calculateVaR, calculateBeta, calculateSharpeRatio } from "../ai/risk.js";
import redis from "../../cache/redisClient.js";
import { resolveStockSector } from "../stocks/sectorResolver.js";
import { getYahooIndiaHistory } from "../stocks/yahooIndiaHistory.service.js";
import { getYahooIndiaQuote } from "../stocks/yahooIndiaQuote.service.js";
import { upstoxFeedService } from "../websocket/upstoxFeed.service.js";

import { resolveQuotes } from "./quotes.js";
import { mapToYahooSymbol } from "../stocks/instrumentResolver.js";

import { walletGuardStatus } from "../payments/walletTopup.js";

const router = express.Router();
router.get("/wallet-guard", requireAuth, walletGuardStatus);

async function portfolioQuotes(symbols) {
  const tick = symbol => upstoxFeedService.getTick(symbol);
  const snapshot = resolveQuotes(symbols, [], tick);
  if (!snapshot.missingSymbols.length && (!snapshot.asOf || Date.now() - Date.parse(snapshot.asOf) < 60000)) return snapshot;
  const redisTicks = new Map();
  try {
    const keys = snapshot.missingSymbols.map(symbol => symbol.replace(/\.NS$/i, "").toUpperCase());
    const values = keys.length ? await redis.hmget("ticks:latest", ...keys) : [];
    keys.forEach((key, i) => {
      try { redisTicks.set(key, JSON.parse(values[i])); } catch {}
    });
  } catch {}
  const getTick = symbol => tick(symbol) ?? redisTicks.get(symbol.replace(/\.NS$/i, "").toUpperCase());
  const cached = resolveQuotes(symbols, [], getTick);
  const names = [...new Set(symbols.filter(symbol => cached.missingSymbols.includes(symbol) || !cached.asOf || Date.now() - Date.parse(cached.asOf) >= 60000).map(mapToYahooSymbol))];
  let results = [];
  if (names.length) {
    try {
      const batch = await yahooFinance.quote(names);
      results = Array.isArray(batch) ? batch : [batch];
    } catch {
      const settled = await Promise.allSettled(names.map(name => yahooFinance.quote(name)));
      results = settled.filter(result => result.status === "fulfilled").map(result => result.value);
    }
  }
  return resolveQuotes(symbols, results, getTick);
}

/* ─── Redis helpers ─── */
const CACHE_TTL = 60 * 60; // 1 hour

async function getCache(key) {
  try {
    const val = await redis.get(key);
    return val ? JSON.parse(val) : null;
  } catch { return null; }
}

async function setCache(key, data, ttl = CACHE_TTL) {
  try {
    await redis.setex(key, ttl, JSON.stringify(data));
  } catch {}
}

async function delCache(key) {
  try { await redis.del(key); } catch {}
}

/**
 * GET /api/portfolio/live-stats
 * ─────────────────────────────────────────────────────────────
 * NEVER cached. Always fetches live Yahoo Finance prices.
 * Returns the bare minimum for the Layer 1 hero numbers:
 *   currentValue, currentInvested, unrealisedPnL, unrealisedPc,
 *   dayChange, dayChangePercent, realizedPnL
 */
router.get("/live-stats", requireAuth, async (req, res) => {
  try {
    const { uid } = req.user;
    if (!uid) return res.status(401).json({ error: "Unauthorized" });

    const userRes = await db.query('SELECT id FROM users WHERE uid = $1', [uid]);
    if (userRes.rows.length === 0) {
      return res.json({ currentValue: 0, currentInvested: 0, unrealisedPnL: 0, unrealisedPc: 0, dayChange: 0, dayChangePercent: 0, realizedPnL: 0 });
    }
    const userId = userRes.rows[0].id;

    // Open positions only
    const posRes = await db.query(
      `SELECT s.symbol, p.remaining_quantity, p.entry_price
       FROM positions p JOIN stocks s ON p.stock_id = s.id
       WHERE p.user_id = $1 AND p.status = 'OPEN'`,
      [userId]
    );

    const symbols = [...new Set(posRes.rows.map(r => r.symbol))];

    // Group into symbol → {qty, entryValue}
    const posMap = {};
    posRes.rows.forEach(p => {
      if (!posMap[p.symbol]) posMap[p.symbol] = { qty: 0, entryValue: 0 };
      posMap[p.symbol].qty        += Number(p.remaining_quantity);
      posMap[p.symbol].entryValue += Number(p.remaining_quantity) * Number(p.entry_price);
    });

    const { quotes, asOf, missingSymbols } = await portfolioQuotes(symbols);
    const complete = missingSymbols.length === 0;

    let currentValue = 0, currentInvested = 0, dayChange = 0;
    symbols.forEach(sym => {
      const pos = posMap[sym];
      if (!pos || pos.qty <= 0) return;
      const avg  = pos.entryValue / pos.qty;
      currentInvested += pos.qty * avg;
      if (!quotes.has(sym)) return;
      const { price: ltp, change: chg } = quotes.get(sym);
      currentValue    += pos.qty * ltp;
      dayChange       += pos.qty * chg;
    });

    const realizedRes = await db.query(
      `SELECT SUM(realized_pnl) as total FROM trades WHERE user_id = $1`, [userId]
    );
    const realizedPnL    = Number(realizedRes.rows[0]?.total || 0);
    const unrealisedPnL  = currentValue - currentInvested;
    const unrealisedPc   = currentInvested > 0 ? (unrealisedPnL / currentInvested) * 100 : 0;
    const dayChgPc       = (currentValue - dayChange) > 0 ? (dayChange / (currentValue - dayChange)) * 100 : 0;

    res.json({
      currentValue:    complete ? Number(currentValue.toFixed(2)) : null,
      currentInvested: Number(currentInvested.toFixed(2)),
      unrealisedPnL:   complete ? Number(unrealisedPnL.toFixed(2)) : null,
      unrealisedPc:    complete ? Number(unrealisedPc.toFixed(2)) : null,
      dayChange:       complete ? Number(dayChange.toFixed(2)) : null,
      dayChangePercent:complete ? Number(dayChgPc.toFixed(2)) : null,
      missingSymbols,
      realizedPnL:     Number(realizedPnL.toFixed(2)),
      updatedAt:       asOf,
    });
  } catch (err) {
    console.error("Live-stats error:", err);
    res.status(500).json({ error: "Failed to fetch live stats" });
  }
});

/**
 * GET /api/portfolio/pnl-history?days=1|7|30|90|180|365|1095|1825|ALL
 * ─────────────────────────────────────────────────────────────
 * Reconstructs continuous P&L curve for 1D (intraday 1m) or multi-day
 * timeframes (1W, 1M, 3M, 6M, 1Y, 3Y, 5Y, ALL) by replaying BUY/SELL
 * trades chronologically so sells transfer profit smoothly without jumps.
 */
router.get("/pnl-history", requireAuth, async (req, res) => {
  try {
    const { uid } = req.user;
    if (!uid) return res.status(401).json({ error: "Unauthorized" });

    const rawDays = String(req.query.days ?? "1").toUpperCase();
    const isAll = rawDays === "ALL";
    const daysNum = isAll ? 1825 : Math.max(1, parseInt(rawDays, 10) || 1);
    const isIntraday = !isAll && daysNum === 1;

    // Fast path: return cached P&L curve per user+timeframe (60s for 1D, 5m for multi-day)
    const userCurveCacheKey = `portfolio:pnl_history:${uid}:${rawDays}`;
    const cachedCurve = await getCache(userCurveCacheKey);
    if (cachedCurve) {
      return res.json(cachedCurve);
    }

    const userRes = await db.query("SELECT id FROM users WHERE uid = $1", [uid]);
    if (userRes.rows.length === 0) {
      return res.json({ points: [], currentPnl: 0, currentPnlPercent: 0 });
    }
    const userId = userRes.rows[0].id;

    if (!isIntraday) {
      // Multi-day P&L reconstruction (1W, 1M, 3M, 6M, 1Y, 3Y, 5Y, ALL)
      const { rows: allTrades } = await db.query(
        `SELECT s.symbol, t.side, t.quantity, t.price, EXTRACT(EPOCH FROM t.created_at) AS ts_sec
         FROM trades t
         JOIN stocks s ON t.stock_id = s.id
         WHERE t.user_id = $1
         ORDER BY t.created_at ASC`,
        [userId]
      );

      if (allTrades.length === 0) {
        return res.json({ points: [], currentPnl: 0, currentPnlPercent: 0 });
      }

      const tradesBySym = {};
      allTrades.forEach((t) => {
        if (!tradesBySym[t.symbol]) tradesBySym[t.symbol] = [];
        tradesBySym[t.symbol].push({
          side: String(t.side).toUpperCase(),
          qty: Number(t.quantity),
          price: Number(t.price),
          tsSec: Number(t.ts_sec),
        });
      });

      const allSymbols = Object.keys(tradesBySym);
      const candleDataBySym = {};
      const timelineSet = new Set();

      await Promise.all(
        allSymbols.map(async (sym) => {
          const clean = sym.endsWith(".NS") || sym.endsWith(".BO") ? sym : `${sym}.NS`;
          const cacheKey = `pnl_nd_candles:${clean}:${daysNum}`;
          let cached = await getCache(cacheKey);
          if (!cached) {
            const candles = await getYahooIndiaHistory(clean, daysNum, "1d").catch(() => []);
            const pts = (Array.isArray(candles) ? candles : [])
              .filter((c) => typeof c.c === "number" && isFinite(c.c))
              .map((c) => ({ t: Math.floor(c.x / 1000), c: c.c }));
            cached = { pts };
            if (pts.length > 0) await setCache(cacheKey, cached, 300);
          }
          candleDataBySym[sym] = cached.pts || [];
          (cached.pts || []).forEach((p) => timelineSet.add(p.t));
        })
      );

      const timeline = Array.from(timelineSet).sort((a, b) => a - b);
      if (timeline.length === 0) {
        return res.json({ points: [], currentPnl: 0, currentPnlPercent: 0 });
      }

      const ptr = {};
      const lastPrice = {};
      const tradeIdx = {};
      const simState = {};

      allSymbols.forEach((sym) => {
        ptr[sym] = 0;
        lastPrice[sym] = candleDataBySym[sym]?.[0]?.c || 0;
        tradeIdx[sym] = 0;
        simState[sym] = { qty: 0, boughtValue: 0, soldValue: 0 };
      });

      // Compute baseline total P&L just before the window starts
      const windowStartSec = timeline[0];
      allSymbols.forEach((sym) => {
        const symTrades = tradesBySym[sym] || [];
        while (tradeIdx[sym] < symTrades.length && symTrades[tradeIdx[sym]].tsSec < windowStartSec) {
          const tr = symTrades[tradeIdx[sym]];
          if (tr.side === "BUY") {
            simState[sym].qty += tr.qty;
            simState[sym].boughtValue += tr.qty * tr.price;
          } else if (tr.side === "SELL") {
            simState[sym].qty = Math.max(0, simState[sym].qty - tr.qty);
            simState[sym].soldValue += tr.qty * tr.price;
          }
          tradeIdx[sym]++;
        }
      });

      let baselinePnl = 0;
      if (!isAll) {
        allSymbols.forEach((sym) => {
          const st = simState[sym];
          const px = candleDataBySym[sym]?.[0]?.c || 0;
          baselinePnl += st.qty * px + st.soldValue - st.boughtValue;
        });
      }

      const points = timeline.map((tSec) => {
        let totalPnl = 0;
        allSymbols.forEach((sym) => {
          const candles = candleDataBySym[sym];
          while (ptr[sym] < candles.length && candles[ptr[sym]].t <= tSec) {
            lastPrice[sym] = candles[ptr[sym]].c;
            ptr[sym]++;
          }

          const symTrades = tradesBySym[sym] || [];
          // End-of-day replay includes trades on that day
          const dayEndSec = tSec + 86400;
          while (tradeIdx[sym] < symTrades.length && symTrades[tradeIdx[sym]].tsSec <= dayEndSec) {
            const tr = symTrades[tradeIdx[sym]];
            if (tr.side === "BUY") {
              simState[sym].qty += tr.qty;
              simState[sym].boughtValue += tr.qty * tr.price;
            } else if (tr.side === "SELL") {
              simState[sym].qty = Math.max(0, simState[sym].qty - tr.qty);
              simState[sym].soldValue += tr.qty * tr.price;
            }
            tradeIdx[sym]++;
          }

          const st = simState[sym];
          totalPnl += st.qty * (lastPrice[sym] || 0) + st.soldValue - st.boughtValue;
        });

        return { t: tSec, v: Number((totalPnl - baselinePnl).toFixed(2)) };
      });

      const latestPnl = points.length > 0 ? points[points.length - 1].v : 0;
      let totalBought = 0;
      allSymbols.forEach((sym) => {
        totalBought += simState[sym].boughtValue;
      });
      const currentPnlPercent = totalBought > 0 ? Number(((latestPnl / totalBought) * 100).toFixed(2)) : 0;

      const payload = { points, currentPnl: latestPnl, currentPnlPercent };
      await setCache(userCurveCacheKey, payload, 300);
      return res.json(payload);
    }

    // 1. Current open + today-closed positions per symbol
    const { rows: posRows } = await db.query(
      `SELECT s.symbol, SUM(p.remaining_quantity) AS qty
       FROM positions p
       JOIN stocks s ON p.stock_id = s.id
       WHERE p.user_id = $1
         AND (p.status = 'OPEN' OR (p.status = 'CLOSED' AND p.updated_at >= CURRENT_DATE AT TIME ZONE 'Asia/Kolkata'))
       GROUP BY s.symbol`,
      [userId]
    );

    // 2. Today's trades sorted chronologically
    const { rows: tradeRows } = await db.query(
      `SELECT s.symbol, t.side, t.quantity, t.price, EXTRACT(EPOCH FROM t.created_at) AS ts_sec
       FROM trades t
       JOIN stocks s ON t.stock_id = s.id
       WHERE t.user_id = $1
         AND t.created_at >= CURRENT_DATE AT TIME ZONE 'Asia/Kolkata'
       ORDER BY t.created_at ASC`,
      [userId]
    );

    const currentQtyMap = {};
    posRows.forEach((r) => {
      currentQtyMap[r.symbol] = Number(r.qty || 0);
    });

    const tradesBySym = {};
    tradeRows.forEach((t) => {
      if (!tradesBySym[t.symbol]) tradesBySym[t.symbol] = [];
      tradesBySym[t.symbol].push({
        side: String(t.side).toUpperCase(),
        qty: Number(t.quantity),
        price: Number(t.price),
        tsSec: Number(t.ts_sec),
      });
    });

    const allSymbols = [...new Set([...Object.keys(currentQtyMap), ...Object.keys(tradesBySym)])];
    if (allSymbols.length === 0) {
      return res.json({ points: [], currentPnl: 0, currentPnlPercent: 0 });
    }

    // 3. Compute qty held at market open (before today's trades)
    const qtyOpenMap = {};
    allSymbols.forEach((sym) => {
      const symTrades = tradesBySym[sym] || [];
      let boughtToday = 0;
      let soldToday = 0;
      symTrades.forEach((tr) => {
        if (tr.side === "BUY") boughtToday += tr.qty;
        else if (tr.side === "SELL") soldToday += tr.qty;
      });
      qtyOpenMap[sym] = Math.max(0, (currentQtyMap[sym] || 0) - boughtToday + soldToday);
    });

    // 4. Fetch 1D 1m candles + prevClose for each symbol (with 180s Redis cache; use Upstox tick prev_close first)
    const candleDataBySym = {};
    const prevCloseBySym = {};
    const timelineSet = new Set();

    await Promise.all(
      allSymbols.map(async (sym) => {
        const clean = sym.endsWith(".NS") || sym.endsWith(".BO") ? sym : `${sym}.NS`;
        const cacheKey = `pnl_1d_candles_1m:${clean}`;
        let cached = await getCache(cacheKey);
        if (!cached) {
          const tickPrev = upstoxFeedService.getTick(sym)?.prev_close;
          const [candles, quote] = await Promise.all([
            getYahooIndiaHistory(clean, 1, "1m").catch(() => []),
            tickPrev ? Promise.resolve(null) : getYahooIndiaQuote(clean).catch(() => null),
          ]);
          const pts = (Array.isArray(candles) ? candles : [])
            .filter((c) => typeof c.c === "number" && isFinite(c.c))
            .map((c) => ({ t: Math.floor(c.x / 1000), c: c.c }));
          const prevClose = tickPrev ?? quote?.regularMarketPreviousClose ?? pts[0]?.c ?? 0;
          cached = { pts, prevClose };
          if (pts.length > 0) await setCache(cacheKey, cached, 180);
        }
        candleDataBySym[sym] = cached.pts || [];
        prevCloseBySym[sym] = cached.prevClose || 0;
        (cached.pts || []).forEach((p) => timelineSet.add(p.t));
      })
    );

    const timeline = Array.from(timelineSet).sort((a, b) => a - b);
    if (timeline.length === 0) {
      return res.json({ points: [], currentPnl: 0, currentPnlPercent: 0 });
    }

    // 5. Replay trades chronologically across timeline for continuous P&L(t)
    const ptr = {};
    const lastPrice = {};
    const tradeIdx = {};
    const simState = {};

    allSymbols.forEach((sym) => {
      ptr[sym] = 0;
      lastPrice[sym] = prevCloseBySym[sym] || candleDataBySym[sym]?.[0]?.c || 0;
      tradeIdx[sym] = 0;
      simState[sym] = {
        qty: qtyOpenMap[sym] || 0,
        boughtValue: 0,
        soldValue: 0,
      };
    });

    const points = timeline.map((tSec) => {
      let totalPnl = 0;
      allSymbols.forEach((sym) => {
        const candles = candleDataBySym[sym];
        while (ptr[sym] < candles.length && candles[ptr[sym]].t <= tSec) {
          lastPrice[sym] = candles[ptr[sym]].c;
          ptr[sym]++;
        }

        const symTrades = tradesBySym[sym] || [];
        while (tradeIdx[sym] < symTrades.length && symTrades[tradeIdx[sym]].tsSec <= tSec) {
          const tr = symTrades[tradeIdx[sym]];
          if (tr.side === "BUY") {
            simState[sym].qty += tr.qty;
            simState[sym].boughtValue += tr.qty * tr.price;
          } else if (tr.side === "SELL") {
            simState[sym].qty = Math.max(0, simState[sym].qty - tr.qty);
            simState[sym].soldValue += tr.qty * tr.price;
          }
          tradeIdx[sym]++;
        }

        const st = simState[sym];
        const baseCost = (qtyOpenMap[sym] || 0) * (prevCloseBySym[sym] || 0) + st.boughtValue;
        const valNow = st.qty * (lastPrice[sym] || 0) + st.soldValue;
        totalPnl += valNow - baseCost;
      });

      return { t: tSec, v: Number(totalPnl.toFixed(2)) };
    });

    const latestPnl = points.length > 0 ? points[points.length - 1].v : 0;
    let totalBasis = 0;
    allSymbols.forEach((sym) => {
      totalBasis += (qtyOpenMap[sym] || 0) * (prevCloseBySym[sym] || 0) + simState[sym].boughtValue;
    });
    const currentPnlPercent = totalBasis > 0 ? Number(((latestPnl / totalBasis) * 100).toFixed(2)) : 0;

    const payload = { points, currentPnl: latestPnl, currentPnlPercent };
    await setCache(userCurveCacheKey, payload, 60);
    return res.json(payload);
  } catch (err) {
    console.error("Error in /pnl-history:", err);
    res.status(500).json({ error: "Server error" });
  }
});


router.get("/summary", requireAuth, async (req, res) => {
  try {
    const { uid } = req.user;
    if (!uid) return res.status(401).json({ error: "Unauthorized" });

    const cacheKey = `portfolio:summary:v2:${uid}`;
    // ?fresh=1 → bust cache and recompute
    if (req.query.fresh === '1') {
      await delCache(cacheKey);
      console.log(`[Redis BUST] ${cacheKey}`);
    }
    const cached = await getCache(cacheKey);
    if (cached) {
      console.log(`[Redis HIT] ${cacheKey}`);
      return res.json(cached);
    }
    console.log(`[Redis MISS] ${cacheKey}`);

    // Resolve User ID from UID
    const userRes = await db.query('SELECT id FROM users WHERE uid = $1', [uid]);
    if (userRes.rows.length === 0) {
      const empty = { summary: { investedValue: 0, currentValue: 0, realizedPnL: 0, unrealizedPnL: 0, totalPnL: 0, dayReturns: 0, dayReturnsPercent: 0, totalReturns: 0, totalReturnsPercent: 0 }, holdings: [], chartData: [] };
      return res.json(empty);
    }
    const userId = userRes.rows[0].id;

    const cashFlowRes = await db.query(
      `SELECT 
         SUM(CASE WHEN transaction_type = 'BUY' THEN amount ELSE 0 END) as total_buy,
         SUM(CASE WHEN transaction_type = 'SELL' THEN amount ELSE 0 END) as total_sell
       FROM wallet_transactions
       WHERE user_id = $1 AND reference_type = 'TRADE'`,
      [userId]
    );

    const totalBuy = Number(cashFlowRes.rows[0]?.total_buy || 0);
    const totalSell = Number(cashFlowRes.rows[0]?.total_sell || 0);

    const posRes = await db.query(
      `SELECT s.symbol, s.stock_name as name, p.remaining_quantity, p.entry_price 
       FROM positions p
       JOIN stocks s ON p.stock_id = s.id
       WHERE p.user_id = $1 
         AND (p.status = 'OPEN' OR (p.status = 'CLOSED' AND p.updated_at >= CURRENT_DATE AT TIME ZONE 'Asia/Kolkata'))`,
      [userId]
    );

    const { rows: tradesToday } = await db.query(
      `SELECT s.symbol, t.side, t.quantity, t.price
       FROM trades t
       JOIN stocks s ON t.stock_id = s.id
       WHERE t.user_id = $1 AND t.created_at >= CURRENT_DATE AT TIME ZONE 'Asia/Kolkata'`,
      [userId]
    );

    const tradesMap = {};
    tradesToday.forEach(t => {
      if (!tradesMap[t.symbol]) tradesMap[t.symbol] = { boughtQty: 0, boughtValue: 0, soldQty: 0, soldValue: 0 };
      const qty = Number(t.quantity), val = qty * Number(t.price);
      if (t.side === 'BUY') { tradesMap[t.symbol].boughtQty += qty; tradesMap[t.symbol].boughtValue += val; }
      else if (t.side === 'SELL') { tradesMap[t.symbol].soldQty += qty; tradesMap[t.symbol].soldValue += val; }
    });

    let investedOpen = 0, currentOpen = 0, dayReturns = 0;
    const holdings = [];

    const symbolPositions = {};
    posRes.rows.forEach(pos => {
      if (!symbolPositions[pos.symbol]) symbolPositions[pos.symbol] = { symbol: pos.symbol, name: pos.name, quantity: 0, entryValue: 0 };
      symbolPositions[pos.symbol].quantity += Number(pos.remaining_quantity);
      symbolPositions[pos.symbol].entryValue += Number(pos.remaining_quantity) * Number(pos.entry_price);
    });

    const allSymbols = [...new Set([...posRes.rows.map(r => r.symbol), ...Object.keys(tradesMap)])];

    const { quotes, asOf, missingSymbols } = await portfolioQuotes(allSymbols);
    const complete = missingSymbols.length === 0;

    // Fetch sectors for all symbols in parallel
    let sectorMap = {};
    try {
      const sectorPromises = allSymbols.map(async (symbol) => {
        const pos = symbolPositions[symbol];
        const sectorName = await resolveStockSector(symbol, pos?.name || "");
        return { symbol, sector: sectorName };
      });
      const sectorResults = await Promise.all(sectorPromises);
      sectorResults.forEach(item => {
        sectorMap[item.symbol] = item.sector;
      });
    } catch (e) {
      console.error("Sector fetch error:", e.message);
    }

    allSymbols.forEach(symbol => {
      const pos = symbolPositions[symbol];
      const qty = pos ? pos.quantity : 0;
      const avg = pos && qty > 0 ? pos.entryValue / qty : 0;
      const quote = quotes.get(symbol);
      if (!quote) {
        investedOpen += qty * avg;
        if (qty > 0) holdings.push({ symbol, name: pos.name || symbol, quantity: qty, invested: Number((qty * avg).toFixed(2)), currentPrice: null, dayChangePercent: null, current: null, pnl: null, pnlPercent: null, sector: sectorMap[symbol] || "Others" });
        return;
      }
      const { price: ltp, previous: prevClose, change } = quote;
      const dayChangePercent = change / prevClose * 100;
      const tr = tradesMap[symbol] || { boughtQty: 0, boughtValue: 0, soldQty: 0, soldValue: 0 };
      const qtyYesterday = Math.max(0, qty - tr.boughtQty + tr.soldQty);
      const invested = qty * avg, current = qty * ltp, pnl = current - invested;
      const todayPnl = (current + tr.soldValue) - (qtyYesterday * prevClose + tr.boughtValue);
      investedOpen += invested; currentOpen += current; dayReturns += todayPnl;
      if (qty > 0) holdings.push({
        symbol, name: pos.name || symbol, quantity: qty,
        currentPrice: Number(ltp), dayChangePercent: Number(dayChangePercent.toFixed(2)),
        invested: Number(invested.toFixed(2)), current: Number(current.toFixed(2)),
        pnl: Number(pnl.toFixed(2)), pnlPercent: Number((invested > 0 ? (pnl / invested) * 100 : 0).toFixed(2)),
        sector: sectorMap[symbol] || "Others"
      });
    });

    if (isNaN(currentOpen)) currentOpen = 0;
    if (isNaN(investedOpen)) investedOpen = 0;

    const realizedRes = await db.query(`SELECT SUM(realized_pnl) as total_pnl FROM trades WHERE user_id = $1`, [userId]);
    const realizedPnL = Number(realizedRes.rows[0]?.total_pnl || 0);

    const monthlyRes = await db.query(
      `SELECT SUM(realized_pnl) as total FROM trades WHERE user_id = $1 AND created_at >= date_trunc('month', CURRENT_DATE)`, [userId]
    );
    const monthlyRealizedPnL = Number(monthlyRes.rows[0]?.total || 0);
    const unrealizedPnL = currentOpen - investedOpen;
    const unrealizedReturnPercent = investedOpen > 0 ? (unrealizedPnL / investedOpen) * 100 : 0;
    const dayReturnsPercent = (currentOpen - dayReturns) > 0 ? (dayReturns / (currentOpen - dayReturns)) * 100 : 0;

    const chartRes = await db.query(`
      SELECT realized_pnl, created_at FROM trades
      WHERE user_id = $1 AND realized_pnl IS NOT NULL ORDER BY created_at ASC
    `, [userId]);

    const chartData = [];
    let runningPnL = 0;
    chartRes.rows.forEach(r => {
      if (r.created_at) { runningPnL += Number(r.realized_pnl || 0); chartData.push({ date: r.created_at, value: Number(runningPnL.toFixed(2)) }); }
    });


    const lifetimeInvestedRes = await db.query(
      `SELECT SUM(price * quantity) as total_invested FROM trades WHERE user_id = $1 AND side = 'BUY'`, [userId]
    );
    const lifetimeInvested = Number(lifetimeInvestedRes.rows[0]?.total_invested || 0);
    const totalPnL = realizedPnL + unrealizedPnL;
    const totalValue = lifetimeInvested + totalPnL;
    const currentReturnsPercent = investedOpen > 0 ? ((currentOpen - investedOpen) / investedOpen) * 100 : 0;
    const totalReturnsPercent = lifetimeInvested > 0 ? ((totalValue - lifetimeInvested) / lifetimeInvested) * 100 : 0;

    const payload = {
      quoteAsOf: asOf, missingSymbols,
      summary: {
        currentInvested: Number(investedOpen.toFixed(2)), currentValue: complete ? Number(currentOpen.toFixed(2)) : null,
        currentReturnsPercent: complete ? Number(currentReturnsPercent.toFixed(2)) : null,
        totalInvested: Number(lifetimeInvested.toFixed(2)), totalValue: complete ? Number(totalValue.toFixed(2)) : null,
        totalReturnsPercent: complete ? Number(totalReturnsPercent.toFixed(2)) : null,
        realizedPnL: Number(realizedPnL.toFixed(2)), monthlyRealizedPnL: Number(monthlyRealizedPnL.toFixed(2)),
        dayReturns: complete ? Number(dayReturns.toFixed(2)) : null, dayReturnsPercent: complete ? Number(dayReturnsPercent.toFixed(2)) : null
      },
      holdings,
      chartData
    };

    if (complete) await setCache(cacheKey, payload, CACHE_TTL);
    res.json(payload);

  } catch (err) {
    console.error("Portfolio Summary Error:", err);
    res.status(500).json({ error: "Failed to fetch summary" });
  }
});

/**
 * GET /api/portfolio/history
 */
router.get("/history", requireAuth, async (req, res) => {
  try {
    const { uid } = req.user;
    if (!uid) return res.status(401).json({ error: "Unauthorized" });
    const userRes = await db.query('SELECT id FROM users WHERE uid = $1', [uid]);
    if (userRes.rows.length === 0) return res.json([]);
    const userId = userRes.rows[0].id;
    const detailedResult = await db.query(
      `SELECT o.id, s.symbol, s.stock_name as name, o.side, o.quantity, o.order_type,
              CASE WHEN o.order_type::text='LIMIT' THEN o.price END AS limit_price,
              CASE WHEN o.order_type::text='LIMIT' THEN t.price ELSE o.price END AS price,
              o.status, o.updated_at as created_at,
              o.quantity * CASE WHEN o.order_type::text='LIMIT' THEN t.price ELSE o.price END AS total_price
       FROM orders o JOIN stocks s ON o.stock_id = s.id
       LEFT JOIN trades t ON t.order_id=o.id
       WHERE o.user_id = $1 ORDER BY o.updated_at DESC`, [userId]
    );
    res.json(detailedResult.rows);
  } catch (err) {
    console.error("Portfolio History Error:", err);
    res.status(500).json({ error: "Failed" });
  }
});

/**
 * GET /api/portfolio/ai-eval
 * Cached per-user for 1 hour.
 */
router.get("/ai-eval", requireAuth, async (req, res) => {
  try {
    const { uid } = req.user;
    if (!uid) return res.status(401).json({ error: "Unauthorized" });

    const cacheKey = `portfolio:ai-eval:v2:${uid}`;
    // ?fresh=1 → bust cache and recompute
    if (req.query.fresh === '1') {
      await delCache(cacheKey);
      console.log(`[Redis BUST] ${cacheKey}`);
    }
    const cached = await getCache(cacheKey);
    if (cached) { console.log(`[Redis HIT] ${cacheKey}`); return res.json(cached); }
    console.log(`[Redis MISS] ${cacheKey}`);


    const userRes = await db.query('SELECT id FROM users WHERE uid = $1', [uid]);
    if (userRes.rows.length === 0) return res.json({ bullScore: 0, winRate: 0, sharpeRatio: 0, dynamicCap: 10000, totalTrades: 0, totalClosed: 0 });
    const userId = userRes.rows[0].id;

    const tradesRes = await db.query(
      "SELECT *, EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata' - created_at)) AS age_seconds FROM trades WHERE user_id = $1 ORDER BY created_at ASC",
      [userId]
    );
    const trades = tradesRes.rows;

    let totalWins = 0, totalClosed = 0;
    const returns = [];
    for (const t of trades) {
      if (t.realized_pnl != null) {
        totalClosed++;
        if (Number(t.realized_pnl) > 0) totalWins++;
        returns.push((Number(t.realized_pnl) / (Number(t.price) * Number(t.quantity))));
      }
    }

    const winRate = totalClosed > 0 ? (totalWins / totalClosed) * 100 : 0;
    const sharpe = calculateSharpeRatio(returns);
    const consistencyScore = 80;
    const activityScore = trades.length > 10 ? 90 : 50;
    const bullScore = calculateBullScore(winRate, sharpe, consistencyScore, activityScore);
    const baseCap = 100000;
    const dynamicCap = calculateDynamicCap(baseCap, trades);

    const windows = {};
    for (const days of [1, 7, 30]) {
      const closed = trades.filter(t => t.realized_pnl != null && t.age_seconds != null &&
        Number(t.age_seconds) >= 0 && Number(t.age_seconds) < days * 86400);
      const wins = closed.filter(t => Number(t.realized_pnl) > 0).length;
      windows[days + "D"] = { count: closed.length, rate: closed.length ? Number((wins * 100 / closed.length).toFixed(2)) : null };
    }
    const payload = { windows, bullScore, winRate: Number(winRate.toFixed(2)), sharpeRatio: sharpe, dynamicCap, totalTrades: trades.length, totalClosed };
    await setCache(cacheKey, payload, CACHE_TTL);
    res.json(payload);

  } catch (err) {
    console.error("AI Eval Error:", err);
    res.status(500).json({ error: "Failed to evaluate AI metrics" });
  }
});

/**
 * POST /api/portfolio/invalidate-cache
 * Call this after a trade executes to bust the 1hr cache immediately.
 */
router.post("/invalidate-cache", requireAuth, async (req, res) => {
  const { uid } = req.user;
  await delCache(`portfolio:summary:v2:${uid}`);
  await delCache(`portfolio:ai-eval:v2:${uid}`);
  await delCache(`portfolio:forecasts:v2:${uid}`);
  console.log(`[Redis] Cache busted for user ${uid}`);
  res.json({ ok: true });
});

/**
 * GET /api/portfolio/forecasts
 * Cached per-user for 1 hour.
 */
router.get("/forecasts", requireAuth, async (req, res) => {
  try {
    const { uid } = req.user;
    if (!uid) return res.status(401).json({ error: "Unauthorized" });

    const cacheKey = `portfolio:forecasts:v2:${uid}`;
    // ?fresh=1 → bust cache and recompute
    if (req.query.fresh === '1') {
      await delCache(cacheKey);
      console.log(`[Redis BUST] ${cacheKey}`);
    }
    const cached = await getCache(cacheKey);
    if (cached) {
      console.log(`[Redis HIT] ${cacheKey}`);
      return res.json(cached);
    }
    console.log(`[Redis MISS] ${cacheKey}`);

    const userRes = await db.query('SELECT id FROM users WHERE uid = $1', [uid]);
    if (userRes.rows.length === 0) return res.json([]);
    const userId = userRes.rows[0].id;

    // Fetch open positions
    const posRes = await db.query(
      `SELECT s.symbol, s.stock_name as name, p.remaining_quantity, p.entry_price
       FROM positions p JOIN stocks s ON p.stock_id = s.id
       WHERE p.user_id = $1 AND p.status = 'OPEN'`,
      [userId]
    );

    const positions = posRes.rows;
    if (positions.length === 0) {
      return res.json([]);
    }

    const uniqueSymbols = [...new Set(positions.map(p => p.symbol))];

    const base = process.env.PORTFOLIO_FORECAST_URL;
    if (!base) return res.json([]);
    const forecasts = await Promise.all(uniqueSymbols.map(async symbol => {
      const clean = symbol.replace(/\.(NS|BO)$/i, "");
      const response = await fetch(base.replace(/\/$/, "") + "/portfolio-forecast/" + encodeURIComponent(clean), {
        signal: AbortSignal.timeout(15000)
      });
      if (!response.ok) throw new Error("Forecast service unavailable");
      const item = await response.json();
      if (item?.symbol?.replace(/\.(NS|BO)$/i, "") !== clean ||
          !["BUY", "HOLD", "EXIT"].includes(item.signal) ||
          ![item.target1D, item.target7D, item.uncertainty, item.confidence].every(Number.isFinite) ||
          item.target1D <= 0 || item.target7D <= 0 || item.uncertainty < 0 ||
          item.confidence < 0 || item.confidence > 100 || typeof item.narrative !== "string") {
        throw new Error("Invalid forecast response");
      }
      return item;
    }));
    await setCache(cacheKey, forecasts, CACHE_TTL);
    res.json(forecasts);

  } catch (err) {
    console.error("Portfolio forecasts route error:", err);
    res.status(500).json({ error: "Failed to fetch AI forecasts" });
  }
});

/**
 * GET /api/portfolio/allocation
 */
router.get("/allocation", requireAuth, async (req, res) => {
  try {
    const { uid } = req.user;
    if (!uid) return res.status(401).json({ error: "Unauthorized" });
    const userRes = await db.query('SELECT id FROM users WHERE uid = $1', [uid]);
    if (userRes.rows.length === 0) return res.json({ strategy: req.query.strategy || 'equal-weight', allocation: {} });
    const userId = userRes.rows[0].id;
    const posRes = await db.query(
      `SELECT s.symbol, p.remaining_quantity FROM positions p
       JOIN stocks s ON p.stock_id = s.id WHERE p.user_id = $1 AND p.status = 'OPEN'`, [userId]
    );
    const symbols = posRes.rows.map(r => r.symbol);
    const totalCapital = 100000;
    const strategy = req.query.strategy || 'equal-weight';
    const historicalPrices = {};
    symbols.forEach(s => historicalPrices[s] = [100, 102, 99, 105, 101]);
    let allocation;
    if (strategy === 'mvo') allocation = calculateMVOAllocation(symbols, historicalPrices, totalCapital);
    else if (strategy === 'hrp') allocation = calculateHRPAllocation(symbols, historicalPrices, totalCapital);
    else allocation = calculateEqualWeightAllocation(symbols, totalCapital);
    res.json({ strategy, allocation });
  } catch (err) {
    console.error("Allocation Error:", err);
    res.status(500).json({ error: "Failed to compute allocation" });
  }
});

export default router;
