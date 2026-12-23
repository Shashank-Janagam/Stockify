import { exitSettings, ist } from "./agentPolicy.js";
const clean = (s) => String(s).toUpperCase().replace(/\.NS$/, "");

export function fillChanges(agent, row, now = new Date()) {
  const pending = agent.pendingOrder;
  if (!pending || !["EXECUTED", "FAILED", "CANCELLED", "REJECTED"].includes(row.status)) return;
  const updates = {
    updatedAt: now,
    lastOrderStatus: row.status + " " + row.side + " " + row.quantity + " " + row.symbol,
  };
  const qty = Number(row.quantity),
    price = Number(row.price);
  if (row.side !== pending.side || qty !== pending.quantity || clean(row.symbol) !== clean(pending.symbol))
    return;
  if (row.status === "EXECUTED") {
    if (!(price > 0 && Number.isFinite(price))) return;
    const positions = structuredClone(agent.positions || []);
    const pos = positions.find((p) => clean(p.symbol) === clean(row.symbol));
    const buy = row.side === "BUY";
    updates.lastFillAt = now;
    if (buy && pos) {
      pos.avgPrice = (pos.avgPrice * pos.quantity + price * qty) / (pos.quantity + qty);
      pos.highWater = Math.max(pos.highWater || 0, price);
      pos.quantity += qty;
      pos.currentPrice = price;
    } else if (buy) {
      positions.push({
        exitPolicy: pending.exitPolicy || exitSettings(agent),
        highWater: price,
        symbol: row.symbol,
        quantity: qty,
        avgPrice: price,
        currentPrice: price,
        enteredAt: now,
      });
    } else {
      if (!pos || pos.quantity < qty) return;
      pos.quantity -= qty;
      pos.currentPrice = price;
      updates.closedSells = (agent.closedSells || 0) + 1;
      updates.winningSells = (agent.winningSells || 0) + (price > pos.avgPrice ? 1 : 0);
      updates.lossDay = ist(+now).day;
      updates.lossStreak =
        price < pos.avgPrice ? (agent.lossDay === updates.lossDay ? agent.lossStreak || 0 : 0) + 1 : 0;
      updates.realizedPnl = Number(agent.realizedPnl || 0) + (price - pos.avgPrice) * qty;
    }
    updates.positions = positions.filter((p) => p.quantity > 0);
    updates.cashBalance = Number((Number(agent.cashBalance) + (buy ? -1 : 1) * qty * price).toFixed(2));
  }
  return updates;
}
