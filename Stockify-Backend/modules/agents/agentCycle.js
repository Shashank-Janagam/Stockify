import { approvalFilter, entryBlock, entryEvidence, policyOf } from "./agentPolicy.js";
import { markPortfolio, simulate } from "./agentSimulation.js";
import { availableWallet } from "./agentBudget.js";
import { marketOpen } from "./agentPolicy.js";
import { loadLinkedStrategy, linkedSignals, signalAllows, isProtectiveExit } from "./linkedStrategy.js";
import { randomUUID } from "node:crypto";
import { dailyRisk, submitAgentOrder } from "./agentOrders.js";
import { book, clean, minute, usable } from "./agentMarket.js";
import { upstoxFeedService as feed } from "../websocket/upstoxFeed.service.js";
import { resolveUniverseSymbols } from "./universes.js";
import { notifyAgentEvent } from "./agentNotifications.js";

const url = process.env.AEGIS_PYTHON_URL || process.env.AEGIS_URL || "http://127.0.0.1:5050";

export async function recordDecision(db, agent, action, reason, phase = "evaluation", details = {}) {
  const now = new Date(Date.now());
  await db
    .collection("aegis_agents")
    .updateOne(
      { _id: agent._id, updatedAt: agent.updatedAt },
      { $set: { lastRunAt: now, lastDecision: action, lastReason: reason } },
    );
  await db.collection("agent_activity_log").insertOne({
    agentId: String(agent._id),
    userId: agent.userId,
    timestamp: now,
    phase,
    description: reason,
    details: { ...details, action },
  });
}

