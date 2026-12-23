import { StopBook } from "./stopBook.js";
import { persistTrail } from "./trailing.js";
import dotenv from "dotenv";
import { fileURLToPath } from "url";
import path from "path";
import { createClient } from "redis";
import { setTickListener, updateTrackedSymbols } from "./priceMonitor.js";
import { sendOrder } from "../kafka/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "../.env") });

const { default: db } = await import("../db/sql.js");

// ─────────────────────────────────────────────────────────
//  Redis
// ─────────────────────────────────────────────────────────
const subscriber = createClient({ url: process.env.REDIS_URL });
const publisher  = createClient({ url: process.env.REDIS_URL });

subscriber.on("error", (err) => console.error("[SL Engine] Subscriber error:", err));
publisher.on("error",  (err) => console.error("[SL Engine] Publisher error:", err));

await subscriber.connect();
await publisher.connect();
console.log("[SL Engine] ✅ Connected to Redis");

// ─────────────────────────────────────────────────────────
//  Indexed stop orders; refresh feed subscriptions only on symbol changes.
// ─────────────────────────────────────────────────────────
const dispatched = new Set();
const book = new StopBook();
let refreshScheduled = false;

function refreshSymbols(previousSize) {
  if (book.symbols.size === previousSize || refreshScheduled) return;
  refreshScheduled = true;
  queueMicrotask(() => {
    refreshScheduled = false;
    updateTrackedSymbols([...book.symbols.keys()]);
  });
}

function registerOrder(descriptor) {
  if (dispatched.has(Number(descriptor.orderId))) return;
  const size = book.symbols.size;
  book.add(descriptor);
  refreshSymbols(size);
}

function saveRaisedStop(order) {
  persistTrail(db, order).catch(err => console.error("[SL] Trail persistence failed", err.message));
}

// ─────────────────────────────────────────────────────────
//  Load PENDING orders from DB
// ─────────────────────────────────────────────────────────
async function loadPendingOrders(recoverTrails = false) {
  // Do not remove orders registered while the snapshot was in flight.
  const watched = [...book.trails];
  try {
    const result = await db.query(
      `SELECT o.id        AS order_id,
              o.user_id,
              o.stock_id,
              o.side,
              o.quantity,
              o.stop_trigger_price,
              to_jsonb(o)->>'trail_unit' AS trail_unit,
              to_jsonb(o)->>'trail_value' AS trail_value,
              o.sell_type AS product_type,
              s.symbol
       FROM orders o
       JOIN stocks s ON o.stock_id = s.id
       WHERE o.status = 'PENDING' AND o.category = 'STOPLOSS' AND o.stop_trigger_price > 0
         AND ($1::boolean = false OR to_jsonb(o)->>'trail_unit' IS NOT NULL)`, [recoverTrails]
    );

    if (!recoverTrails) console.log(`[SL Engine] Found ${result.rows.length} PENDING order(s)`);

    // Recover missed Redis registrations without re-enqueuing a triggered order.
    const pending = new Set(result.rows.map(row => Number(row.order_id)));
    for (const id of dispatched) if (!pending.has(id)) dispatched.delete(id);
    const size = book.symbols.size;
    for (const order of watched) {
      if (book.orders.get(order.orderId)?.order !== order) continue;
      if (!pending.has(order.orderId)) book.delete(order.orderId);
      else if (order.saved !== order.stopLoss) saveRaisedStop(order);
    }
    refreshSymbols(size);
    for (const row of result.rows) {
      if (dispatched.has(Number(row.order_id))) continue;
      registerOrder({
        orderId:      row.order_id,
        userId:       row.user_id,
        stockId:      row.stock_id,
        symbol:       row.symbol,
        stopLoss:     Number(row.stop_trigger_price),
        trailing: row.trail_unit ? { unit: row.trail_unit, value: Number(row.trail_value) } : null,
        quantity:     Number(row.quantity),
        side:         row.side,
        product_type: row.product_type,
      });
    }
  } catch (err) {
    console.error("[SL Engine] Failed to load pending orders:", err.message);
  }
}

