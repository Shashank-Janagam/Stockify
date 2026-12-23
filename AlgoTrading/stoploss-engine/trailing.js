// Persist the ratchet itself. A rounded trigger is sufficient to resume after restart.
export function advanceTrail(order, price, time) {
  const stamp = Date.parse(time);
  if (!Number.isFinite(stamp) || stamp < (order.lastTick ?? 0)) return "ignore";
  order.lastTick = stamp;
  if (price <= order.stopLoss) return "trigger";
  const { unit, value } = order.trailing;
  const next = Number((unit === "INR" ? price - value : price * (1 - value / 100)).toFixed(2));
  if (next <= order.stopLoss || next >= price) return "wait";
  order.stopLoss = next;
  return "raise";
}

// Coalesce fast upward ticks and never let an older write loosen the trigger.
export async function persistTrail(db, order) {
  if (order.saving) return;
  order.saving = true;
  try {
    while (order.saved !== order.stopLoss) {
      const price = order.stopLoss;
      await db.query(
        "UPDATE orders SET stop_trigger_price=$1, updated_at=NOW() AT TIME ZONE 'Asia/Kolkata' WHERE id=$2 AND status='PENDING' AND category='STOPLOSS' AND stop_trigger_price<$1",
        [price, order.orderId]
      );
      order.saved = price;
    }
  } finally {
    order.saving = false;
  }
}
