import {checkExecution,executionIssue} from "./executionHealth.js";
import { reconcile, submitAgentOrder } from "./agentOrders.js";
import { getDb } from "../../db/mongo.js";
import { upstoxFeedService as feed } from "../websocket/upstoxFeed.service.js";
import { resolveUniverseSymbols } from "./universes.js";
import { book, clean, exitReason, minute, usable } from "./agentMarket.js";
import { recordDecision, runCycle } from "./agentCycle.js";

const subscriptions = new Set();
const exits = new Set();
const retryAfter = new Map();
const queue = new Map();
let heldBySymbol = new Map();
let agents = new Map();
let refreshing = false;
let active = 0;
let lastMinute = minute();

function report(err) {
  console.error("[AgentScheduler]",err.message);
}

async function protect(agent, symbol) {
  const id = String(agent._id);
  if (executionIssue() || exits.has(id) || Date.now() < (retryAfter.get(id) || 0)) return;
  exits.add(id);
  try {
    const db = getDb();
    const current = await db.collection("aegis_agents").findOne({_id:agent._id, status:"running",
      autonomyLevel:"autonomous", pendingOrder:null});
    const pos = current?.positions?.find(p=>clean(p.symbol) === symbol);
    const tick = feed.getTick(symbol);
    if (!pos || !usable(tick)) return;
    const reason = exitReason(current, pos, tick.ltp);
    if (!reason) return;
    await submitAgentOrder(db,current,{side:"SELL",quantity:pos.quantity,symbol,exitReason:reason},"autonomous");
    await recordDecision(db,current,"SELL",reason + " requested for " + symbol,"execution");
  } catch (err) {
    retryAfter.set(id,Date.now()+10000);
    await recordDecision(getDb(),agent,"ERROR","Protective exit: " + err.message,"execution");
  } finally {
    exits.delete(id);
  }
}

function onTick(tick) {
  if (!tick?.symbol || !usable(tick)) return;
  const sym = clean(tick.symbol);
  if (!subscriptions.has(sym)) return;
  book.record(tick);
  for (const {agent,pos} of heldBySymbol.get(sym) || []) {
    if (exitReason(agent,pos,tick.ltp)) protect(agent,sym).catch(report);
  }
}

async function refresh() {
  if (refreshing) return;
  refreshing = true;
  try {
    const db = getDb();
    const docs = await db.collection("aegis_agents").find({$or:[{status:"running"},
      {"pendingOrder.key":{$exists:true}}]}).toArray();
    const next = new Map(), held = new Map(), needed = new Set();
    for (const agent of docs) {
      const id = String(agent._id);
      if (agent.pendingOrder) await reconcile(db,agent).catch(report);
      if (agent.status !== "running") continue;
      const previous = agents.get(id);
      const entry = previous && +previous.agent.updatedAt === +agent.updatedAt &&
        previous.expires > Date.now() ? {...previous,agent} :
        {agent,symbols:await resolveUniverseSymbols(agent),expires:Date.now()+30000};
      next.set(id,entry);
      for (const s of entry.symbols) needed.add(clean(s));
      if (agent.autonomyLevel !== "autonomous" || agent.pendingOrder) continue;
      for (const pos of agent.positions || []) {
        const symbol = clean(pos.symbol);
        if (!held.has(symbol)) held.set(symbol,[]);
        held.get(symbol).push({agent,pos});
      }
    }
    agents = next;
    heldBySymbol = held;
    const add = [...needed].filter(s=>!subscriptions.has(s));
    const drop = [...subscriptions].filter(s=>!needed.has(s));
    if (add.length) feed.subscribe(add);
    if (drop.length) feed.unsubscribe(drop);
    for (const s of add) subscriptions.add(s);
    for (const s of drop) { subscriptions.delete(s); book.rows.delete(s); }
    for (const id of retryAfter.keys()) if (!next.has(id)) retryAfter.delete(id);
    for (const s of subscriptions) onTick(feed.getTick(s));
  } finally {
    refreshing = false;
  }
}

function drain() {
  while (active < 6 && queue.size) {
    const [id,cutoff] = queue.entries().next().value;
    queue.delete(id);
    const entry = agents.get(id);
    if (!entry || cutoff !== minute() || exits.has(id) || entry.agent.pendingOrder) continue;
    active++;
    runCycle(getDb(),entry.agent,true,entry.symbols).catch(report).finally(()=>{
      active--;
      drain();
    });
  }
}

function schedule() {
  const cutoff = minute();
  if (cutoff <= lastMinute) return;
  lastMinute = cutoff;
  for (const [id,{agent,symbols}] of agents) {
    if (agent.autonomyLevel === "autonomous" && executionIssue()) continue;
    if (agent.pendingOrder || agent.lastCycleMinute === cutoff) continue;
    if (book.snapshot(symbols,cutoff).quotes.length) queue.set(id,cutoff);
  }
  drain();
}

export function initAgentScheduler() {
  void checkExecution();
  setInterval(checkExecution,10000);
  feed.onTick(onTick);
  refresh().catch(report);
  setInterval(()=>refresh().catch(report),3000);
  setInterval(schedule,500);
}
