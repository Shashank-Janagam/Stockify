import { replay } from "./agentSimulation.js";
import { availableWallet } from "./agentBudget.js";
import { loadLinkedStrategy, verifyLinkedStrategy } from "./linkedStrategy.js";
import {
  policyOf,
  policyChange,
  validatePolicy,
  parseCommand,
  statuses,
  approvalFilter,
  entryBlock,
  marketOpen,
} from "./agentPolicy.js";
import { executionIssue } from "./executionHealth.js";
import { runCycle } from "./agentCycle.js";
import { book } from "./agentMarket.js";
import { submitAgentOrder, reconcile } from "./agentOrders.js";
import express from "express";
import { ObjectId } from "mongodb";
import { getDb } from "../../db/mongo.js";
import requireAuth from "../../Middleware/requireAuth.js";
import { upstoxFeedService } from "../websocket/upstoxFeed.service.js";
import { resolveUniverseSymbols } from "./universes.js";

const router = express.Router();
const MONITOR_URL = process.env.MONITOR_URL || "http://127.0.0.1:8001";
const FEED_API_URL = process.env.FEED_API_URL || "http://127.0.0.1:4141";

function toObjectId(id) {
  try {
    return new ObjectId(id);
  } catch {
    return null;
  }
}

async function getLiveTickPrice(symbol) {
  const clean = String(symbol || "")
    .replace(/\.(NS|BO)$/i, "")
    .toUpperCase();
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
    const r = await fetch(`${FEED_API_URL}/api/snapshot/${encodeURIComponent(clean)}`, {
      signal: AbortSignal.timeout(1500),
    });
    if (r.ok) {
      const d = await r.json();
      const p = Number(d.ltp || d.price || 0);
      if (p > 0) return { symbol: clean, price: p, percent: Number(d.percent || 0) };
    }
  } catch {
    /* ignore */
  }
  return null;
}

async function enrichAgentDocWithLivePrices(doc) {
  if (!doc || !Array.isArray(doc.positions) || doc.positions.length === 0) return doc;
  const updatedPositions = await Promise.all(
    doc.positions.map(async (p) => {
      const tick = await getLiveTickPrice(p.symbol);
      return tick ? { ...p, currentPrice: tick.price } : p;
    }),
  );
  return { ...doc, positions: updatedPositions };
}

