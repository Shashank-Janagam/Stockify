import express from "express";
import { ObjectId } from "mongodb";
import { getDb } from "../../db/mongo.js";
import requireAuth from "../../Middleware/requireAuth.js";
import { upstoxFeedService } from "../websocket/upstoxFeed.service.js";
import { getYahooIndiaHistory } from "../stocks/yahooIndiaHistory.service.js";
import { UNIVERSE_STOCKS, resolveUniverseSymbols } from "./universes.js";

const router = express.Router();
const AEGIS_URL = process.env.AEGIS_URL || "http://127.0.0.1:5050";
const MONITOR_URL = process.env.MONITOR_URL || "http://127.0.0.1:8001";
const FEED_API_URL = process.env.FEED_API_URL || "http://127.0.0.1:4141";

const VALID_TYPES = new Set([
  "momentum",
  "fundamental",
  "news_sentiment",
  "quant",
  "portfolio",
  "risk",
  "adaptive",
]);

const VALID_STATUSES = new Set(["running", "paused", "monitoring", "stopped"]);

function toObjectId(id) {
  try {
    return new ObjectId(id);
  } catch {
    return null;
  }
}

async function getLiveTickPrice(symbol) {
  const clean = String(symbol || "").replace(/\.(NS|BO)$/i, "").toUpperCase();
  if (!clean) return null;
  const memTick = upstoxFeedService.getTick(clean);
  if (memTick && Number(memTick.ltp || memTick.price) > 0) {
    return {
      symbol: clean,
      price: Number(memTick.ltp || memTick.price),
      percent: Number(memTick.percent || 0),
    };
  }
  try {
    const r = await fetch(`${FEED_API_URL}/api/snapshot/${encodeURIComponent(clean)}`);
    if (r.ok) {
      const d = await r.json();
      const p = Number(d.ltp || d.price || 0);
      if (p > 0) return { symbol: clean, price: p, percent: Number(d.percent || 0) };
    }
  } catch { /* ignore */ }
  return null;
}

async function enrichAgentDocWithLivePrices(doc) {
  if (!doc || !Array.isArray(doc.positions) || doc.positions.length === 0) return doc;
  const updatedPositions = await Promise.all(
    doc.positions.map(async (p) => {
      const tick = await getLiveTickPrice(p.symbol);
      return tick ? { ...p, currentPrice: tick.price } : p;
    })
  );
  return { ...doc, positions: updatedPositions };
}

function serializeAgent(doc, pendingCount = 0) {
  const virtualCapital = Number(doc.virtualCapital || 100000);
  const cashBalance = Number(doc.cashBalance ?? virtualCapital);
  const positions = Array.isArray(doc.positions) ? doc.positions : [];
  const investedValue = positions.reduce(
    (sum, p) => sum + Number(p.quantity || 0) * Number(p.currentPrice || p.avgPrice || 0),
    0
  );
  const totalValue = cashBalance + investedValue;
  const pnl = totalValue - virtualCapital;
  const pnlPercent = virtualCapital > 0 ? (pnl / virtualCapital) * 100 : 0;

  return {
    id: doc._id.toString(),
    userId: doc.userId,
    name: doc.name,
    agentType: doc.agentType,
    status: doc.status,
    virtualCapital,
    cashBalance: Number(cashBalance.toFixed(2)),
    totalValue: Number(totalValue.toFixed(2)),
    pnl: Number(pnl.toFixed(2)),
    pnlPercent: Number(pnlPercent.toFixed(2)),
    objective: doc.objective,
    riskTolerance: doc.riskTolerance,
    marketUniverse: doc.marketUniverse,
    dailyLossLimitPct: doc.dailyLossLimitPct,
    maxOpenPositions: doc.maxOpenPositions,
    autonomyLevel: doc.autonomyLevel,
    positions,
    openPositionsCount: positions.length,
    pendingApprovalsCount: pendingCount,
    lastRunAt: doc.lastRunAt || null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

async function triggerAgentCycle(db, doc, uid) {
  try {
    const memories = await db
      .collection("agent_memory")
      .find({ agentId: doc._id.toString() })
      .sort({ createdAt: -1 })
      .limit(8)
      .toArray();

    const response = await fetch(`${AEGIS_URL}/agents/run-cycle`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        agent: serializeAgent(doc),
        memories: memories.map((m) => ({
          type: m.memoryType,
          content: m.content,
          createdAt: m.createdAt,
        })),
        uid,
      }),
    });
    if (!response.ok) return null;
    return await response.json();
  } catch (err) {
    console.error(`[Agents] Trigger cycle error for ${doc.name}:`, err.message);
    return null;
  }
}

