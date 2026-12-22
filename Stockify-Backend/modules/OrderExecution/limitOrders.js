import { extractIdempotencyKey } from "./idempotency.js";

// The existing orders.price stores the requested limit. trades.price records the fill.
export function parseLimit(body) {
  const type = String(body.order_type ?? "MARKET").trim().toUpperCase();
  if (type === "MARKET" && body.limit_price == null) return null;
  if (type !== "LIMIT") return { error: "Specify LIMIT with a limit price or MARKET without one" };
  if (body.sl_enabled || body.sl_price || (body.category && body.category !== "REGULAR") ||
      body.replay_session_id != null || body.maxCost != null)
    return { error: "Limit orders are available for manual orders without a stop trigger" };
  if (!["Delivery", "Intraday"].includes(body.product_type ?? "Delivery"))
    return { error: "Invalid order product" };
  if (typeof body.symbol !== "string" || !/^[A-Z0-9][A-Z0-9&_-]*(?:\.NS)?$/i.test(body.symbol))
    return { error: "Select an NSE stock for a limit order" };
  if (!Number.isSafeInteger(body.quantity) || body.quantity <= 0 || body.quantity > 2147483647)
    return { error: "Enter a positive whole quantity" };
  const raw = body.limit_price;
  if (!["number", "string"].includes(typeof raw) || !/^\d{1,9}(\.\d{1,2})?$/.test(String(raw)) ||
      !(Number(raw) > 0) || !Number.isSafeInteger(Math.round(Number(raw)*100) * body.quantity))
    return { error: "Enter a positive limit price with up to two decimal places" };
  return { price: Number(raw) };
}

export async function saveLimit(client, redis, req, res, { userId, stockId, symbol, side, price, productType, quantity }) {
  const key = extractIdempotencyKey(req);
  const result = await client.query(
    `INSERT INTO orders (user_id, stock_id, side, order_type, quantity, price,
       status, created_at, updated_at, sell_type, category, idempotency_key)
     SELECT $1, $2, $3, 'LIMIT', $4, $5, 'PENDING', local_time, local_time, $6, 'REGULAR', $7
     FROM (SELECT clock_timestamp() AT TIME ZONE 'Asia/Kolkata' AS local_time) t
     WHERE $8::boolean OR (EXTRACT(ISODOW FROM local_time) <= 5 AND local_time::time >= TIME '09:15'
                            AND local_time::time < TIME '15:15')
     RETURNING id, price`,
    [userId, stockId, side, quantity, price, productType, key, productType === "Delivery"]
  );
  const row = result.rows[0];
  if (!row || Number(row.price) !== price) {
    await client.query("ROLLBACK");
    return res.status(400).json({ error: row ? "Limit price precision unsupported" :
      "Intraday limits are available on weekdays from 09:15 until 15:15 IST" });
  }
  await client.query("COMMIT");
  res.json({ orderId: row.id, status: "PENDING", side, order_type: "LIMIT", product_type: productType,
    symbol, quantity, limit_price: price, idempotencyKey: key });
  notifyLimitChange(redis, row.id);
}

// Redis is a wake-up signal. The monitor reconciles missed events against Postgres.
export function notifyLimitChange(redis, orderId) {
  redis.publish("LIMIT_CHANGED", JSON.stringify({ orderId })).catch(err =>
    console.warn("Limit notification failed:", err.message));
}