function serializeAgent(doc, pendingCount = 0) {
  const virtualCapital = Number(doc.virtualCapital || 100000);
  const cashBalance = Number(doc.cashBalance ?? virtualCapital);
  const positions = Array.isArray(doc.positions) ? doc.positions : [];
  const investedValue = positions.reduce(
    (sum, p) => sum + Number(p.quantity || 0) * Number(p.currentPrice || p.avgPrice || 0),
    0,
  );
  const totalValue = cashBalance + investedValue;
  const pnl = totalValue - virtualCapital;
  const pnlPercent = virtualCapital > 0 ? (pnl / virtualCapital) * 100 : 0;

  return {
    ...policyOf(doc),
    policyVersion: doc.policyVersion || 0,
    runOverride: !!doc.savedPolicy,
    entriesPaused: !!doc.entriesPaused,
    entryBlock: entryBlock(doc),
    pendingOrder: !!doc.pendingOrder,
    realizedPnl: doc.realizedPnl || 0,
    closedSells: doc.closedSells || 0,
    winningSells: doc.winningSells || 0,
    performance: doc.performance,
    id: doc._id.toString(),
    userId: doc.userId,
    name: doc.name,
    agentType: doc.agentType,
    status: doc.status,
    marketState: doc.status === "running" ? marketOpen() ? "active" : "sleeping" : doc.status,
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
    executionIssue: doc.autonomyLevel === "research_only" ? null : executionIssue(),
    lastDecision: doc.lastDecision === "APPROVAL" && !pendingCount ? "WAIT" : doc.lastDecision,
    lastReason:
      doc.lastDecision === "APPROVAL" && !pendingCount
        ? "Approval closed. Waiting for the next check."
        : doc.lastReason,
    lastOrderStatus: doc.pendingOrder ? "Awaiting order confirmation" : doc.lastOrderStatus,
    evaluating: doc.status === "running" && doc.cycleUntil > new Date(),
    nextRunAt:
      doc.status === "running" &&
      marketOpen() &&
      !pendingCount &&
      !doc.pendingOrder &&
      !(doc.autonomyLevel === "autonomous" && executionIssue())
        ? new Date(
            Math.max(
              (Math.floor(Date.now() / 60000) + 1) * 60000,
              ((doc.lastCycleMinute || 0) + 60 * (doc.intervalMinutes || 1)) * 1000,
            ),
          )
        : null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

// Create a new autonomous agent
router.post("/", requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const agentsCol = db.collection("aegis_agents");
    const logCol = db.collection("agent_activity_log");

    const { status = "running", ...fields } = req.body || {};
    if (!statuses.includes(status))
      return res.status(400).json({ success: false, message: "Invalid status." });
    let policy;
    try {
      policy = validatePolicy(policyOf({ name: "", riskTolerance: fields.riskTolerance }), fields);
      if (!policy.name) throw Error("Name is required.");
      if (policy.strategyId) await loadLinkedStrategy(db, req.user.uid, policy.strategyId, policy.intervalMinutes);
    } catch (err) {
      return res.status(400).json({ success: false, message: err.message });
    }
    const { name, agentType: cleanType, virtualCapital: capital, marketUniverse, autonomyLevel } = policy;
    const existing = await agentsCol.findOne({
      userId: req.user.uid,
      name: { $regex: "^" + name.replace(/[.*+?^\x24{}()|[\]\\]/g, "\\$&") + "$", $options: "i" },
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
      ...policy,
      status,
      cashBalance: capital,
      policyVersion: 1,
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
      description: `Agent "${doc.name}" initialized (${cleanType.replace("_", " ")}, ₹${capital.toLocaleString("en-IN")} trading budget, ${autonomyLevel.replace("_", " ")}).`,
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
  } catch (err) {
    console.error("[Agents] Create error:", err);
    res.status(500).json({ success: false, message: "Failed to create agent." });
  }
});

// Verify whether a saved Studio strategy can be linked at the agent's interval
router.get("/verify-strategy", requireAuth, async (req, res) => {
  try {
    const { strategyId, intervalMinutes } = req.query;
    if (!strategyId || !ObjectId.isValid(String(strategyId))) {
      return res.status(400).json({ success: false, message: "Invalid strategy ID." });
    }
    const db = getDb();
    const strategy = await db
      .collection("paperbull_strategies")
      .findOne({ _id: new ObjectId(String(strategyId)), userId: req.user.uid });
    if (!strategy) {
      return res.status(404).json({ success: false, message: "Saved strategy not found." });
    }
    const result = verifyLinkedStrategy(strategy, Number(intervalMinutes) || 1);
    return res.json({ success: true, ...result });
  } catch (err) {
    console.error("[Agents] verify-strategy error:", err);
    return res.status(500).json({ success: false, message: "Failed to verify strategy." });
  }
});

// List all agents for the user
router.get("/", requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const agents = await db
      .collection("aegis_agents")
      .find({ userId: req.user.uid }, { projection: { policyHistory: 0 } })
      .sort({ createdAt: -1 })
      .toArray();

    const approvalCounts = await db
      .collection("agent_pending_approvals")
      .aggregate([
        { $match: { userId: req.user.uid, status: "pending", expiresAt: { $gt: new Date() } } },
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
    const agentId = toObjectId(req.params.id);
    if (
      !agentId ||
      !(await getDb()
        .collection("aegis_agents")
        .findOne({ _id: agentId, userId: req.user.uid }, { projection: { _id: 1 } }))
    )
      return res.status(404).json({ success: false, message: "Agent not found." });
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
        signal: AbortSignal.timeout(7500),
        body: JSON.stringify({ symbols: [cleanSym], candles: book.snapshot([cleanSym]).candles }),
      });
      if (mRes.ok) {
        const mData = await mRes.json();
        indicators = mData?.results?.[cleanSym] || null;
      }
    } catch {
      /* Monitor offline */
    }

    if (!indicators) {
      const tick = await getLiveTickPrice(cleanSym);
      return res.json({
        success: true,
        indicators: {
          symbol: cleanSym,
          price: tick?.price ?? null,
          changePct: tick?.percent ?? 0,
          signal: "UNAVAILABLE",
          source: "awaiting_closed_history",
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
        .find({ ...approvalFilter(doc), status: "pending" })
        .sort({ createdAt: -1 })
        .toArray(),
    ]);

    const watchedSymbols = await resolveUniverseSymbols(doc);
    let monitors = [];
    try {
      const mRes = await fetch(`${MONITOR_URL}/api/watchers/`, { signal: AbortSignal.timeout(2000) });
      if (mRes.ok) {
        const mData = await mRes.json();
        const allW = Array.isArray(mData) ? mData : mData.watchers || [];
        const universeSet = new Set(watchedSymbols.map((s) => s.replace(/\.(NS|BO)$/i, "")));
        monitors = allW
          .filter(
            (w) =>
              w.actions?.user_id &&
              String(w.actions.user_id) === String(req.user.uid) &&
              universeSet.has(String(w.symbol || "").toUpperCase()),
          )
          .map(({ symbol, name, last_price, triggered, watcher_id }) => ({
            symbol,
            name,
            last_price,
            triggered,
            watcher_id,
          }))
          .slice(0, 20);
      }
    } catch {
      /* monitor service optional */
    }

    const enrichedDoc = await enrichAgentDocWithLivePrices(doc);
    const liveQuotes = watchedSymbols
      .map((symbol) => {
        const tick = upstoxFeedService.getTick(symbol);
        return tick && { symbol: symbol.replace(/\.NS$/, ""), price: tick.ltp, percent: tick.percent };
      })
      .filter(Boolean);

    res.json({
      success: true,
      agent: {
        ...serializeAgent(enrichedDoc, approvals.length),
        history: doc.policyHistory || [],
        shadow: doc.shadow || null,
        walletAvailable: await availableWallet(req.user.uid).catch(() => null),
      },
      decisions: await db
        .collection("agent_activity_log")
        .find({
          agentId: String(oid),
          userId: req.user.uid,
          "details.action": { $exists: true },
          phase: { $in: ["evaluation", "execution"] },
        })
        .sort({ timestamp: -1 })
        .limit(30)
        .toArray(),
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
      db
        .collection("agent_memory")
        .find({ agentId: doc._id.toString() })
        .sort({ createdAt: -1 })
        .limit(10)
        .toArray(),
      db.collection("agent_activity_log").countDocuments({ agentId: doc._id.toString(), phase: "execution" }),
    ]);

    const serialized = serializeAgent(doc);
    const unrealizedPnl = (doc.positions || []).reduce(
      (sum, p) => sum + (Number(p.currentPrice || p.avgPrice) - Number(p.avgPrice)) * Number(p.quantity || 0),
      0,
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

// All edits use the same owner, revision and pending-order checks.
async function change(db, doc, patch, scope, status, entriesPaused, emergency = false) {
  if (patch.strategyId) await loadLinkedStrategy(db, doc.userId, patch.strategyId, patch.intervalMinutes ?? doc.intervalMinutes);
  const update = policyChange(doc, patch, scope, status);
  if (entriesPaused !== undefined) {
    if (doc.status !== "running" || typeof entriesPaused !== "boolean")
      throw Error("Only running agents can pause entries.");
    update.$set.entriesPaused = entriesPaused;
    update.$set.lastDecision = "WAIT";
    update.$set.lastReason = entriesPaused
      ? "New entries paused."
      : "Entries resumed. Waiting for the next check.";
  }
  const filter = { _id: doc._id, userId: doc.userId, updatedAt: doc.updatedAt };
  if (update.$set.positions) filter.positions = doc.positions;
  if (!emergency && status !== "stopped")
    filter.pendingOrder = doc.pendingOrder?.key ? doc.pendingOrder : null;
  const result = await db.collection("aegis_agents").updateOne(filter, update);
  if (!result.modifiedCount) throw Error("Agent changed. Refresh and review again.");
  const version = update.$set.policyVersion;
  await db
    .collection("agent_pending_approvals")
    .updateMany(
      {
        agentId: String(doc._id),
        userId: doc.userId,
        status: "pending",
        $or: [{ policyVersion: { $lt: version } }, { policyVersion: null }],
      },
      { $set: { status: "cancelled", resolvedAt: new Date() } },
    );
  const description =
    status === "stopped"
      ? "Agent stopped. Existing orders and positions remain."
      : status
        ? "Status changed to " + status
        : entriesPaused !== undefined
          ? entriesPaused
            ? "Entries paused."
            : "Entries resumed."
          : "Updated " + (scope === "run" ? "this run" : "defaults") + " · " + Object.keys(patch).join(", ");
  await db
    .collection("agent_activity_log")
    .insertOne({
      agentId: String(doc._id),
      userId: doc.userId,
      timestamp: new Date(),
      phase: "planning",
      description,
      details: { version, scope },
    });
  return { ...doc, ...update.$set };
}

async function owned(req, res, handler) {
  const oid = toObjectId(req.params.id);
  const db = getDb();
  const doc = oid && (await db.collection("aegis_agents").findOne({ _id: oid, userId: req.user.uid }));
  if (!doc) return res.status(404).json({ success: false, message: "Agent not found." });
  try {
    if (req.body?.version != null && req.body.version !== (doc.policyVersion || 0))
      throw Error("Settings changed. Refresh and review again.");
    return await handler(db, doc);
  } catch (e) {
    return res
      .status(409)
      .json({ success: false, message: e.name === "Error" ? e.message : "Agent update failed." });
  }
}

router.post("/:id/replay", requireAuth, (req,res) =>
  owned(req,res,async (db,doc) => {
    const policy = validatePolicy(policyOf(doc), {maxOrderAmount:req.body.maxOrderAmount});
    const rows = await db.collection("agent_activity_log")
      .find({userId:doc.userId, agentId:String(doc._id), phase:"evaluation",
        "details.proposal":{$exists:true}}, {projection:{timestamp:1,details:1}})
      .sort({timestamp:-1,_id:-1}).limit(500).toArray();
    rows.reverse();
    res.json({baseline:replay(policyOf(doc),rows), trial:replay(policy,rows)});
  }),
);

router.patch("/:id", requireAuth, (req, res) =>
  owned(req, res, async (db, doc) => {
    const { scope = "default", status, version, preview, ...patch } = req.body || {};
    if (version == null && !preview) throw Error("Refresh to review the current settings.");
    if (!Object.keys(patch).length && !status) throw Error("No changes.");
    if (preview) return res.json({ success: true, preview: validatePolicy(policyOf(doc), patch) });
    const updated = await change(db, doc, patch, scope, status);
    res.json({ success: true, agent: serializeAgent(updated) });
  }),
);

router.patch("/:id/status", requireAuth, (req, res) =>
  owned(req, res, async (db, doc) => {
    const { status, entriesPaused } = req.body || {};
    if (!statuses.includes(status) && !(status === undefined && typeof entriesPaused === "boolean"))
      throw Error("Invalid status.");
    if (status && entriesPaused !== undefined) throw Error("Use one control at a time.");
    const updated = await change(db, doc, {}, "default", status, entriesPaused);
    res.json({ success: true, agent: serializeAgent(updated) });
  }),
);

router.post("/emergency-stop", requireAuth, async (req, res) => {
  if (req.body?.confirm !== true)
    return res.status(400).json({ success: false, message: "Confirm stopping all agents." });
  const db = getDb(),
    userId = req.user.uid;
  const agents = db.collection("aegis_agents");
  const active = await agents.find({ userId, status: { $ne: "stopped" } }).toArray();
  const results = await Promise.allSettled(
    active.map(async (doc) => {
      for (let i = 0; i < 3; i++) {
        try {
          return await change(db, doc, {}, "default", "stopped", undefined, true);
        } catch (e) {
          doc = await agents.findOne({ _id: doc._id, userId });
          if (!doc || doc.status === "stopped") return;
          if (i === 2) throw e;
        }
      }
    }),
  );
  const failed = results.filter((r) => r.status === "rejected").length;
  res
    .status(failed ? 409 : 200)
    .json({
      success: !failed,
      message: failed
        ? failed + " agents could not be stopped. Check status."
        : "All agents stopped. Existing positions and submitted orders remain.",
    });
});

router.post("/:id/command", requireAuth, (req, res) =>
  owned(req, res, async (db, doc) => {
    const prompt = String(req.body?.prompt || "").trim();
    if (/^(sell|exit|square\s*off|liquidate)\b/i.test(prompt)) {
      const all = /^(sell|exit|square\s*off|liquidate)\s+all(?: positions)?$/i.test(prompt);
      const symbols = prompt
        .toUpperCase()
        .replace(/^(SELL|EXIT|SQUARE\s*OFF|LIQUIDATE)\s+/, "")
        .split(/[,\s]+/)
        .map((s) => s.replace(/\.NS$/, ""));
      const orders = (doc.positions || [])
        .filter((p) => all || symbols.includes(p.symbol.toUpperCase().replace(/\.NS$/, "")))
        .map((p) => ({ side: "SELL", symbol: p.symbol, quantity: p.quantity }));
      if (!orders.length) throw Error("No matching positions.");
      if (!req.body.confirm) return res.json({ success: true, orders, version: doc.policyVersion || 0 });
      if (
        req.body.version !== (doc.policyVersion || 0) ||
        JSON.stringify(req.body.confirm) !== JSON.stringify(orders)
      )
        throw Error("Positions changed. Review the exits again.");
      if (doc.pendingOrder) {
        await reconcile(db, doc);
        throw Error("Order pending or positions changed. Review exits again.");
      }
      if (doc.status !== "running") throw Error("Resume the agent before requesting exits.");
      const [first, ...remaining] = orders;
      await submitAgentOrder(db, doc, first, "manual", remaining);
      return res.json({ success: true, message: "Exit requested. Further exits follow confirmed fills." });
    }
    const patch = parseCommand(prompt);
    res.json({ success: true, preview: validatePolicy(policyOf(doc), patch) });
  }),
);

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

    const cycleData = await runCycle(db, doc);
    if (!cycleData)
      return res.status(409).json({ success: false, message: "Agent unavailable or already evaluating." });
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
      expiresAt: { $gt: new Date() },
    });
    if (!approval) {
      return res.status(404).json({ success: false, message: "Pending approval not found." });
    }

    const now = new Date();
    const newStatus = decision === "approve" ? "approved" : "rejected";
    const approvals = db.collection("agent_pending_approvals");
    const claimed = await approvals.updateOne(
      { _id: appOid, status: "pending" },
      { $set: { status: "processing" } },
    );
    if (!claimed.modifiedCount) return res.status(409).json({ success: false, message: "Already processed" });
    if (decision === "approve") {
      const agent = await db.collection("aegis_agents").findOne({ _id: oid, userId: req.user.uid });
      try {
        await submitAgentOrder(db, agent, approval, "user_approval");
      } catch (err) {
        await approvals.updateOne({ _id: appOid }, { $set: { status: "unconfirmed", reason: err.message } });
        return res.status(409).json({ success: false, message: err.message });
      }
    }
    await approvals.updateOne({ _id: appOid }, { $set: { status: newStatus, resolvedAt: now } });
    await db
      .collection("agent_activity_log")
      .insertOne({
        agentId: String(oid),
        userId: req.user.uid,
        timestamp: new Date(),
        phase: "execution",
        description:
          approval.side +
          " " +
          approval.symbol +
          " " +
          newStatus +
          (decision === "approve" ? " · submitted for execution." : "."),
        details: {
          action: newStatus.toUpperCase(),
          symbol: approval.symbol,
          quantity: approval.quantity,
          price: approval.price,
        },
      });
    await db
      .collection("aegis_agents")
      .updateOne(
        { _id: oid, userId: req.user.uid, policyVersion: approval.policyVersion },
        {
          $set: {
            lastDecision: newStatus.toUpperCase(),
            lastReason: approval.side + " " + approval.symbol + " " + newStatus + ".",
            lastRunAt: new Date(),
          },
        },
      );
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
    const resDel = await db
      .collection("aegis_agents")
      .deleteOne({ _id: oid, userId: req.user.uid, pendingOrder: null, "positions.0": { $exists: false } });
    if (resDel.deletedCount === 0) {
      return res
        .status(409)
        .json({ success: false, message: "Agent missing or has open positions or pending orders." });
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
