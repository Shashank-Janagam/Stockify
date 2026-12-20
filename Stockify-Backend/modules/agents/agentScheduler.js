import { dailyRisk, reconcile } from "./agentOrders.js";
import { getDb } from "../../db/mongo.js";
import { upstoxFeedService } from "../websocket/upstoxFeed.service.js";
import { UNIVERSE_STOCKS, resolveUniverseSymbols } from "./universes.js";

const AEGIS_URL = process.env.AEGIS_URL || "http://127.0.0.1:5050";
const FEED_API_URL = process.env.FEED_API_URL || "http://127.0.0.1:4141";
const CACHE_REFRESH_MS = 2000;
const AGENT_COOLDOWN_MS = 2000;

let cachedRunningAgents = [];
const inFlightAgents = new Set();
const lastRunAt = new Map();
const subscribedSymbols = new Set();
const agentUniverseCache = new Map();

function getUniverseSymbols(agent) {
  const id = agent._id.toString();
  if (agentUniverseCache.has(id)) return agentUniverseCache.get(id);
  const key = String(agent.marketUniverse || "NIFTY 50").toUpperCase();
  const base = UNIVERSE_STOCKS[key] || UNIVERSE_STOCKS["NIFTY 50"];
  const set = new Set(base.map((s) => s.replace(/\.(NS|BO)$/i, "").toUpperCase()));
  for (const p of agent.positions || []) {
    if (p?.symbol) {
      set.add(String(p.symbol).replace(/\.(NS|BO)$/i, "").toUpperCase());
    }
  }
  return set;
}

async function triggerAgentNow(doc) {
  const id = doc._id.toString();
  if (inFlightAgents.size >= 8) return;
  const now = Date.now();
  if (inFlightAgents.has(id)) return;
  if (now - (lastRunAt.get(id) || 0) < AGENT_COOLDOWN_MS) return;

  inFlightAgents.add(id);
  try {
    const db = getDb();
    // Re-read latest doc so we don't act on stale positions/status
    const fresh = await db.collection("aegis_agents").findOne({ _id: doc._id, status: "running" });
    if (!fresh || fresh.pendingOrder) return;

    const memories = await db
      .collection("agent_memory")
      .find({ agentId: id })
      .sort({ createdAt: -1 })
      .limit(6)
      .toArray();

    const response = await fetch(`${AEGIS_URL}/agents/run-cycle`, {
      method: "POST",
      signal: AbortSignal.timeout(60000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        agent: {
          id,
          ...await dailyRisk(db, fresh),
          userId: fresh.userId,
          name: fresh.name,
          agentType: fresh.agentType,
          status: fresh.status,
          virtualCapital: fresh.virtualCapital,
          cashBalance: fresh.cashBalance ?? fresh.virtualCapital,
          objective: fresh.objective,
          riskTolerance: fresh.riskTolerance,
          marketUniverse: fresh.marketUniverse,
          dailyLossLimitPct: fresh.dailyLossLimitPct,
          maxOpenPositions: fresh.maxOpenPositions,
          autonomyLevel: fresh.autonomyLevel,
          positions: fresh.positions || [],
        },
        memories: memories.map((m) => ({
          type: m.memoryType,
          content: m.content,
          createdAt: m.createdAt,
        })),
        uid: fresh.userId,
      }),
    });
    if (!response.ok) throw Error("Cycle HTTP " + response.status);
    lastRunAt.set(id, Date.now());
  } catch (err) {
    lastRunAt.set(id, Date.now() + 8000);
    console.error(`[AgentScheduler] Immediate cycle failed for ${doc.name}:`, err.message);
  } finally {
    inFlightAgents.delete(id);
  }
}