// ─────────────────────────────────────────────────────────
//  Execute a triggered order via Kafka OrderExecution
// ─────────────────────────────────────────────────────────
async function executeTrigger(descriptor, currentPrice, quoteTime) {
  const { orderId, symbol, side, userId, quantity, product_type } = descriptor;

  console.log(
    `[SL Engine] 🔔 TRIGGER: ${side} #${orderId} | ${symbol}` +
    ` | current ₹${currentPrice} | trigger ₹${descriptor.stopLoss}`
  );

  try {
    await sendOrder({
      orderId,
      userId,
      symbol,
      side,
      quantity,
      productType: product_type || "Delivery",
      executionPrice: currentPrice,
      quoteTime,
      category: "STOPLOSS",
    });

    console.log(`[SL Engine] 📤 Sent triggered ${side} #${orderId} to Kafka orders.incoming`);

    await publisher.publish(
      "STOPLOSS_TRIGGERED",
      JSON.stringify({
        orderId, side, symbol, price: currentPrice, status: "TRIGGERED",
      })
    ).catch(err => console.error("[SL] Notification failed", err.message));
  } catch (err) {
    dispatched.delete(orderId);
    registerOrder({ ...descriptor, saving: false });
    console.error(`[SL Engine] ❌ Failed to produce triggered order #${orderId} to Kafka:`, err.message);
  }
}

// ─────────────────────────────────────────────────────────
//  Live Tick Handler
// ─────────────────────────────────────────────────────────
setTickListener((symbol, currentPrice, quoteTime) => {
  const size = book.symbols.size;
  const matches = book.take(symbol, currentPrice, quoteTime, saveRaisedStop);
  refreshSymbols(size);
  for (const descriptor of matches) {
    if (descriptor.trailing) dispatched.add(descriptor.orderId);
    executeTrigger(descriptor, currentPrice, quoteTime).catch(err => console.error(err));
  }
});

// ─────────────────────────────────────────────────────────
//  Subscriptions
// ─────────────────────────────────────────────────────────
await subscriber.subscribe("NEW_STOPLOSS", (message) => {
  try {
    const data = JSON.parse(message);
    registerOrder({
      orderId: data.orderId,
      userId: data.userId,
      stockId: data.stockId,
      symbol: data.symbol,
      stopLoss: Number(data.stopLoss),
      trailing: data.trailing,
      quantity: Number(data.quantity),
      side: data.side,
      product_type: data.product_type,
    });
  } catch (err) {
    console.error("[SL Engine] NEW_STOPLOSS Error:", err.message);
  }
});

// ── UPDATE_STOPLOSS: trigger price OR quantity changes ──
await subscriber.subscribe("UPDATE_STOPLOSS", (message) => {
  try {
    const data = JSON.parse(message);
    const targetId = Number(data.orderId);
    
    // Check both possible property names for trigger price and quantity
    const newPrice = Number(data.stop_trigger_price ?? data.stopLoss);
    const newQty = data.newQuantity != null ? Number(data.newQuantity) : null;

    const size = book.symbols.size;
    book.update(targetId, newPrice, newQty);
    refreshSymbols(size);
  } catch (err) {
    console.error("[SL Engine] UPDATE_STOPLOSS Error:", err.message);
  }
});

await subscriber.subscribe("CANCEL_STOPLOSS", (message) => {
  try {
    const { orderId } = JSON.parse(message);
    const targetId = Number(orderId);
    const size = book.symbols.size;
    book.delete(targetId);
    refreshSymbols(size);
  } catch (err) {
    console.error("[SL Engine] CANCEL_STOPLOSS Error:", err.message);
  }
});

await loadPendingOrders();
// Pub/sub is best effort. A committed trail must also be picked up after a disconnect.
async function reconcileTrails() {
  await loadPendingOrders(true);
  setTimeout(reconcileTrails, 15000).unref();
}
setTimeout(reconcileTrails, 15000).unref();

console.log("[SL Engine] 🚀 Running — Listening for real-time Redis ticks...");