// Create a new autonomous agent
router.post("/", requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const agentsCol = db.collection("aegis_agents");
    const logCol = db.collection("agent_activity_log");

    const {
      name,
      agentType = "adaptive",
      virtualCapital = 100000,
      objective = "Capital growth within approved risk limits",
      riskTolerance = "moderate",
      marketUniverse = "NIFTY 50",
      dailyLossLimitPct = 2.0,
      maxOpenPositions = 5,
      autonomyLevel = "autonomous",
      status = "running",
    } = req.body || {};

    if (!name || !String(name).trim()) {
      return res.status(400).json({ success: false, message: "Agent name is required." });
    }

    const cleanType = VALID_TYPES.has(String(agentType).toLowerCase())
      ? String(agentType).toLowerCase()
      : "adaptive";
    const cleanStatus = VALID_STATUSES.has(String(status).toLowerCase())
      ? String(status).toLowerCase()
      : "running";
    const capital = Math.max(1000, Number(virtualCapital) || 100000);

    const existing = await agentsCol.findOne({
      userId: req.user.uid,
      name: { $regex: `^${String(name).trim()}$`, $options: "i" },
    });
    if (existing) {
      return res.status(400).json({
        success: false,
        message: `An agent named "${name}" already exists.`,
      });
    }

    const now = new Date();
    const doc = {
      userId: req.user.uid,
      name: String(name).trim(),
      agentType: cleanType,
      status: cleanStatus,
      virtualCapital: capital,
      cashBalance: capital,
      objective: String(objective),
      riskTolerance: String(riskTolerance).toLowerCase(),
      marketUniverse: String(marketUniverse),
      dailyLossLimitPct: Math.max(0.5, Math.min(20, Number(dailyLossLimitPct) || 2)),
      maxOpenPositions: Math.max(1, Math.min(25, Number(maxOpenPositions) || 5)),
      autonomyLevel: String(autonomyLevel),
      positions: [],
      realizedPnl: 0,
      dailyPnl: 0,
      lastRunAt: null,
      createdAt: now,
      updatedAt: now,
    };

    const result = await agentsCol.insertOne(doc);
    doc._id = result.insertedId;

    await logCol.insertOne({
      agentId: doc._id.toString(),
      userId: req.user.uid,
      timestamp: now,
      phase: "perception",
      description: `Agent "${doc.name}" initialized (${cleanType.replace("_", " ")}, ₹${capital.toLocaleString("en-IN")} virtual capital, ${autonomyLevel.replace("_", " ")}).`,
      details: {
        marketUniverse: doc.marketUniverse,
        dailyLossLimitPct: doc.dailyLossLimitPct,
        maxOpenPositions: doc.maxOpenPositions,
      },
    });

    res.status(201).json({
      success: true,
      agent: serializeAgent(doc, 0),
    });

    if (doc.status === "running") {
      triggerAgentCycle(db, doc, req.user.uid).catch(() => {});
    }
  } catch (err) {
    console.error("[Agents] Create error:", err);
    res.status(500).json({ success: false, message: "Failed to create agent." });
  }
});

// List all agents for the user
router.get("/", requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const agents = await db
      .collection("aegis_agents")
      .find({ userId: req.user.uid })
      .sort({ createdAt: -1 })
      .toArray();

    const approvalCounts = await db
      .collection("agent_pending_approvals")
      .aggregate([
        { $match: { userId: req.user.uid, status: "pending" } },
        { $group: { _id: "$agentId", count: { $sum: 1 } } },
      ])
      .toArray();

    const countMap = Object.fromEntries(approvalCounts.map((c) => [c._id, c.count]));
    const enriched = await Promise.all(agents.map((a) => enrichAgentDocWithLivePrices(a)));
    const serialized = enriched.map((a) => serializeAgent(a, countMap[a._id.toString()] || 0));

    res.json({ success: true, agents: serialized });
  } catch (err) {
    console.error("[Agents] List error:", err);
    res.status(500).json({ success: false, message: "Failed to list agents." });
  }
});

// Fetch Monitor indicator values for a specific stock in an agent's workspace
router.get("/:id/indicators/:symbol", requireAuth, async (req, res) => {
  try {
    const cleanSym = String(req.params.symbol || "")
      .toUpperCase()
      .replace(/\.(NS|BO)$/i, "")
      .trim();
    if (!cleanSym) {
      return res.status(400).json({ success: false, message: "Symbol is required." });
    }

    let indicators = null;
    try {
      const mRes = await fetch(`${MONITOR_URL}/api/signals/analyze`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ symbols: [cleanSym] }),
      });
      if (mRes.ok) {
        const mData = await mRes.json();
        indicators = mData?.results?.[cleanSym] || null;
      }
    } catch { /* Monitor offline */ }

    if (!indicators) {
      // Self-calculate indicators from Yahoo history if Monitor is offline
      try {
        const candles = await getYahooIndiaHistory(`${cleanSym}.NS`, 5, "5m");
        const closes = (candles || []).map((c) => Number(c.c ?? c.close)).filter((n) => n > 0);
        if (closes.length >= 15) {
          const calcEma = (arr, period) => {
            const k = 2 / (period + 1);
            let e = arr[0];
            for (let i = 1; i < arr.length; i++) e = arr[i] * k + e * (1 - k);
            return e;
          };
          const ema9 = calcEma(closes, 9);
          const ema21 = calcEma(closes, 21);
          const ema12 = calcEma(closes, 12);
          const ema26 = calcEma(closes, 26);
          const macdHist = (ema12 - ema26) * 0.25;
          const slice50 = closes.slice(-50);
          const sma50 = slice50.reduce((a, b) => a + b, 0) / slice50.length;
          const slice20 = closes.slice(-20);
          const mean20 = slice20.reduce((a, b) => a + b, 0) / slice20.length;
          const std20 = Math.sqrt(slice20.reduce((a, b) => a + (b - mean20) ** 2, 0) / slice20.length);

          let avgGain = 0, avgLoss = 0;
          for (let i = 1; i < closes.length; i++) {
            const diff = closes[i] - closes[i - 1];
            const g = diff > 0 ? diff : 0;
            const l = diff < 0 ? -diff : 0;
            avgGain = (avgGain * 13 + g) / 14;
            avgLoss = (avgLoss * 13 + l) / 14;
          }
          const rsi14 = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
          const sig = rsi14 <= 32 ? "OVERSOLD" : rsi14 >= 72 ? "OVERBOUGHT" : ema9 > ema21 ? "BULLISH_CROSS" : ema9 < ema21 ? "BEARISH_CROSS" : "NEUTRAL";
          const tick = await getLiveTickPrice(cleanSym);
          return res.json({
            success: true,
            indicators: {
              symbol: cleanSym,
              price: tick?.price ?? closes[closes.length - 1],
              changePct: tick?.percent ?? 0,
              rsi14: Number(rsi14.toFixed(2)),
              ema9: Number(ema9.toFixed(2)),
              ema21: Number(ema21.toFixed(2)),
              sma50: Number(sma50.toFixed(2)),
              macdHist: Number(macdHist.toFixed(4)),
              bbUpper: Number((mean20 + 2 * std20).toFixed(2)),
              bbLower: Number((mean20 - 2 * std20).toFixed(2)),
              signal: sig,
              source: "self_calculated",
            },
          });
        }
      } catch { /* fallback below */ }

      const tick = await getLiveTickPrice(cleanSym);
      return res.json({
        success: true,
        indicators: {
          symbol: cleanSym,
          price: tick?.price ?? null,
          changePct: tick?.percent ?? 0,
          signal: "UNAVAILABLE",
          source: "monitor_offline",
        },
      });
    }

    return res.json({ success: true, indicators });
  } catch (err) {
    console.error("[Agents] Indicator fetch error:", err);
    res.status(500).json({ success: false, message: "Failed to fetch indicator values." });
  }
});

