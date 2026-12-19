import { createHmac, timingSafeEqual } from "node:crypto";

export const topic = "orders.aegis.v1";
export const verified = Symbol("verified AEGIS order");

function check(ok) {
  if (!ok) throw new Error("Invalid or expired AEGIS order");
}

export function verify(message, key, secret) {
  const {body, signature} = message ?? {};
  check(typeof secret === "string" && secret.length >= 32 && typeof body === "string" &&
    body.length <= 2048 && typeof signature === "string" && /^[a-f0-9]{64}$/.test(signature));
  const expected = createHmac("sha256", secret).update(body).digest();
  check(timingSafeEqual(expected, Buffer.from(signature, "hex")));
  const cmd = JSON.parse(body);
  check(cmd.audience === topic && typeof cmd.userUid === "string" && cmd.userUid.length > 0 &&
    cmd.userUid.length <= 128 && key === cmd.userUid);
  check(["BUY", "SELL"].includes(cmd.side) && Number.isSafeInteger(cmd.quantity) &&
    cmd.quantity > 0 && cmd.quantity < 1e9 && typeof cmd.symbol === "string" &&
    /^[A-Z0-9][A-Z0-9&-]{0,19}$/.test(cmd.symbol));
  check(typeof cmd.idempotencyKey === "string" && /^aegis_prop_[a-f0-9]{32}$/.test(cmd.idempotencyKey));
  check(Number.isSafeInteger(cmd.issued) && Number.isSafeInteger(cmd.expires) &&
    cmd.expires > cmd.issued && cmd.expires - cmd.issued <= 60);
  // Project only supported fields. JSON cannot forge the internal Symbol.
  return {
    userUid: cmd.userUid, side: cmd.side, symbol: cmd.symbol + ".NS", quantity: cmd.quantity,
    productType: "Delivery", category: "REGULAR", idempotencyKey: cmd.idempotencyKey,
    [verified]: { issued: cmd.issued, expires: cmd.expires }
  };
}

export function checkSession(order, quote, now = Date.now(), env = process.env) {
  const { issued, expires } = order[verified];
  check(issued * 1000 <= now && now < expires * 1000);
  const local = new Date(now + 330 * 60000).toISOString();
  const time = local.slice(11, 16);
  check((env.AEGIS_TRADING_DATES || "").split(",").includes(local.slice(0, 10)) &&
    time >= "09:15" && time < "15:30");
  check((env.AEGIS_TRADABLE_SYMBOLS || "").split(",").includes(order.symbol));
  if (quote) {
    const age = now - new Date(quote.createdAt).getTime();
    check(quote.source === "UPSTOX_REDIS" && quote.symbol === order.symbol &&
      age >= 0 && age < 60000 && Number.isFinite(quote.pricePerShare) &&
      quote.pricePerShare > 0 && Number.isFinite(quote.pricePerShare * order.quantity));
  }
}

// A crash after admission leaves one recoverable pending row for redelivery.
export async function admit(db, order) {
  const args = [order.userUid, order.symbol, order.side, order.quantity, "q1:" + order.idempotencyKey];
  const result = await db.query(
    `INSERT INTO orders (user_id, stock_id, side, order_type, quantity, price, status,
                         sell_type, category, idempotency_key, created_at, updated_at)
     SELECT u.id, s.id, $3, 'MARKET', $4, 0, 'PENDING', 'Delivery', 'REGULAR', $5,
            NOW() AT TIME ZONE 'Asia/Kolkata', NOW() AT TIME ZONE 'Asia/Kolkata'
     FROM users u CROSS JOIN stocks s WHERE u.uid=$1 AND s.symbol=$2
     ON CONFLICT (user_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
     RETURNING id, user_id, status`, args);
  const rows = result.rows.length ? result.rows : (await db.query(
    `SELECT o.id, o.user_id, o.status FROM orders o JOIN users u ON u.id=o.user_id
     JOIN stocks s ON s.id=o.stock_id WHERE u.uid=$1 AND s.symbol=$2 AND o.side=$3
     AND o.quantity=$4 AND o.idempotency_key=$5 AND o.sell_type='Delivery'
     AND o.order_type='MARKET' AND o.category='REGULAR'`, args)).rows;
  if (rows.length !== 1) return null;
  order.orderId = rows[0].id;
  order.userId = rows[0].user_id;
  return rows[0].status;
}

export async function handleCommand({message, db, execute, success, failure, secret}) {
  let order;
  try {
    order = verify(JSON.parse(message.value.toString()), message.key?.toString(), secret);
  } catch {
    console.warn("Rejected unverified AEGIS command");
    return;
  }
  const status = await admit(db, order);
  if (!status) return failure({...order, error: "UNKNOWN_ACCOUNT_OR_INSTRUMENT"});
  if (status !== "PENDING") return;
  const result = await execute(order);
  if (result.idempotentReplay) return;
  if (result.success) return success(result.data);
  await db.query("UPDATE orders SET status='FAILED', updated_at=NOW() AT TIME ZONE 'Asia/Kolkata' WHERE id=$1 AND user_id=$2 AND status='PENDING'",
    [order.orderId, order.userId]);
  return failure({...order, error: result.error, message: result.message, failedAt: new Date().toISOString()});
}
