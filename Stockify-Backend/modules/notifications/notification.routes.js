import express from "express";
import { sendNotification, TOPICS } from "../../kafka/index.js";
import redis from "../../cache/redisClient.js";
import { db } from "../../db/sql.js";
import requireAuth from "../../Middleware/requireAuth.js";
import {
  isPushConfigured,
  getVapidPublicKey,
  savePushSubscription,
  removePushSubscription,
  sendPushToUser,
} from "./webPush.service.js";

const router = express.Router();

/**
 * Helper to enrich alert/notification payload with unified user contact details
 * and global notification settings (notify_email, notify_whatsapp, notify_telegram)
 * from PostgreSQL `users` table so trades and alerts share the same single setting.
 */
async function enrichUserContact(payload) {
  try {
    let userRow = null;
    const userId = payload.userId || payload.user_id;

    if (userId) {
      const isNum = !isNaN(Number(userId));
      const userRes = await db.query(
        isNum
          ? `SELECT id, name, email, "Mobile", telegram_chat_id, notify_email, notify_whatsapp, notify_telegram FROM users WHERE id = $1`
          : `SELECT id, name, email, "Mobile", telegram_chat_id, notify_email, notify_whatsapp, notify_telegram FROM users WHERE uid = $1`,
        [userId]
      );
      if (userRes.rows.length > 0) {
        userRow = userRes.rows[0];
      }
    }

    if (!userRow && payload.email) {
      const emailRes = await db.query(
        `SELECT id, name, email, "Mobile", telegram_chat_id, notify_email, notify_whatsapp, notify_telegram FROM users WHERE email = $1 LIMIT 1`,
        [payload.email]
      );
      if (emailRes.rows.length > 0) {
        userRow = emailRes.rows[0];
      }
    }

    if (!userRow) {
      // Fallback: fetch the active user with a registered mobile or email
      const fallbackRes = await db.query(
        `SELECT id, name, email, "Mobile", telegram_chat_id, notify_email, notify_whatsapp, notify_telegram FROM users WHERE "Mobile" IS NOT NULL OR email IS NOT NULL ORDER BY id DESC LIMIT 1`
      );
      if (fallbackRes.rows.length > 0) {
        userRow = fallbackRes.rows[0];
      }
    }

    if (userRow) {
      payload.name = payload.name || userRow.name || "Trader";
      if (userRow.email) payload.email = userRow.email;
      if (userRow.Mobile) {
        payload.mobile = userRow.Mobile;
        payload.whatsapp_number = userRow.Mobile;
      }
      if (userRow.telegram_chat_id) {
        payload.telegram_chat_id = userRow.telegram_chat_id;
      }

      // Enforce single unified notification settings from user's profile
      payload.notify_email = userRow.notify_email !== false;
      payload.notify_whatsapp = userRow.notify_whatsapp !== false;
      payload.notify_telegram = userRow.notify_telegram !== false;
    }
  } catch (err) {
    console.warn("[Notification Route] Failed to enrich user contact from DB:", err.message);
  }
  return payload;
}

/**
 * POST /api/notifications/publish
 * Publishes an alert or general notification event into Kafka topic "notifications.incoming"
 * and publishes to Redis channel "IN_APP_ALERT" for live WebSocket in-app notification toasts.
 */
router.post("/publish", async (req, res) => {
  try {
    const payload = req.body;
    if (!payload) {
      return res.status(400).json({ error: "Notification payload is required" });
    }

    // Enrich contact details from Postgres if not already present
    await enrichUserContact(payload);

    // 1. Dispatch In-App Real-time Notification via Redis Pub/Sub to WebSockets
    try {
      if (redis) {
        await redis.publish("IN_APP_ALERT", JSON.stringify(payload));
        console.log(`[Notification Route] 🔔 In-App alert published to Redis for ${payload.symbol || "General"}`);
      }
    } catch (redisErr) {
      console.warn(`[Notification Route] ⚠️ Redis in-app alert publish warning:`, redisErr.message);
    }

    // 2. Dispatch Native OS Web Push (Windows / Android / iOS notification bar)
    const targetUid = payload.uid || (typeof payload.userId === "string" && payload.userId.length > 10 ? payload.userId : null);
    if (targetUid) {
      sendPushToUser(targetUid, {
        title: payload.title || `PaperBull Alert${payload.symbol ? `: ${payload.symbol}` : ""}`,
        body: payload.message || payload.summary || "You have a new trading alert.",
        symbol: payload.symbol,
        url: payload.url || (payload.symbol ? `/stocks/${encodeURIComponent(payload.symbol)}` : "/dashboard"),
        tag: payload.symbol ? `alert-${payload.symbol}` : undefined,
      }).catch(() => {});
    }

    // 3. Publish to Kafka for external channels (Email, WhatsApp, Telegram)
    let record = null;
    try {
      record = await sendNotification(payload);
      console.log(
        `[Kafka Notification Route] 📤 Published notification for ${payload.symbol || "General"} (${payload.category || payload.type || "ALERT"}) to "${TOPICS.NOTIFICATIONS_INCOMING}" (Mobile: ${payload.mobile || "None"}, Email: ${payload.email || "None"})`
      );
    } catch (kafkaErr) {
      console.warn(`[Kafka Notification Route] ⚠️ Kafka publish warning:`, kafkaErr.message);
    }

    return res.json({
      success: true,
      topic: TOPICS.NOTIFICATIONS_INCOMING,
      record,
      message: "Notification event dispatched to in-app WebSocket and Kafka successfully",
    });
  } catch (err) {
    console.error("[Notification Route] ❌ Error publishing notification:", err.message);
    return res.status(500).json({
      error: "Failed to publish notification",
      details: err.message,
    });
  }
});

// ---------------------------------------------------------------------------
// Native OS Web Push (VAPID) routes
// ---------------------------------------------------------------------------
router.get("/push/public-key", (req, res) => {
  res.json({
    configured: isPushConfigured(),
    publicKey: getVapidPublicKey(),
  });
});

router.post("/push/subscribe", requireAuth, async (req, res) => {
  try {
    const subscription = req.body?.subscription || req.body;
    await savePushSubscription(req.user.uid, subscription, req.headers["user-agent"] || "");
    res.json({ success: true });
  } catch (err) {
    res.status(400).json({ error: err.message || "Failed to save push subscription" });
  }
});

router.post("/push/unsubscribe", requireAuth, async (req, res) => {
  try {
    await removePushSubscription(req.user.uid, req.body?.endpoint);
    res.json({ success: true });
  } catch (err) {
    res.status(400).json({ error: err.message || "Failed to remove push subscription" });
  }
});

router.post("/push/test", requireAuth, async (req, res) => {
  if (!isPushConfigured()) {
    return res.status(400).json({ error: "Web Push is not configured on the server (missing VAPID keys)." });
  }
  const result = await sendPushToUser(req.user.uid, {
    title: "PaperBull",
    body: "Device notifications are active! You'll see trade & agent alerts here.",
    url: "/settings",
    tag: "paperbull-test",
  });
  res.json({ success: result.sent > 0, ...result });
});

export default router;