// Get single agent with activity log & pending approvals
router.get("/:id", requireAuth, async (req, res) => {
  try {
    const oid = toObjectId(req.params.id);
    if (!oid) return res.status(400).json({ success: false, message: "Invalid agent ID." });

    const db = getDb();
    const doc = await db.collection("aegis_agents").findOne({ _id: oid, userId: req.user.uid });
    if (!doc) return res.status(404).json({ success: false, message: "Agent not found." });

    const [activity, approvals] = await Promise.all([
      db
        .collection("agent_activity_log")
        .find({ agentId: doc._id.toString() })
        .sort({ timestamp: -1 })
        .limit(50)
        .toArray(),
      db
        .collection("agent_pending_approvals")
        .find({ agentId: doc._id.toString(), status: "pending" })
        .sort({ createdAt: -1 })
        .toArray(),
    ]);

    const watchedSymbols = await resolveUniverseSymbols(doc);
    let monitors = [];
    try {
      const mRes = await fetch(`${MONITOR_URL}/api/watchers/`);
      if (mRes.ok) {
        const mData = await mRes.json();
        const allW = Array.isArray(mData) ? mData : mData.watchers || [];
        const universeSet = new Set(watchedSymbols.map((s) => s.replace(/\.(NS|BO)$/i, "")));
        monitors = allW
          .filter((w) => universeSet.has(String(w.symbol || "").toUpperCase()) || String(w.name || "").includes(doc.name))
          .slice(0, 20);
      }
    } catch { /* monitor service optional */ }

    const enrichedDoc = await enrichAgentDocWithLivePrices(doc);
    const liveQuotes = (
      await Promise.all(watchedSymbols.map((s) => getLiveTickPrice(s)))
    ).filter(Boolean);

    res.json({
      success: true,
      agent: serializeAgent(enrichedDoc, approvals.length),
      activity: activity.map((a) => ({ ...a, id: a._id.toString() })),
      approvals: approvals.map((p) => ({ ...p, id: p._id.toString() })),
      monitors,
      watchedSymbols,
      liveQuotes,
    });
  } catch (err) {
    console.error("[Agents] Get error:", err);
    res.status(500).json({ success: false, message: "Failed to load agent." });
  }
});

// Get agent performance report & memory evaluations
router.get("/:id/performance", requireAuth, async (req, res) => {
  try {
    const oid = toObjectId(req.params.id);
    if (!oid) return res.status(400).json({ success: false, message: "Invalid agent ID." });

    const db = getDb();
    const doc = await db.collection("aegis_agents").findOne({ _id: oid, userId: req.user.uid });
    if (!doc) return res.status(404).json({ success: false, message: "Agent not found." });

    const [memories, execCount] = await Promise.all([
      db.collection("agent_memory").find({ agentId: doc._id.toString() }).sort({ createdAt: -1 }).limit(10).toArray(),
      db.collection("agent_activity_log").countDocuments({ agentId: doc._id.toString(), phase: "execution" }),
    ]);

    const serialized = serializeAgent(doc);
    const unrealizedPnl = (doc.positions || []).reduce(
      (sum, p) => sum + (Number(p.currentPrice || p.avgPrice) - Number(p.avgPrice)) * Number(p.quantity || 0),
      0
    );

    res.json({
      success: true,
      agent: serialized,
      metrics: {
        virtualCapital: serialized.virtualCapital,
        cashBalance: serialized.cashBalance,
        totalValue: serialized.totalValue,
        totalPnl: serialized.pnl,
        pnlPercent: serialized.pnlPercent,
        realizedPnl: Number((doc.realizedPnl || 0).toFixed(2)),
        unrealizedPnl: Number(unrealizedPnl.toFixed(2)),
        openPositions: serialized.openPositionsCount,
        executionCycles: execCount,
      },
      memories: memories.map((m) => ({
        id: m._id.toString(),
        type: m.memoryType,
        content: m.content,
        createdAt: m.createdAt,
      })),
    });
  } catch (err) {
    console.error("[Agents] Performance error:", err);
    res.status(500).json({ success: false, message: "Failed to load agent performance." });
  }
});

// Get agent activity log
router.get("/:id/activity", requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const limit = Math.min(100, Number(req.query.limit) || 30);
    const logs = await db
      .collection("agent_activity_log")
      .find({ agentId: req.params.id, userId: req.user.uid })
      .sort({ timestamp: -1 })
      .limit(limit)
      .toArray();

    res.json({
      success: true,
      activity: logs.map((l) => ({
        id: l._id.toString(),
        agentId: l.agentId,
        timestamp: l.timestamp,
        phase: l.phase,
        description: l.description,
        details: l.details || {},
      })),
    });
  } catch (err) {
    console.error("[Agents] Activity error:", err);
    res.status(500).json({ success: false, message: "Failed to fetch activity log." });
  }
});

