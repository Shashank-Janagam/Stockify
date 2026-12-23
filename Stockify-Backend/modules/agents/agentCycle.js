import {availableWallet} from "./agentBudget.js";
import { randomUUID } from "node:crypto";
import { dailyRisk, submitAgentOrder } from "./agentOrders.js";
import { book, clean, minute, usable } from "./agentMarket.js";
import { upstoxFeedService as feed } from "../websocket/upstoxFeed.service.js";
import { resolveUniverseSymbols } from "./universes.js";
import { notifyAgentEvent } from "./agentNotifications.js";

const url = process.env.AEGIS_PYTHON_URL || process.env.AEGIS_URL || "http://127.0.0.1:5050";

export async function recordDecision(db, agent, action, reason, phase = "evaluation") {
  const now = new Date();
  await db.collection("aegis_agents").updateOne({_id:agent._id},
    {$set:{lastRunAt:now, lastDecision:action, lastReason:reason}});
  await db.collection("agent_activity_log").insertOne({
    agentId:String(agent._id), userId:agent.userId, timestamp:now, phase, description:reason, details:{action}
  });
}

export async function runCycle(db, doc, scheduled = false, universe = null) {
  const agents = db.collection("aegis_agents");
  const id = String(doc._id);
  const token = randomUUID();
  const cutoff = minute();
  const now = new Date();
  const filter = {_id:doc._id, userId:doc.userId, updatedAt:doc.updatedAt, pendingOrder:null,
    status:scheduled ? "running" : {$in:["running","monitoring"]},
    $or:[{cycleUntil:null},{cycleUntil:{$lte:now}}]};
  if (scheduled) filter.lastCycleMinute = {$ne:cutoff};
  const claim = await agents.updateOne(filter, {$set:{cycleToken:token, cycleUntil:new Date(+now+55000), lastCycleMinute:cutoff}});
  if (!claim.modifiedCount) return null;
  try {
    const symbols = universe || await resolveUniverseSymbols(doc);
    const inputs = book.snapshot(symbols, cutoff);
    inputs.closedOnly = scheduled;
    if (!scheduled) {
      // Explicit Run now may use a current quote, with indicators from closed candles only.
      inputs.quotes = symbols.map(s => feed.getTick(s)).filter(q => usable(q)).map(q => ({
        symbol:clean(q.symbol)+".NS", price:Number(q.ltp), timestamp:q.timestamp, changePct:Number(q.percent||0)
      }));
    }
    if (!inputs.quotes.length) {
      await recordDecision(db, doc, "HOLD", symbols.length ? "Waiting for fresh market data." : "No eligible holdings.");
      return {orderRequest:null};
    }
    if (doc.autonomyLevel === "user_approval" &&
        await db.collection("agent_pending_approvals").findOne({agentId:id,status:{$in:["pending","processing"]}})) {
      await recordDecision(db, doc, "WAIT", "Awaiting approval of the previous recommendation.");
      return {orderRequest:null};
    }
    const memories = await db.collection("agent_memory").find({agentId:id}).sort({createdAt:-1}).limit(6).toArray();
    const {userId, name, agentType, status, virtualCapital, cashBalance, objective, riskTolerance,
      marketUniverse, dailyLossLimitPct, maxOpenPositions, autonomyLevel, positions} = doc;
    const walletAvailable = await availableWallet(userId);
    const response = await fetch(url + "/agents/run-cycle", {
      method:"POST", signal:AbortSignal.timeout(40000), headers:{"Content-Type":"application/json"},
      body:JSON.stringify({agent:{id,userId,name,agentType,status,virtualCapital,cashBalance:cashBalance ?? virtualCapital,
        objective,riskTolerance,marketUniverse,dailyLossLimitPct,maxOpenPositions,autonomyLevel,positions:positions||[],
        ...inputs,walletAvailable,...await dailyRisk(db,doc)},uid:userId,
        memories:memories.map(m=>({type:m.memoryType,content:m.content,createdAt:m.createdAt}))})
    });
    if (!response.ok) throw Error("AEGIS HTTP " + response.status);
    const data = await response.json();
    const {logs=[],memory,orderRequest,pendingApproval,decision,validationReason} = data;
    if (!decision || !Array.isArray(logs)) throw Error("Incomplete AEGIS response");
    const current = await agents.findOne({_id:doc._id, cycleToken:token, updatedAt:doc.updatedAt,
      status, pendingOrder:null, cycleUntil:{$gt:new Date()}});
    if (!current) return null;
    if (logs.length) await db.collection("agent_activity_log").insertMany(logs.map(l=>({
      agentId:id,userId,timestamp:new Date(l.timestamp),phase:l.phase,description:l.description,details:l.details
    })));
    if (memory?.content) await db.collection("agent_memory").insertOne({agentId:id,userId,...memory,createdAt:new Date()});
    const order = orderRequest || pendingApproval;
    if (order && (!inputs.quotes.some(q=>clean(q.symbol) === clean(order.symbol)) || (scheduled && minute() !== cutoff)))
      throw Error("Decision expired or outside agent universe");
    let action = decision.error ? "ERROR" : decision.action;
    let reason = decision.rationale || "No order planned.";
    if (orderRequest) {
      await submitAgentOrder(db,current,orderRequest,"autonomous");
      reason = "Submitted " + orderRequest.symbol + ". " + reason;
    } else if (pendingApproval && autonomyLevel === "user_approval" && status === "running") {
      await db.collection("agent_pending_approvals").insertOne({...pendingApproval,agentId:id,
        agentName:name,userId,status:"pending",createdAt:new Date()});
      reason = "Awaiting approval. " + reason;
      await notifyAgentEvent({
        userId,
        agentId: id,
        agentName: name,
        eventType: "AGENT_APPROVAL_REQUIRED",
        title: `${name || "AEGIS Agent"}: Approval Needed`,
        message: `${pendingApproval.side || "TRADE"} ${pendingApproval.quantity || ""} ${pendingApproval.symbol || ""} — ${decision.rationale || "Review recommendation."}`.trim(),
        symbol: pendingApproval.symbol,
        side: pendingApproval.side,
        quantity: pendingApproval.quantity,
        status: "PENDING_APPROVAL",
      });
    } else if (validationReason && !["passed","no_order"].includes(validationReason)) {
      action = "BLOCKED";
      reason = validationReason;
    } else if (decision.action !== "HOLD") {
      action = validationReason === "passed" ? "RESEARCH" : "SKIPPED";
      reason = logs.find(l=>l.phase === (action === "RESEARCH" ? "execution" : "planning"))?.description || reason;
    }
    await recordDecision(db,doc,action,reason);
    return data;
  } catch (err) {
    const reason = err.name === "TimeoutError" ? "AEGIS cycle timed out" :
      err.message === "fetch failed" ? "Service connection failed. Check AEGIS and the paper order service." :
      err.name === "Error" ? err.message : "Cycle failed (" + err.name + ")";
    await recordDecision(db,doc,"ERROR",reason);
    throw err;
  } finally {
    await agents.updateOne({_id:doc._id,cycleToken:token},{$unset:{cycleUntil:"",cycleToken:""}});
  }
}