async function refreshRunningAgents() {
  try {
    const db = getDb();
    const pending = await db.collection("aegis_agents").find({"pendingOrder.key": {$exists:true}}).toArray();
    await Promise.all(pending.map(a => reconcile(db, a).catch(e => console.error("Reconciliation failed", e.message))));
    const running = await db.collection("aegis_agents").find({ status: "running" }).toArray();
    cachedRunningAgents = running;

    // Ensure UpstoxFeedService is subscribed to all symbols watched/held by running agents
    const needed = [];
    for (const ag of running) {
      const resolved = await resolveUniverseSymbols(ag);
      const cleanSet = new Set(resolved.map((s) => s.replace(/\.(NS|BO)$/i, "").toUpperCase()));
      agentUniverseCache.set(ag._id.toString(), cleanSet);
      for (const sym of cleanSet) {
        if (!subscribedSymbols.has(sym)) {
          subscribedSymbols.add(sym);
          needed.push(sym);
        }
      }
    }
    if (needed.length > 0) {
      upstoxFeedService.subscribe(needed);
    }

    // Fallback check via HTTP snapshot in case Redis pub/sub dropped
    for (const ag of running) {
      const id = ag._id.toString();
      if (inFlightAgents.has(id) || Date.now() - (lastRunAt.get(id) || 0) < AGENT_COOLDOWN_MS) continue;
      const positions = ag.positions || [];
      if (positions.length === 0) continue;
      const lossLimit = Number(ag.dailyLossLimitPct || 2.0);
      const isAggressive = String(ag.riskTolerance || "moderate").toLowerCase() === "aggressive";
      const takeProfit = isAggressive ? 0.8 : 1.5;

      for (const pos of positions) {
        const clean = String(pos.symbol || "").replace(/\.(NS|BO)$/i, "").toUpperCase();
        const avgP = Number(pos.avgPrice || 0);
        if (!clean || avgP <= 0) continue;
        let curP = Number(upstoxFeedService.getTick(clean)?.ltp || 0);
        if (!curP) {
          try {
            const r = await fetch(`${FEED_API_URL}/api/snapshot/${encodeURIComponent(clean)}`, {signal:AbortSignal.timeout(2000)});
            if (r.ok) curP = Number((await r.json()).ltp || 0);
          } catch { /* ignore */ }
        }
        if (curP > 0) {
          const movePct = ((curP - avgP) / avgP) * 100;
          if (movePct <= -lossLimit || movePct >= takeProfit) {
            triggerAgentNow(ag);
            break;
          }
        }
      }
    }
  } catch { /* ignore during startup */ }
}

/**
 * Event-driven immediate autonomous agent reactor:
 * Fires instantly on live ticks when Stop-Loss, Take-Profit, or Aggressive entry thresholds are crossed.
 */
export function initAgentScheduler() {
  refreshRunningAgents();
  setInterval(refreshRunningAgents, CACHE_REFRESH_MS);

  upstoxFeedService.onTick((tick) => {
    if (!tick || !tick.symbol || !tick.ltp || cachedRunningAgents.length === 0) return;
    const cleanSym = String(tick.symbol).replace(/\.(NS|BO)$/i, "").toUpperCase();
    const curPrice = Number(tick.ltp);
    const tickPct = Number(tick.percent || 0);

    for (const ag of cachedRunningAgents) {
      const id = ag._id.toString();
      if (inFlightAgents.has(id)) continue;
      if (Date.now() - (lastRunAt.get(id) || 0) < AGENT_COOLDOWN_MS) continue;

      const universe = getUniverseSymbols(ag);
      if (!universe.has(cleanSym)) continue;

      const positions = ag.positions || [];
      const lossLimit = Number(ag.dailyLossLimitPct || 2.0);
      const isAggressive = String(ag.riskTolerance || "moderate").toLowerCase() === "aggressive";
      const takeProfit = isAggressive ? 0.8 : 1.5;

      // Check immediate exit triggers on held position
      const held = positions.find(
        (p) => String(p.symbol || "").replace(/\.(NS|BO)$/i, "").toUpperCase() === cleanSym
      );
      if (held) {
        const avgP = Number(held.avgPrice || 0);
        if (avgP > 0) {
          const movePct = ((curPrice - avgP) / avgP) * 100;
          if (movePct <= -lossLimit || movePct >= takeProfit) {
            triggerAgentNow(ag);
            continue;
          }
        }
      } else if (
        ag.autonomyLevel === "autonomous" &&
        (positions.length === 0 || (isAggressive && positions.length < Number(ag.maxOpenPositions || 5) && Math.abs(tickPct) >= 0.8))
      ) {
        triggerAgentNow(ag);
      }
    }
  });

  console.log("✅ AEGIS Immediate Tick-Driven Agent Scheduler initialized");
}