// Append activity / memory / trade state from Python runner
router.post("/:id/cycle-result", requireAuth, async (req, res) => {
  try {
    const oid = toObjectId(req.params.id);
    if (!oid) return res.status(400).json({ success: false, message: "Invalid agent ID." });

    const db = getDb();
    const agentsCol = db.collection("aegis_agents");
    const doc = await agentsCol.findOne({ _id: oid, userId: req.user.uid });
    if (!doc) return res.status(404).json({ success: false, message: "Agent not found." });

    const { logs = [], trade, pendingApproval, memory, positionPrices } = req.body || {};
    const now = new Date();

    if (positionPrices && typeof positionPrices === "object" && Array.isArray(doc.positions) && doc.positions.length > 0) {
      doc.positions = doc.positions.map((p) =>
        positionPrices[p.symbol] ? { ...p, currentPrice: Number(positionPrices[p.symbol]) } : p
      );
      await agentsCol.updateOne({ _id: oid }, { $set: { positions: doc.positions } });
    }

    if (Array.isArray(logs) && logs.length > 0) {
      await db.collection("agent_activity_log").insertMany(
        logs.map((l) => ({
          agentId: doc._id.toString(),
          userId: req.user.uid,
          timestamp: l.timestamp ? new Date(l.timestamp) : now,
          phase: l.phase || "reasoning",
          description: l.description || "",
          details: l.details || {},
        }))
      );
    }

    if (memory && memory.content) {
      await db.collection("agent_memory").insertOne({
        agentId: doc._id.toString(),
        userId: req.user.uid,
        memoryType: memory.memoryType || "decision",
        content: memory.content,
        metadata: memory.metadata || {},
        createdAt: now,
      });
    }

    const updates = { lastRunAt: now, updatedAt: now };

    if (trade && trade.symbol && trade.quantity > 0 && trade.price > 0) {
      const side = String(trade.side || "BUY").toUpperCase();
      const qty = Number(trade.quantity);
      const price = Number(trade.price);
      const positions = Array.isArray(doc.positions) ? [...doc.positions] : [];
      let cash = Number(doc.cashBalance ?? doc.virtualCapital);

      if (side === "BUY") {
        const cost = qty * price;
        if (cost <= cash) {
          cash -= cost;
          const idx = positions.findIndex((p) => p.symbol === trade.symbol);
          if (idx >= 0) {
            const old = positions[idx];
            const newQty = old.quantity + qty;
            positions[idx] = {
              ...old,
              quantity: newQty,
              avgPrice: (old.avgPrice * old.quantity + cost) / newQty,
              currentPrice: price,
            };
          } else {
            positions.push({
              symbol: trade.symbol,
              quantity: qty,
              avgPrice: price,
              currentPrice: price,
              enteredAt: now,
            });
          }
          updates.cashBalance = cash;
          updates.positions = positions;
        }
      } else if (side === "SELL") {
        const cleanTradeSym = String(trade.symbol).toUpperCase().replace(/\.(NS|BO)$/i, "");
        const idx = positions.findIndex(
          (p) => String(p.symbol || "").toUpperCase().replace(/\.(NS|BO)$/i, "") === cleanTradeSym
        );
        if (idx >= 0) {
          const old = positions[idx];
          const sellQty = Math.min(qty, old.quantity);
          cash += sellQty * price;
          const realized = (price - old.avgPrice) * sellQty;
          updates.realizedPnl = Number(doc.realizedPnl || 0) + realized;
          if (sellQty >= old.quantity) {
            positions.splice(idx, 1);
          } else {
            positions[idx] = { ...old, quantity: old.quantity - sellQty, currentPrice: price };
          }
          updates.cashBalance = cash;
          updates.positions = positions;
        }
      }
    }

    if (pendingApproval && pendingApproval.symbol) {
      await db.collection("agent_pending_approvals").insertOne({
        agentId: doc._id.toString(),
        agentName: doc.name,
        userId: req.user.uid,
        side: String(pendingApproval.side || "BUY").toUpperCase(),
        symbol: pendingApproval.symbol,
        quantity: Number(pendingApproval.quantity || 1),
        price: Number(pendingApproval.price || 0),
        strategy: pendingApproval.strategy || doc.agentType,
        rationale: pendingApproval.rationale || "",
        status: "pending",
        createdAt: now,
      });
    }

    await agentsCol.updateOne({ _id: oid }, { $set: updates });
    const updated = await agentsCol.findOne({ _id: oid });

    res.json({ success: true, agent: serializeAgent(updated) });
  } catch (err) {
    console.error("[Agents] Cycle result error:", err);
    res.status(500).json({ success: false, message: "Failed to save cycle result." });
  }
});

