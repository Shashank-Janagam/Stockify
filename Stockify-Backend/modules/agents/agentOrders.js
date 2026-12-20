import { randomUUID } from "node:crypto";
import { db as sql } from "../../db/sql.js";
import { getCurrentPrice } from "../OrderExecution/marketQuote.js";

const clean = s => String(s).toUpperCase().replace(/\.NS$/, "");
const day = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

export async function dailyRisk(db, agent) {
  const positions = agent.positions || [];
  const prices = await Promise.all(positions.map(p => getCurrentPrice(p.symbol)));
  if (prices.some(q => !(q.pricePerShare > 0))) return { dailyPnl: null };
  const pnl = Number(agent.cashBalance ?? agent.virtualCapital) - agent.virtualCapital +
    positions.reduce((v,p,i) => v + p.quantity * prices[i].pricePerShare, 0);
  if (!Number.isFinite(pnl)) return { dailyPnl: null };
  const date = day();
  const agents = db.collection("aegis_agents");
  await agents.updateOne({_id: agent._id, riskDay: {$ne: date}, positions: agent.positions,
    cashBalance: agent.cashBalance}, {$set: {riskDay: date, openingPnl: pnl}});
  const current = await agents.findOne({_id: agent._id, riskDay: date});
  return {dailyPnl: current ? pnl - current.openingPnl : null};
}

import {fillChanges} from "./agentFills.js";

export async function reconcile(db, agent) {
  const pending = agent.pendingOrder;
  if (!pending) return;
  const {rows} = await sql.query(
    "SELECT o.id,o.price,o.quantity,o.side,o.status,s.symbol FROM orders o JOIN users u ON u.id=o.user_id JOIN stocks s ON s.id=o.stock_id WHERE u.uid=$1 AND o.idempotency_key=$2",
    [agent.userId,pending.key]);
  const row = rows[0];
  if (!row || !["EXECUTED","FAILED","CANCELLED","REJECTED"].includes(row.status)) return;
  const updates = fillChanges(agent, row);
  if (!updates) return;
  const result = await db.collection("aegis_agents").updateOne({_id: agent._id,
    "pendingOrder.key": pending.key, cashBalance: agent.cashBalance, positions: agent.positions},
    {$set: updates, $unset: {pendingOrder: ""}});
  if (result.modifiedCount) await db.collection("agent_activity_log").insertOne({
    agentId: String(agent._id), userId: agent.userId, timestamp: new Date(), phase: "execution",
    description: row.status + " " + row.side + " " + row.quantity + " " + row.symbol +
      (row.status === "EXECUTED" ? " @ ₹" + row.price : ""), details: row});
  if (result.modifiedCount && row.status === "EXECUTED" && pending.remaining?.length) {
    const current = await db.collection("aegis_agents").findOne({_id:agent._id});
    const [next, ...rest] = pending.remaining;
    await submitAgentOrder(db, current, next, "manual", rest);
  }
}

export async function submitAgentOrder(db, agent, order, mode, remaining = []) {
  if (!agent || agent.status !== "running" || agent.pendingOrder ||
      (mode !== "manual" && agent.autonomyLevel !== mode)) throw Error("Agent unavailable or order pending");
  const {side, quantity} = order;
  const symbol = clean(order.symbol) + ".NS";
  if (!["BUY","SELL"].includes(side) || !Number.isSafeInteger(quantity) || quantity <= 0 ||
      !/^[A-Z0-9&-]+\.NS$/.test(symbol)) throw Error("Invalid order");
  const {pricePerShare: price} = await getCurrentPrice(symbol);
  if (!(price > 0)) throw Error("Fresh quote unavailable");
  const positions = agent.positions || [];
  const pos = positions.find(p => clean(p.symbol) === clean(symbol));
  let maxCost;
  if (side === "BUY") {
    const {dailyPnl} = await dailyRisk(db, agent);
    maxCost = Math.min(agent.cashBalance, agent.virtualCapital * .35 - (pos?.quantity || 0) * price);
    if (!Number.isFinite(dailyPnl) || dailyPnl <= -agent.virtualCapital * agent.dailyLossLimitPct / 100 ||
        (!pos && positions.length >= agent.maxOpenPositions) || !(quantity * price <= maxCost))
      throw Error("Current risk or budget limit blocks this order");
  } else if (!pos || pos.quantity < quantity) throw Error("Insufficient agent shares");
  const key = "agent-" + randomUUID();
  const agents = db.collection("aegis_agents");
  const claim = await agents.updateOne({_id: agent._id, userId: agent.userId, status: "running",
    pendingOrder: null, updatedAt: agent.updatedAt, autonomyLevel: agent.autonomyLevel},
    {$set: {pendingOrder: {key, side, symbol, quantity, remaining}}});
  if (!claim.modifiedCount) throw Error("Agent changed or order pending");
  const path = side === "BUY" ? "/api/orderExecution/buy" : "/api/sellStock/sell";
  const response = await fetch("http://127.0.0.1:" + (process.env.PORT || 4000) + path, {
    method: "POST", signal: AbortSignal.timeout(10000),
    headers: {"Content-Type":"application/json", "x-user-uid": agent.userId},
    body: JSON.stringify({symbol, quantity, product_type:"Delivery", category:"AEGIS_AGENT", maxCost, idempotencyKey:key})
  });
  if (!response.ok) {
    if (response.status < 500) await agents.updateOne({_id:agent._id,"pendingOrder.key":key}, {$unset:{pendingOrder:""}});
    throw Error("Order submission unconfirmed (" + response.status + ")");
  }
  return (await response.json()).orderId;
}
