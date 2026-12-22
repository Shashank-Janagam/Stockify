/**
 * Shared order idempotency helpers for Express order routes.
 */

export function extractIdempotencyKey(req) {
  const raw =
    req.headers?.["x-idempotency-key"] ||
    req.body?.idempotency_key ||
    req.body?.idempotencyKey ||
    null;
  if (!raw) return null;
  const trimmed = String(raw).trim();
  return trimmed ? trimmed.slice(0, 128) : null;
}

export async function findExistingOrderByIdempotency(client, userId, idempotencyKey) {
  if (!userId || !idempotencyKey) return null;
  const res = await client.query(
    `SELECT id, side, order_type, quantity, price, status, sell_type, category
     FROM orders
     WHERE user_id = $1 AND idempotency_key = $2
     LIMIT 1`,
    [userId, idempotencyKey]
  );
  return res.rows[0] || null;
}

export function buildIdempotentOrderResponse(existing, { symbol, idempotencyKey }) {
  const price = existing.price != null ? Number(existing.price) : null;
  const qty = Number(existing.quantity || 0);
  return {
    status: existing.status,
    orderId: existing.id,
    side: existing.side,
    order_type: existing.order_type || "MARKET",
    limit_price: existing.order_type === "LIMIT" ? price : undefined,
    product_type: existing.sell_type || "Delivery",
    sl_pending: String(existing.category || "").toUpperCase() === "STOPLOSS" && existing.status === "PENDING",
    symbol,
    quantity: qty,
    totalPrice: price != null ? Number((price * qty).toFixed(2)) : undefined,
    idempotentReplay: true,
    idempotencyKey,
    message: `Idempotent replay: returning existing order #${existing.id} (${existing.status})`,
  };
}