// Modify agent configuration
router.patch("/:id", requireAuth, async (req, res) => {
  try {
    const oid = toObjectId(req.params.id);
    if (!oid) return res.status(400).json({ success: false, message: "Invalid agent ID." });

    const db = getDb();
    const agentsCol = db.collection("aegis_agents");
    const doc = await agentsCol.findOne({ _id: oid, userId: req.user.uid });
    if (!doc) return res.status(404).json({ success: false, message: "Agent not found." });

    const body = req.body || {};
    const updates = { updatedAt: new Date() };
    const changedFields = [];

    if (body.name && String(body.name).trim()) {
      updates.name = String(body.name).trim();
      changedFields.push(`name="${updates.name}"`);
    }
    if (body.agentType && VALID_TYPES.has(String(body.agentType).toLowerCase())) {
      updates.agentType = String(body.agentType).toLowerCase();
      changedFields.push(`type=${updates.agentType}`);
    }
    if (body.virtualCapital != null && Number(body.virtualCapital) >= 1000) {
      const nextCap = Number(body.virtualCapital);
      const diff = nextCap - Number(doc.virtualCapital || 0);
      updates.virtualCapital = nextCap;
      updates.cashBalance = Math.max(0, Number(doc.cashBalance ?? doc.virtualCapital) + diff);
      changedFields.push(`capital=₹${nextCap.toLocaleString("en-IN")}`);
    }
    if (body.objective && String(body.objective).trim()) {
      updates.objective = String(body.objective).trim();
      changedFields.push(`objective`);
    }
    if (body.riskTolerance && ["conservative", "moderate", "aggressive"].includes(String(body.riskTolerance).toLowerCase())) {
      updates.riskTolerance = String(body.riskTolerance).toLowerCase();
      changedFields.push(`risk=${updates.riskTolerance}`);
    }
    if (body.marketUniverse && String(body.marketUniverse).trim()) {
      updates.marketUniverse = String(body.marketUniverse).trim().toUpperCase();
      changedFields.push(`universe=${updates.marketUniverse}`);
    }
    if (body.dailyLossLimitPct != null) {
      updates.dailyLossLimitPct = Math.max(0.5, Math.min(20, Number(body.dailyLossLimitPct)));
      changedFields.push(`dailyLossLimit=${updates.dailyLossLimitPct}%`);
    }
    if (body.maxOpenPositions != null) {
      updates.maxOpenPositions = Math.max(1, Math.min(25, Number(body.maxOpenPositions)));
      changedFields.push(`maxPositions=${updates.maxOpenPositions}`);
    }
    if (body.autonomyLevel && ["research_only", "user_approval", "autonomous"].includes(String(body.autonomyLevel))) {
      updates.autonomyLevel = String(body.autonomyLevel);
      changedFields.push(`autonomy=${updates.autonomyLevel}`);
    }
    if (body.status && VALID_STATUSES.has(String(body.status).toLowerCase())) {
      updates.status = String(body.status).toLowerCase();
      changedFields.push(`status=${updates.status}`);
    }

    await agentsCol.updateOne({ _id: oid }, { $set: updates });

    if (changedFields.length > 0) {
      await db.collection("agent_activity_log").insertOne({
        agentId: doc._id.toString(),
        userId: req.user.uid,
        timestamp: new Date(),
        phase: "planning",
        description: `Agent configuration updated: ${changedFields.join(", ")}.`,
        details: updates,
      });
    }

    const updated = await agentsCol.findOne({ _id: oid });
    if (updates.status === "running" && updated) {
      await triggerAgentCycle(db, updated, req.user.uid);
    }
    const refreshed = await agentsCol.findOne({ _id: oid });
    res.json({ success: true, agent: serializeAgent(refreshed || updated) });
  } catch (err) {
    console.error("[Agents] Update error:", err);
    res.status(500).json({ success: false, message: "Failed to modify agent." });
  }
});

