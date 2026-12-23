const clean = s => String(s).toUpperCase().replace(/\.NS$/, "");

export function fillChanges(agent, row) {
  const pending = agent.pendingOrder;
  if (!pending || !["EXECUTED","FAILED","CANCELLED","REJECTED"].includes(row.status)) return;
  const updates = {updatedAt: new Date(), lastOrderStatus: row.status + " " + row.side + " " + row.quantity + " " + row.symbol};
  const qty = Number(row.quantity), price = Number(row.price);
  if (row.side !== pending.side || qty !== pending.quantity || clean(row.symbol) !== clean(pending.symbol)) return;
  if (row.status === "EXECUTED") {
    if (!(price > 0 && Number.isFinite(price))) return;
    const positions = structuredClone(agent.positions || []);
    const pos = positions.find(p => clean(p.symbol) === clean(row.symbol));
    const buy = row.side === "BUY";
    if (buy && pos) {
      pos.avgPrice = (pos.avgPrice * pos.quantity + price * qty) / (pos.quantity + qty);
      pos.quantity += qty;
      pos.currentPrice = price;
    } else if (buy) {
      positions.push({symbol: row.symbol, quantity: qty, avgPrice: price, currentPrice: price, enteredAt: new Date()});
    } else {
      if (!pos || pos.quantity < qty) return;
      pos.quantity -= qty;
      pos.currentPrice = price;
      updates.realizedPnl = Number(agent.realizedPnl || 0) + (price - pos.avgPrice) * qty;
    }
    updates.positions = positions.filter(p => p.quantity > 0);
    updates.cashBalance = Number((Number(agent.cashBalance) + (buy ? -1 : 1) * qty * price).toFixed(2));
  }
  return updates;
}