export async function runCycle(db, doc, scheduled = false, universe = null) {
  if (!marketOpen()) return { orderRequest: null, reason: "Market closed" };
  const agents = db.collection("aegis_agents");
  const id = String(doc._id);
  const token = randomUUID();
  const cutoff = minute();
  const now = new Date(Date.now());
  const filter = {
    _id: doc._id,
    userId: doc.userId,
    updatedAt: doc.updatedAt,
    pendingOrder: null,
    status: scheduled ? "running" : { $in: ["running", "monitoring"] },
    $or: [{ cycleUntil: null }, { cycleUntil: { $lte: now } }],
  };
  if (scheduled) filter.lastCycleMinute = { $ne: cutoff };
  const claim = await agents.updateOne(filter, {
    $set: { cycleToken: token, cycleUntil: new Date(+now + 55000), lastCycleMinute: cutoff },
  });
  if (!claim.modifiedCount) return null;
  const trace = { scheduled, cutoff, version: doc.policyVersion || 0 };
  try {
    const shadow = doc.autonomyLevel === "shadow";
    if (shadow) {
      const latest = await agents.findOne({ _id: doc._id, cycleToken: token, updatedAt: doc.updatedAt, status: doc.status });
      if (!latest) return null;
      doc = latest;
    }

    const symbols = universe || (await resolveUniverseSymbols(doc));
    const inputs = book.snapshot(symbols, cutoff);
    const intervalMinutes = Math.max(1, Math.min(60, Number(doc.intervalMinutes) || 1));
    const linked = doc.strategyId ? await loadLinkedStrategy(db, doc.userId, doc.strategyId, intervalMinutes) : null;
    const strategySignals = linked ? await linkedSignals(linked, inputs.candles, intervalMinutes) : null;
    inputs.closedOnly = scheduled;
    if (!scheduled) {
      // Explicit Run now may use a current quote, with indicators from closed candles only.
      inputs.quotes = symbols
        .map((s) => feed.getTick(s))
        .filter((q) => usable(q))
        .map((q) => ({
          symbol: clean(q.symbol) + ".NS",
          price: Number(q.ltp),
          timestamp: q.timestamp,
          changePct: Number(q.percent || 0),
        }));
    }
    if (!inputs.quotes.length) {
      await recordDecision(
        db,
        doc,
        "HOLD",
        symbols.length ? "Waiting for fresh market data." : "No eligible holdings.",
      );
      return { orderRequest: null };
    }
    if (
      doc.autonomyLevel === "user_approval" &&
      (await db
        .collection("agent_pending_approvals")
        .findOne({ ...approvalFilter(doc), status: { $in: ["pending", "processing"] } }))
    ) {
      await recordDecision(db, doc, "WAIT", "Awaiting approval of the previous recommendation.");
      return { orderRequest: null };
    }
    const portfolio = shadow ? markPortfolio(doc, doc.shadow, inputs.quotes, +now) : null;
    if (shadow) doc = { ...doc, lastFillAt: null, lossStreak: 0, lossDay: null, ...portfolio };
    const memories = await db
      .collection("agent_memory")
      .find({ agentId: id, shadow: shadow ? true : { $ne: true } })
      .sort({ createdAt: -1 })
      .limit(6)
      .toArray();
    const {
      userId,
      name,
      agentType,
      status,
      virtualCapital,
      cashBalance,
      objective,
      riskTolerance,
      marketUniverse,
      dailyLossLimitPct,
      maxOpenPositions,
      autonomyLevel,
      positions,
    } = doc;
    const walletAvailable = shadow ? portfolio.cashBalance : await availableWallet(userId);
    const risk = shadow ? { dailyPnl: portfolio.missing.length ? null : portfolio.dailyPnl } : await dailyRisk(db, doc);
    if (!shadow && Number.isFinite(risk.dailyPnl) && doc.virtualCapital > 0) {
      const tick = feed.getTick("^NSEI");
      const sample = {
        dailyPnl: risk.dailyPnl,
        at: new Date(),
        benchmark: usable(tick) ? Number(tick.ltp) : null,
      };
      // Compare both series from the same observation, avoiding cash-flow jumps on budget edits.
      const previous = doc.performance;
      const start =
        previous?.day === new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" })
          ? previous
          : null;
      const peak = Math.max(start?.peak ?? 0, risk.dailyPnl);
      const performance = {
        ...sample,
        day: new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }),
        peak,
        drawdown: Math.max(start?.drawdown || 0, peak - risk.dailyPnl),
        base: start?.base || (sample.benchmark ? { ...sample, capital: doc.virtualCapital } : null),
      };
      await agents.updateOne(
        { _id: doc._id, cycleToken: token, updatedAt: doc.updatedAt },
        { $set: { performance } },
      );
    }
    const blocked = entryBlock(doc) || (walletAvailable <= 0
      ? "No available wallet funds."
      : (cashBalance ?? virtualCapital) <= 0
        ? "Agent budget used."
        : !Number.isFinite(risk.dailyPnl)
          ? "Daily P&L unavailable."
          : risk.dailyPnl <= (-virtualCapital * dailyLossLimitPct) / 100
            ? "Daily loss limit reached." : "");
    Object.assign(trace, {
      wallet: walletAvailable,
      cash: cashBalance ?? virtualCapital,
      ...risk,
      scanned: inputs.quotes.length,
    });
    if (!shadow && !positions?.length && blocked) {
      await recordDecision(db, doc, "BLOCKED", blocked, "evaluation", trace);
      return { orderRequest: null };
    }
    const response = await fetch(url + "/agents/run-cycle", {
      method: "POST",
      signal: AbortSignal.timeout(40000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        agent: {
          ...policyOf(doc),
          entryBlocked: blocked,
          id,
          userId,
          name,
          agentType,
          status,
          virtualCapital,
          cashBalance: cashBalance ?? virtualCapital,
          objective,
          riskTolerance,
          marketUniverse,
          dailyLossLimitPct,
          maxOpenPositions,
          autonomyLevel: shadow ? "autonomous" : autonomyLevel,
          positions: positions || [],
          ...inputs,
          strategySignals,
          strategyName: linked?.name,
          walletAvailable,
          ...risk,
        },
        uid: userId,
        memories: memories.map((m) => ({ type: m.memoryType, content: m.content, createdAt: m.createdAt })),
      }),
    });
    if (!response.ok) throw Error("AEGIS HTTP " + response.status);
    const data = await response.json();
    const { logs = [], memory, orderRequest, pendingApproval, decision, validationReason } = data;
    if (!decision || !Array.isArray(logs)) throw Error("Incomplete AEGIS response");
    const current = await agents.findOne({
      _id: doc._id,
      cycleToken: token,
      updatedAt: doc.updatedAt,
      status,
      pendingOrder: null,
      cycleUntil: { $gt: new Date() },
    });
    if (!current) return null;
    if (logs.length)
      await db.collection("agent_activity_log").insertMany(
        logs.map((l) => ({
          agentId: id,
          userId,
          timestamp: new Date(l.timestamp),
          phase: l.phase,
          description: l.description,
          details: l.details,
        })),
      );
    if (memory?.content)
      await db
        .collection("agent_memory")
        .insertOne({ agentId: id, userId, ...memory, shadow, createdAt: new Date() });
    const order = orderRequest || pendingApproval;
    const plan = order || logs.find((l) => l.phase === "planning" && l.details?.quantity)?.details;
    if (linked && order && !isProtectiveExit(order) && !signalAllows(strategySignals, order)) {
      await recordDecision(db, doc, "BLOCKED", "Linked strategy has no valid " + order.side + " signal for " + order.symbol + ".", "evaluation", { strategyId: doc.strategyId });
      return { orderRequest: null };
    }
    if (
      order &&
      (!inputs.quotes.some((q) => clean(q.symbol) === clean(order.symbol)) ||
        (scheduled && minute() !== cutoff))
    )
      throw Error("Decision expired or outside agent universe");
    Object.assign(trace, {
      symbol: plan?.symbol || decision.symbol,
      indicators: data.indicators,
      sizing: data.sizing,
      validation: validationReason,
      quantity: plan?.quantity,
      price: plan?.price ?? inputs.quotes.find(q => clean(q.symbol) === clean(plan?.symbol))?.price,
      proposal: plan?.side || decision.action,
      shadow,
      marks: inputs.quotes.map(({symbol,price}) => ({symbol,price})),
      evidence: plan?.evidence,
      filter: doc.entryFilter,
      threshold: doc.rsiLevel,
      required: doc.confirmationBars,
    });
    if (
      order?.side === "BUY" &&
      doc.marketUniverse &&
      !(await resolveUniverseSymbols(doc, false)).includes(clean(order.symbol) + ".NS")
    ) {
      await recordDecision(db, doc, "BLOCKED", "Stock outside entry universe.", "evaluation", trace);
      return { orderRequest: null };
    }
    if (order?.side === "BUY" && (blocked || !entryEvidence(doc, order.evidence))) {
      await recordDecision(db, doc, "BLOCKED", blocked || "Entry filter not satisfied.", "evaluation", trace);
      return { orderRequest: null };
    }
    let action = decision.error ? "ERROR" : decision.action;
    let reason = decision.rationale || "No order planned.";
    if (order && validationReason !== "passed") throw Error("Missing risk validation.");
    if (shadow) {
      const failure = validationReason === "passed" && plan && status === "running"
        ? simulate(doc, portfolio, plan, inputs.quotes, +now)
        : validationReason && !["passed","no_order"].includes(validationReason) ? validationReason : null;
      const filled = portfolio.count > (current.shadow?.count || 0);
      const saved = await agents.updateOne(
        { _id: doc._id, cycleToken: token, updatedAt: doc.updatedAt, autonomyLevel: "shadow", cycleUntil: { $gt: new Date() } },
        { $set: { shadow: portfolio } },
      );
      if (!saved.matchedCount) return null;
      const trade = portfolio.trades[0];
      await recordDecision(db, doc, failure ? "BLOCKED" : filled ? "SIMULATED" : decision.error ? "ERROR" : "HOLD",
        failure || (filled ? "Simulated " + trade.side + " " + trade.quantity + " " + trade.symbol + ". " : "") + reason,
        "evaluation", trace);
      return { decision, orderRequest: null };
    }
    if (orderRequest) {
      await submitAgentOrder(db, current, orderRequest, "autonomous");
      reason = "Submitted " + orderRequest.symbol + ". " + reason;
    } else if (pendingApproval && autonomyLevel === "user_approval" && status === "running") {
      const approvals = db.collection("agent_pending_approvals");
      const { insertedId } = await approvals.insertOne({
        ...pendingApproval,
        agentId: id,
        agentName: name,
        userId,
        status: "pending",
        createdAt: new Date(),
        policyVersion: doc.policyVersion || 0,
        expiresAt: new Date(Date.now() + 60000),
      });
      if (
        !(await agents.findOne({
          _id: doc._id,
          updatedAt: doc.updatedAt,
          status: "running",
          pendingOrder: null,
        }))
      ) {
        await approvals.updateOne({ _id: insertedId, status: "pending" }, { $set: { status: "cancelled" } });
        return null;
      }
      action = "APPROVAL";
      reason = "Awaiting approval. " + reason;
      await notifyAgentEvent({
        userId,
        agentId: id,
        agentName: name,
        eventType: "AGENT_APPROVAL_REQUIRED",
        title: `${name || "AEGIS Agent"}: Approval Needed`,
        message:
          `${pendingApproval.side || "TRADE"} ${pendingApproval.quantity || ""} ${pendingApproval.symbol || ""} — ${decision.rationale || "Review recommendation."}`.trim(),
        symbol: pendingApproval.symbol,
        side: pendingApproval.side,
        quantity: pendingApproval.quantity,
        status: "PENDING_APPROVAL",
      });
    } else if (validationReason && !["passed", "no_order"].includes(validationReason)) {
      action = "BLOCKED";
      reason = validationReason;
    } else if (decision.action !== "HOLD") {
      action = validationReason === "passed" ? "RESEARCH" : "SKIPPED";
      reason =
        logs.find((l) => l.phase === (action === "RESEARCH" ? "execution" : "planning"))?.description ||
        reason;
    }
    if (blocked && !order && !decision.error) {
      action = "BLOCKED";
      reason = blocked + " " + reason;
    }
    await recordDecision(db, doc, action, reason, "evaluation", trace);
    return data;
  } catch (err) {
    const reason =
      err.name === "TimeoutError"
        ? "AEGIS cycle timed out"
        : err.message === "fetch failed"
          ? "Service connection failed. Check AEGIS and the paper order service."
          : err.name === "Error"
            ? err.message
            : "Cycle failed (" + err.name + ")";
    await recordDecision(db, doc, "ERROR", reason, "evaluation", trace);
    throw err;
  } finally {
    await agents.updateOne(
      { _id: doc._id, cycleToken: token },
      { $unset: { cycleUntil: "", cycleToken: "" } },
    );
  }
}