// Direct natural-language command/modify bar for an agent (no chat UI required)
router.post("/:id/command", requireAuth, async (req, res) => {
  try {
    const oid = toObjectId(req.params.id);
    if (!oid) return res.status(400).json({ success: false, message: "Invalid agent ID." });

    const prompt = String(req.body?.prompt || "").trim();
    if (!prompt) return res.status(400).json({ success: false, message: "Command prompt is required." });

    const db = getDb();
    const agentsCol = db.collection("aegis_agents");
    const doc = await agentsCol.findOne({ _id: oid, userId: req.user.uid });
    if (!doc) return res.status(404).json({ success: false, message: "Agent not found." });

    const lower = prompt.toLowerCase();
    const updates = { updatedAt: new Date() };
    const notes = [];

    // Direct SELL command while agent is running (e.g. "sell INFY, TCS", "sell all", "exit RELIANCE")
    if (/^\s*(sell|exit|square\s*off|liquidate)\b/i.test(lower)) {
      const positions = Array.isArray(doc.positions) ? [...doc.positions] : [];
      const sellAll = /\b(all|everything|positions)\b/i.test(lower);
      const tokens = prompt
        .toUpperCase()
        .replace(/\b(SELL|EXIT|SQUARE|OFF|LIQUIDATE|STOCKS|THESE|SHARES|PLEASE|NOW|AND)\b/g, " ")
        .split(/[\s,;]+/)
        .map((t) => t.replace(/\.(NS|BO)$/i, "").trim())
        .filter((t) => t.length >= 2);

      const toSell = sellAll
        ? [...positions]
        : positions.filter((p) => {
            const pClean = String(p.symbol || "").toUpperCase().replace(/\.(NS|BO)$/i, "");
            return tokens.includes(pClean);
          });

      if (toSell.length === 0) {
        return res.json({
          success: true,
          message: `No matching open positions found in ${doc.name} for "${prompt}".`,
          agent: serializeAgent(doc),
        });
      }

      let cash = Number(doc.cashBalance ?? doc.virtualCapital);
      let realized = Number(doc.realizedPnl || 0);
      const remaining = [...positions];
      const soldSummaries = [];
      const pbPort = process.env.PORT || 4000;

      for (const pos of toSell) {
        const cleanSym = String(pos.symbol || "").toUpperCase().replace(/\.(NS|BO)$/i, "");
        const tick = await getLiveTickPrice(cleanSym);
        const execPrice = Number(tick?.price || pos.currentPrice || pos.avgPrice || 0);
        const qty = Number(pos.quantity || 0);
        if (qty <= 0) continue;

        cash += qty * execPrice;
        realized += (execPrice - Number(pos.avgPrice || execPrice)) * qty;

        const rIdx = remaining.findIndex(
          (p) => String(p.symbol || "").toUpperCase().replace(/\.(NS|BO)$/i, "") === cleanSym
        );
        if (rIdx >= 0) remaining.splice(rIdx, 1);

        try {
          await fetch(`http://127.0.0.1:${pbPort}/api/sellStock/sell`, {
            method: "POST",
            headers: {
              "x-user-uid": req.user.uid,
              "x-bypass-auth": "true",
              "x-silent-notifications": "true",
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              symbol: `${cleanSym}.NS`,
              quantity: qty,
              product_type: "Delivery",
              sl_enabled: false,
              category: "AEGIS_AGENT",
            }),
          });
        } catch { /* best-effort PaperBull sync */ }

        soldSummaries.push(`${qty} ${cleanSym} @ ₹${execPrice.toFixed(2)}`);
      }

      await agentsCol.updateOne(
        { _id: oid },
        { $set: { cashBalance: cash, positions: remaining, realizedPnl: realized, updatedAt: new Date() } }
      );
      await db.collection("agent_activity_log").insertOne({
        agentId: doc._id.toString(),
        userId: req.user.uid,
        timestamp: new Date(),
        phase: "execution",
        description: `User-directed SELL executed: ${soldSummaries.join(", ")}.`,
        details: { sold: soldSummaries, prompt },
      });

      const refreshed = await enrichAgentDocWithLivePrices(await agentsCol.findOne({ _id: oid }));
      return res.json({
        success: true,
        message: `Sold ${soldSummaries.join(", ")} for ${doc.name}.`,
        agent: serializeAgent(refreshed),
      });
    }

    // Action commands
    if (/\b(run now|run cycle|execute now|trade now|run)\b/.test(lower) && !/running/.test(lower)) {
      const cycleRes = await triggerAgentCycle(db, doc, req.user.uid);
      const refreshed = await agentsCol.findOne({ _id: oid });
      return res.json({
        success: true,
        message: cycleRes ? `Executed cycle for ${doc.name}.` : `Triggered cycle for ${doc.name}.`,
        agent: serializeAgent(refreshed || doc),
      });
    }

    if (/\b(kill|stop)\b/.test(lower)) {
      updates.status = "stopped";
      notes.push("status=stopped (Kill Switch)");
    } else if (/\b(pause|hold)\b/.test(lower)) {
      updates.status = "paused";
      notes.push("status=paused");
    } else if (/\b(start|resume|activate|enable)\b/.test(lower)) {
      updates.status = "running";
      notes.push("status=running");
    } else if (/\b(monitor only|monitoring)\b/.test(lower)) {
      updates.status = "monitoring";
      notes.push("status=monitoring");
    }

    // Risk tolerance
    if (lower.includes("conservative")) { updates.riskTolerance = "conservative"; notes.push("risk=conservative"); }
    else if (lower.includes("aggressive")) { updates.riskTolerance = "aggressive"; notes.push("risk=aggressive"); }
    else if (lower.includes("moderate")) { updates.riskTolerance = "moderate"; notes.push("risk=moderate"); }

    // Autonomy level
    if (lower.includes("research only") || lower.includes("research_only")) {
      updates.autonomyLevel = "research_only"; notes.push("autonomy=research_only");
    } else if (lower.includes("approval") || lower.includes("user_approval")) {
      updates.autonomyLevel = "user_approval"; notes.push("autonomy=user_approval");
    } else if (lower.includes("autonomous") || lower.includes("auto trade")) {
      updates.autonomyLevel = "autonomous"; notes.push("autonomy=autonomous");
    }

    // Universe / Sector
    if (lower.includes("my holdings") || lower.includes("monitor my holdings")) {
      updates.marketUniverse = "MY HOLDINGS"; notes.push("universe=MY HOLDINGS");
    } else if (lower.includes("bank nifty") || lower.includes("banknifty")) {
      updates.marketUniverse = "BANK NIFTY"; notes.push("universe=BANK NIFTY");
    } else if (lower.includes("nifty it")) {
      updates.marketUniverse = "NIFTY IT"; notes.push("universe=NIFTY IT");
    } else if (lower.includes("pharma")) {
      updates.marketUniverse = "NIFTY PHARMA"; notes.push("universe=NIFTY PHARMA");
    } else if (lower.includes("auto")) {
      updates.marketUniverse = "NIFTY AUTO"; notes.push("universe=NIFTY AUTO");
    } else if (lower.includes("energy")) {
      updates.marketUniverse = "NIFTY ENERGY"; notes.push("universe=NIFTY ENERGY");
    } else if (lower.includes("fmcg")) {
      updates.marketUniverse = "NIFTY FMCG"; notes.push("universe=NIFTY FMCG");
    } else if (lower.includes("metal")) {
      updates.marketUniverse = "NIFTY METAL"; notes.push("universe=NIFTY METAL");
    } else if (lower.includes("nifty 50") || lower.includes("nifty50")) {
      updates.marketUniverse = "NIFTY 50"; notes.push("universe=NIFTY 50");
    }

    // Agent type
    for (const t of ["momentum", "fundamental", "quant", "portfolio", "risk", "adaptive"]) {
      if (lower.includes(t)) {
        updates.agentType = t;
        notes.push(`type=${t}`);
        break;
      }
    }
    if (lower.includes("news") || lower.includes("sentiment")) {
      updates.agentType = "news_sentiment";
      notes.push("type=news_sentiment");
    }

    // Numeric parameters: loss limit, max positions, capital
    const lossMatch = lower.match(/(?:loss|stop\s*loss|sl|drawdown)[^\d]*(\d+(?:\.\d+)?)\s*%?/);
    if (lossMatch) {
      updates.dailyLossLimitPct = Math.max(0.5, Math.min(20, Number(lossMatch[1])));
      notes.push(`dailyLossLimit=${updates.dailyLossLimitPct}%`);
    }
    const posMatch = lower.match(/(?:max\s*positions?|positions?)[^\d]*(\d+)/);
    if (posMatch) {
      updates.maxOpenPositions = Math.max(1, Math.min(25, Number(posMatch[1])));
      notes.push(`maxPositions=${updates.maxOpenPositions}`);
    }
    const capMatch = lower.match(/(?:capital|budget|funds?)[^\d]*(\d+(?:\.\d+)?)\s*(k|l|lac|lakh)?/);
    if (capMatch) {
      let cap = Number(capMatch[1]);
      if (capMatch[2] === "k") cap *= 1000;
      if (capMatch[2] && ["l", "lac", "lakh"].includes(capMatch[2])) cap *= 100000;
      if (cap >= 1000) {
        const diff = cap - Number(doc.virtualCapital || 0);
        updates.virtualCapital = cap;
        updates.cashBalance = Math.max(0, Number(doc.cashBalance ?? doc.virtualCapital) + diff);
        notes.push(`capital=₹${cap.toLocaleString("en-IN")}`);
      }
    }

    // Objective update
    const objMatch = prompt.match(/(?:objective|goal)\s*(?:to|as|:|=)\s*(.+)$/i);
    if (objMatch && objMatch[1].trim()) {
      updates.objective = objMatch[1].trim();
      notes.push("objective updated");
    }

    if (notes.length === 0) {
      // Treat as an objective update if user gave a free-form instruction
      updates.objective = prompt;
      notes.push(`objective="${prompt}"`);
    }

    await agentsCol.updateOne({ _id: oid }, { $set: updates });
    await db.collection("agent_activity_log").insertOne({
      agentId: doc._id.toString(),
      userId: req.user.uid,
      timestamp: new Date(),
      phase: "planning",
      description: `Modified via prompt: ${notes.join(", ")}.`,
      details: updates,
    });

    const updated = await agentsCol.findOne({ _id: oid });
    if (updates.status === "running" && updated) {
      await triggerAgentCycle(db, updated, req.user.uid);
    }
    const refreshed = await agentsCol.findOne({ _id: oid });

    res.json({
      success: true,
      message: `Updated ${doc.name}: ${notes.join(", ")}`,
      agent: serializeAgent(refreshed || updated),
    });
  } catch (err) {
    console.error("[Agents] Command error:", err);
    res.status(500).json({ success: false, message: "Failed to apply command." });
  }
});

