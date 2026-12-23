import { buyBudget } from "./buyBudget.js";
import { clean } from "./agentMarket.js";
import { entryBlock, entryEvidence, ist } from "./agentPolicy.js";
import { fillChanges } from "./agentFills.js";

export function markPortfolio(policy, previous, quotes, at) {
  const state = structuredClone(previous || {
    positions: [], cashBalance: policy.virtualCapital, trades: [], realizedPnl: 0,
  });
  const day = ist(at).day;
  if (state.day !== day) {
    state.day = day;
    state.opening = state.pnl || 0;
  }
  const prices = new Map(quotes.map(q => [clean(q.symbol), q.price]));
  state.missing = [];
  let value = state.cashBalance;
  for (const p of state.positions) {
    const price = prices.get(clean(p.symbol));
    if (Number.isFinite(price) && price > 0) {
      p.currentPrice = price;
      p.highWater = Math.max(p.highWater, price);
    } else state.missing.push(p.symbol);
    value += p.quantity * p.currentPrice;
  }
  state.at = at;
  state.pnl = value - policy.virtualCapital;
  state.dailyPnl = state.pnl - state.opening;
  return state;
}

// Simulated fills use the observed quote. This module has no execution or database dependency.
export function simulate(policy, state, plan, quotes, at) {
  const { symbol, side } = plan;
  const price = quotes.find(q => clean(q.symbol) === clean(symbol))?.price;
  if (!symbol || !["BUY","SELL"].includes(side) || !Number.isSafeInteger(plan.quantity) ||
      plan.quantity < 1 || !Number.isFinite(price) || price <= 0) return "Invalid proposal or missing quote.";
  const agent = { ...policy, ...state };
  const pos = state.positions.find(p => clean(p.symbol) === clean(symbol));
  let quantity = plan.quantity;
  if (side === "BUY") {
    const block = entryBlock(agent, at);
    if (block) return block;
    if (state.missing.length || state.dailyPnl <= -policy.virtualCapital * policy.dailyLossLimitPct / 100)
      return "Missing marks or daily loss limit reached.";
    if (!entryEvidence(policy, plan.evidence)) return "Entry filter failed.";
    if (!pos && state.positions.length >= policy.maxOpenPositions) return "Position limit reached.";
    quantity = Math.min(quantity, Math.floor(buyBudget(agent,state.cashBalance,price,pos?.quantity)/price));
  } else quantity = Math.min(quantity, pos?.quantity || 0);
  if (!(quantity > 0)) return side === "BUY" ? "Insufficient simulated budget." : "No simulated shares.";
  const trade = {side, symbol, price, quantity, at};
  const fill = fillChanges({...agent, pendingOrder:trade}, {...trade, status:"EXECUTED"}, new Date(at));
  if (!fill) return "Invalid simulated fill.";
  delete fill.updatedAt;
  delete fill.lastOrderStatus;
  Object.assign(state,fill);
  state.trades = [trade,...state.trades].slice(0,100);
  state.count = (state.count || 0) + 1;
  return null;
}

export function replay(policy, rows) {
  let state;
  const skipped = [];
  for (const {details:d,timestamp} of rows) {
    const at = +new Date(timestamp);
    const quotes = d.marks || [{symbol:d.symbol,price:d.price}];
    state = markPortfolio(policy,state,quotes,at);
    if (d.validation !== "passed" || !["BUY","SELL"].includes(d.proposal)) continue;
    const reason = simulate(policy,state,{...d,side:d.proposal},quotes,at);
    if (reason) skipped.push({at,symbol:d.symbol,reason});
  }
  return { state, skipped, checks:rows.length, start:rows[0]?.timestamp };
}
