import { parseLimit, saveLimit } from "./limitOrders.js";
import express from "express";
import requireAuth from "../../Middleware/requireAuth.js";
import { db } from "../../db/sql.js";
import redis from "../../cache/redisClient.js";
import { publishOrderToQueue } from "./orderProducer.js";
import {
  extractIdempotencyKey,
  findExistingOrderByIdempotency,
  buildIdempotentOrderResponse,
} from "./idempotency.js";
import { getCurrentPrice } from "./marketQuote.js";

const router = express.Router();

// 📌 HOLDING DETAILS 
router.get("/holding/:symbol", requireAuth, async (req, res) => {
  try {
    const { uid } = req.user;
    const symbol = req.params.symbol.endsWith(".NS")
      ? req.params.symbol
      : `${req.params.symbol}.NS`;

    const userRes = await db.query(`SELECT id FROM users WHERE uid=$1`, [uid]);
    if (userRes.rows.length === 0) return res.json({ totalQuantity: 0, trades: [] });
    const userId = userRes.rows[0].id;

    const stockRes = await db.query(`SELECT id FROM stocks WHERE symbol=$1`, [symbol]);
    if (stockRes.rows.length === 0) return res.json({ totalQuantity: 0, trades: [] });
    const stockId = stockRes.rows[0].id;

    const posRes = await db.query(
      `SELECT sell_type, SUM(remaining_quantity) as qty
       FROM positions
       WHERE user_id = $1 AND stock_id = $2 AND status = 'OPEN'
       GROUP BY sell_type`,
      [userId, stockId]
    );

    let intradayQuantity = 0;
    let deliveryQuantity = 0;
    posRes.rows.forEach(r => {
      if (r.sell_type === 'Intraday') intradayQuantity = Number(r.qty || 0);
      else deliveryQuantity += Number(r.qty || 0);
    });

    const totalQuantity = intradayQuantity + deliveryQuantity;

    const tradesRes = await db.query(
      `SELECT t.id, t.side, t.quantity, t.price, t.created_at
       FROM trades t
       LEFT JOIN orders o ON t.order_id = o.id
       WHERE t.user_id = $1 AND t.stock_id = $2
         AND (o.category IS NULL OR (o.category != 'ALGO' AND o.category != 'ALGO_SESSION'))
       ORDER BY t.created_at ASC`,
      [userId, stockId]
    );
    
    const trades = tradesRes.rows.map((t) => ({
      id: t.id,
      side: t.side,
      quantity: Number(t.quantity),
      pricePerShare: Number(t.price),
      totalPrice: Number(t.quantity) * Number(t.price),
      createdAtIST: t.created_at,
    }));
    // console.log(trades)

    res.json({ symbol, totalQuantity, intradayQuantity, deliveryQuantity, trades });
  } catch (err) {
    console.error("Holding fetch error:", err);
    res.status(500).json({ error: "Failed" });
  }
});