// Start / Pause / Monitor / Kill Switch
router.patch("/:id/status", requireAuth, async (req, res) => {
  try {
    const oid = toObjectId(req.params.id);
    if (!oid) return res.status(400).json({ success: false, message: "Invalid agent ID." });

    const nextStatus = String(req.body?.status || "").toLowerCase();
    if (!VALID_STATUSES.has(nextStatus)) {
      return res.status(400).json({
        success: false,
        message: "Status must be one of: running, paused, monitoring, stopped.",
      });
    }

    const db = getDb();
    const agentsCol = db.collection("aegis_agents");
    const doc = await agentsCol.findOne({ _id: oid, userId: req.user.uid });
    if (!doc) return res.status(404).json({ success: false, message: "Agent not found." });

    const now = new Date();
    await agentsCol.updateOne(
      { _id: oid },
      { $set: { status: nextStatus, updatedAt: now } }
    );

    if (nextStatus === "stopped") {
      await db.collection("agent_pending_approvals").updateMany(
        { agentId: doc._id.toString(), status: "pending" },
        { $set: { status: "cancelled", updatedAt: now } }
      );
    }

    await db.collection("agent_activity_log").insertOne({
      agentId: doc._id.toString(),
      userId: req.user.uid,
      timestamp: now,
      phase: nextStatus === "stopped" ? "validation" : "perception",
      description:
        nextStatus === "stopped"
          ? `Kill switch activated — "${doc.name}" stopped and pending orders cancelled.`
          : `Agent "${doc.name}" status changed to ${nextStatus}.`,
      details: { previousStatus: doc.status, newStatus: nextStatus },
    });

    const updated = await agentsCol.findOne({ _id: oid });
    if (updates.status === "running" && updated) {
      await triggerAgentCycle(db, updated, req.user.uid);
    }
    const refreshed = await agentsCol.findOne({ _id: oid });
    res.json({ success: true, agent: serializeAgent(refreshed || updated) });
  } catch (err) {
    console.error("[Agents] Status update error:", err);
    res.status(500).json({ success: false, message: "Failed to update agent status." });
  }
});

// Trigger one autonomous cycle immediately via Aegis Python orchestrator
router.post("/:id/run", requireAuth, async (req, res) => {
  try {
    const oid = toObjectId(req.params.id);
    if (!oid) return res.status(400).json({ success: false, message: "Invalid agent ID." });

    const db = getDb();
    const doc = await db.collection("aegis_agents").findOne({ _id: oid, userId: req.user.uid });
    if (!doc) return res.status(404).json({ success: false, message: "Agent not found." });

    if (doc.status === "stopped") {
      return res.status(400).json({ success: false, message: "Agent is stopped. Start it first." });
    }

    const memories = await db
      .collection("agent_memory")
      .find({ agentId: doc._id.toString() })
      .sort({ createdAt: -1 })
      .limit(8)
      .toArray();

    const response = await fetch(`${AEGIS_URL}/agents/run-cycle`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        agent: serializeAgent(doc),
        memories: memories.map((m) => ({
          type: m.memoryType,
          content: m.content,
          createdAt: m.createdAt,
        })),
        uid: req.user.uid,
      }),
    });

    if (!response.ok) {
      const text = await response.text();
      return res.status(502).json({ success: false, message: `Orchestrator error: ${text}` });
    }

    const cycleData = await response.json();
    res.json({ success: true, ...cycleData });
  } catch (err) {
    console.error("[Agents] Run cycle error:", err);
    res.status(500).json({ success: false, message: "Failed to run agent cycle." });
  }
});

// Human-in-the-loop approval / rejection
router.post("/:id/approve", requireAuth, async (req, res) => {
  try {
    const oid = toObjectId(req.params.id);
    if (!oid) return res.status(400).json({ success: false, message: "Invalid agent ID." });

    const { approvalId, decision } = req.body || {};
    const appOid = toObjectId(approvalId);
    if (!appOid || !["approve", "reject"].includes(decision)) {
      return res.status(400).json({ success: false, message: "Valid approvalId and decision required." });
    }

    const db = getDb();
    const approval = await db.collection("agent_pending_approvals").findOne({
      _id: appOid,
      agentId: oid.toString(),
      userId: req.user.uid,
      status: "pending",
    });
    if (!approval) {
      return res.status(404).json({ success: false, message: "Pending approval not found." });
    }

    const now = new Date();
    const newStatus = decision === "approve" ? "approved" : "rejected";
    await db
      .collection("agent_pending_approvals")
      .updateOne({ _id: appOid }, { $set: { status: newStatus, resolvedAt: now } });

    if (decision === "approve") {
      const agentsCol = db.collection("aegis_agents");
      const doc = await agentsCol.findOne({ _id: oid });
      if (doc) {
        const qty = Number(approval.quantity || 1);
        const price = Number(approval.price || 0);
        const positions = Array.isArray(doc.positions) ? [...doc.positions] : [];
        let cash = Number(doc.cashBalance ?? doc.virtualCapital);

        if (approval.side === "BUY" && qty * price <= cash) {
          cash -= qty * price;
          const idx = positions.findIndex((p) => p.symbol === approval.symbol);
          if (idx >= 0) {
            const old = positions[idx];
            const newQty = old.quantity + qty;
            positions[idx] = {
              ...old,
              quantity: newQty,
              avgPrice: (old.avgPrice * old.quantity + qty * price) / newQty,
              currentPrice: price,
            };
          } else {
            positions.push({
              symbol: approval.symbol,
              quantity: qty,
              avgPrice: price,
              currentPrice: price,
              enteredAt: now,
            });
          }
          await agentsCol.updateOne({ _id: oid }, { $set: { cashBalance: cash, positions, updatedAt: now } });
        } else if (approval.side === "SELL") {
          const idx = positions.findIndex((p) => p.symbol === approval.symbol);
          if (idx >= 0) {
            const old = positions[idx];
            const sellQty = Math.min(qty, old.quantity);
            cash += sellQty * price;
            if (sellQty >= old.quantity) positions.splice(idx, 1);
            else positions[idx] = { ...old, quantity: old.quantity - sellQty, currentPrice: price };
            await agentsCol.updateOne({ _id: oid }, { $set: { cashBalance: cash, positions, updatedAt: now } });
          }
        }

        // Also execute on PaperBull order engine
        try {
          const cleanSym = String(approval.symbol).toUpperCase().replace(/\.(NS|BO)$/i, "");
          const pbPort = process.env.PORT || 4000;
          const pbPath = approval.side === "BUY" ? "/api/orderExecution/buy" : "/api/sellStock/sell";
          await fetch(`http://127.0.0.1:${pbPort}${pbPath}`, {
            method: "POST",
            headers: {
              "x-user-uid": req.user.uid,
              "x-bypass-auth": "true",
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              symbol: cleanSym,
              quantity: qty,
              product_type: "Delivery",
              sl_enabled: false,
              category: "AEGIS",
            }),
          });
        } catch (pbErr) {
          console.error("[Agents] PaperBull approved order error:", pbErr.message);
        }
      }
    }

    await db.collection("agent_activity_log").insertOne({
      agentId: oid.toString(),
      userId: req.user.uid,
      timestamp: now,
      phase: decision === "approve" ? "execution" : "validation",
      description:
        decision === "approve"
          ? `User approved ${approval.side} ${approval.quantity} ${approval.symbol} @ ₹${approval.price}. Simulated order executed.`
          : `User rejected proposed ${approval.side} ${approval.quantity} ${approval.symbol}.`,
      details: { approvalId: approval._id.toString(), decision },
    });

    res.json({ success: true, status: newStatus });
  } catch (err) {
    console.error("[Agents] Approve error:", err);
    res.status(500).json({ success: false, message: "Failed to process approval." });
  }
});

// Delete agent
router.delete("/:id", requireAuth, async (req, res) => {
  try {
    const oid = toObjectId(req.params.id);
    if (!oid) return res.status(400).json({ success: false, message: "Invalid agent ID." });

    const db = getDb();
    const resDel = await db.collection("aegis_agents").deleteOne({ _id: oid, userId: req.user.uid });
    if (resDel.deletedCount === 0) {
      return res.status(404).json({ success: false, message: "Agent not found." });
    }

    const idStr = oid.toString();
    await Promise.all([
      db.collection("agent_activity_log").deleteMany({ agentId: idStr }),
      db.collection("agent_memory").deleteMany({ agentId: idStr }),
      db.collection("agent_pending_approvals").deleteMany({ agentId: idStr }),
    ]);

    res.json({ success: true, message: "Agent deleted." });
  } catch (err) {
    console.error("[Agents] Delete error:", err);
    res.status(500).json({ success: false, message: "Failed to delete agent." });
  }
});

export default router;