router.post("/sell", requireAuth, async (req, res) => {
  const client = await db.connect();
  try {
    const { uid, name: userName, email } = req.user;

    const { symbol, quantity, sl_enabled, sl_price, product_type, category } = req.body;
    const trail = req.body.trailing;
    const limit = parseLimit(req.body);
    if (trail != null && (
      limit || sl_enabled !== true || !Number.isSafeInteger(quantity) || quantity <= 0 ||
      !["Delivery", "Intraday"].includes(product_type ?? "Delivery") ||
      !/^[a-z0-9][a-z0-9&_-]*(?:\.NS)?$/i.test(symbol ?? "") ||
      !["INR", "PERCENT"].includes(trail.unit) ||
      typeof trail.value !== "number" || !/^\d{1,9}(\.\d{1,2})?$/.test(String(trail.value)) ||
      trail.value <= 0 || (trail.unit === "PERCENT" && trail.value >= 100)
    )) return res.status(400).json({ error: "Invalid NSE trailing sell stop or distance" });
    if (sl_enabled && !trail && !(Number(sl_price) > 0))
      return res.status(400).json({ error: "Missing stop trigger" });
    if (limit?.error) return res.status(400).json({ error: limit.error });
    if ((limit || trail) && extractIdempotencyKey(req)?.startsWith("q1:"))
      return res.status(400).json({ error: "Reserved order key" });
    const finalProductType =
      product_type === "Intraday" ? "Intraday" : "Delivery";

    if (!quantity || quantity <= 0)
      return res.status(400).json({ error: "Invalid qty" });

    const userRes = await client.query(`SELECT id, "Mobile", telegram_chat_id, notify_email, notify_whatsapp, notify_telegram FROM users WHERE uid=$1`, [uid]);
    if (userRes.rows.length === 0) return res.status(400).json({ error: "User not found" });
    const userId = userRes.rows[0].id;
    const userMobile = userRes.rows[0].Mobile;
    const telegramChatId = userRes.rows[0].telegram_chat_id;
    const notifyEmail = userRes.rows[0].notify_email;
    const notifyWhatsapp = userRes.rows[0].notify_whatsapp;
    const notifyTelegram = userRes.rows[0].notify_telegram;

    const cleanSym = String(symbol || "").replace(/\.(NS|BO)$/i, "").toUpperCase();
    const nsSym = String(symbol || "").endsWith(".NS") || String(symbol || "").endsWith(".BO") ? String(symbol).toUpperCase() : `${cleanSym}.NS`;
    const stockRes = await client.query(
      `SELECT id, stock_name FROM stocks WHERE symbol=$1 OR symbol=$2 LIMIT 1`,
      limit ? [cleanSym + ".NS", null] : [nsSym, cleanSym]
    );
    if (stockRes.rows.length === 0) return res.status(400).json({ error: "Stock not found" });
    const stockId = stockRes.rows[0].id;
    const stockName = stockRes.rows[0].stock_name;

    // ══════════════════════════════════════════════════════
    //  Validate available holdings before registering a stop or submitting a sell
    // ══════════════════════════════════════════════════════
    await client.query("BEGIN");

    const idempotencyKey = extractIdempotencyKey(req);
    if (idempotencyKey) {
      const existingOrder = await findExistingOrderByIdempotency(client, userId, idempotencyKey);
      if (existingOrder) {
        await client.query("ROLLBACK");
        return res.json(buildIdempotentOrderResponse(existingOrder, { symbol, idempotencyKey }));
      }
    }

    const posRes = await client.query(
      `SELECT id, remaining_quantity, entry_price
       FROM positions
       WHERE user_id = $1 AND stock_id = $2 AND status = 'OPEN' AND sell_type = $3
         AND ($4::boolean = false OR to_jsonb(positions)->>'replay_session_id' IS NULL)
       ORDER BY created_at ASC
       FOR UPDATE`,
      [userId, stockId, finalProductType, Boolean(limit || trail)]
    );

    let available = 0;
    posRes.rows.forEach((r) => (available += Number(r.remaining_quantity)));

    const pending = await client.query(
      `SELECT COALESCE(SUM(quantity),0) AS held FROM orders
        WHERE user_id=$1 AND stock_id=$2 AND sell_type=$3 AND side='SELL' AND status='PENDING'
          AND (order_type::text='LIMIT' OR ($4::boolean AND stop_trigger_price IS NULL) OR $5::boolean)`,
      [userId, stockId, finalProductType, Boolean(limit || trail), Boolean(trail)]
    );
    available -= Number(pending.rows[0].held);
    if (available < quantity) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: Number(pending.rows[0].held) > 0
        ? "Shares committed to open sell orders. Check Orders before selling again."
        : "Not enough shares" });
    }

    if (sl_enabled) {
      let trigger = Number(sl_price);
      if (trail) {
        const { pricePerShare } = await getCurrentPrice(nsSym);
        const price = Number(pricePerShare);
        trigger = Number((trail.unit === "INR" ? price - trail.value :
          price * (1 - trail.value / 100)).toFixed(2));
        if (!Number.isFinite(trigger) || trigger <= 0 || trigger >= price) {
          await client.query("ROLLBACK");
          return res.status(400).json({ error: "A valid quote and a trail smaller than the share price are required" });
        }
      }

      const orderRes = await client.query(
        `INSERT INTO orders
         (user_id, stock_id, side, order_type, quantity, price,
          stop_trigger_price, status, created_at, updated_at, sell_type, category, idempotency_key)
         VALUES ($1, $2, 'SELL', 'MARKET', $3, NULL, $4, 'PENDING',
                 NOW() AT TIME ZONE 'Asia/Kolkata',
                 NOW() AT TIME ZONE 'Asia/Kolkata', $5, 'STOPLOSS', $6)
         RETURNING id`,
        [userId, stockId, quantity, trigger, finalProductType, extractIdempotencyKey(req)]
      );
      const orderId = orderRes.rows[0].id;

      if (trail) await client.query(
        "UPDATE orders SET trail_unit=$1, trail_value=$2 WHERE id=$3",
        [trail.unit, trail.value, orderId]
      );
      await client.query("COMMIT");

      const notification = redis.publish(
        "NEW_STOPLOSS",
        JSON.stringify({
          orderId, userId, stockId, symbol: trail ? nsSym : symbol,
          stopLoss: trigger, trailing: trail, quantity, side: "SELL",
          product_type: finalProductType,
        })
      );

      if (trail) notification.catch(error => console.warn("Trail registration will reconcile", error.message));
      else await notification;

      return res.json({
        status: "PENDING",
        side: "SELL",
        order_type: "MARKET",
        product_type: finalProductType,
        sl_pending: true,
        orderId, trailing: trail, sl_price: trigger,
        symbol,
        quantity,
        message: "Stoploss sell order registered — will execute when trigger price is hit",
      });
    }

    // ══════════════════════════════════════════════════════
    //  Regular sells check available shares before either execution path.
    // ══════════════════════════════════════════════════════
    if (limit) {
      return await saveLimit(client, redis, req, res, { userId, stockId, symbol: cleanSym + ".NS",
        side: "SELL", price: limit.price, productType: finalProductType, quantity });
    }

    const { pricePerShare, quoteTime } = await getCurrentPrice(symbol, { simulatorOnly: category === "ALGO" && req.body.simulated === true });
    if (!pricePerShare) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Price unavailable" });
    }
    const sellValue = pricePerShare * quantity;

    // Compute FIFO realized P&L for notification/tracking
    let remToCalc = Number(quantity);
    let estimatedPnl = 0;
    for (const r of posRes.rows) {
      if (remToCalc <= 0) break;
      const take = Math.min(remToCalc, Number(r.remaining_quantity || 0));
      estimatedPnl += (pricePerShare - Number(r.entry_price || pricePerShare)) * take;
      remToCalc -= take;
    }
    estimatedPnl = Number(estimatedPnl.toFixed(2));

    const orderRes = await client.query(
      `INSERT INTO orders
       (user_id, stock_id, side, order_type, quantity, price,
        status, created_at, updated_at, sell_type, category, idempotency_key)
       VALUES ($1, $2, 'SELL', 'MARKET', $3, $4, 'PENDING',
               NOW() AT TIME ZONE 'Asia/Kolkata',
               NOW() AT TIME ZONE 'Asia/Kolkata', $5, $6, $7)
       RETURNING id`,
      [userId, stockId, quantity, pricePerShare, finalProductType, category || 'REGULAR', idempotencyKey]
    );
    const orderId = orderRes.rows[0].id;
    await client.query("COMMIT");

    // Publish order to Kafka queue using the dedicated Kafka producer
    try {
      await publishOrderToQueue({
        orderId,
        userId,
        userUid: uid,
        idempotencyKey,
        symbol,
        side: "SELL",
        quantity,
        productType: finalProductType,
        category: category || "REGULAR",
        executionPrice: pricePerShare,
        quoteTime,
        pnl: estimatedPnl,
      });
    } catch (kafkaErr) {
      console.error(`[SellRoute] ❌ Failed to publish SELL #${orderId} to Kafka queue:`, kafkaErr.message);
      await db.query(`UPDATE orders SET status = 'FAILED', updated_at = NOW() AT TIME ZONE 'Asia/Kolkata' WHERE id = $1`, [orderId]);
      return res.status(500).json({ error: "Failed to queue order to execution pipeline" });
    }

    res.json({
      status: "PENDING",
      orderId,
      side: "SELL",
      order_type: "MARKET",
      product_type: finalProductType,
      sl_pending: false,
      symbol,
      quantity,
      sellPricePerShare: pricePerShare,
      totalValue: sellValue,
      idempotencyKey,
      message: "Order placed and queued for execution via Kafka",
    });
  } catch (err) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    if (err?.code === "23505" && req.user?.uid) {
      try {
        const uRes = await db.query(`SELECT id FROM users WHERE uid = $1`, [req.user.uid]);
        const uidSql = uRes.rows[0]?.id;
        const key = extractIdempotencyKey(req);
        if (uidSql && key) {
          const existing = await findExistingOrderByIdempotency(db, uidSql, key);
          if (existing) {
            return res.json(buildIdempotentOrderResponse(existing, { symbol: req.body?.symbol, idempotencyKey: key }));
          }
        }
      } catch (_) {}
    }
    console.error("SELL ERROR:", err);
    res.status(500).json({ error: "Sell failed" });
  } finally {
    client.release();
  }
});

export default router;
