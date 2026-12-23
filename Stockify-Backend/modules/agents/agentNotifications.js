import { db as sql } from "../../db/sql.js";
import redis from "../../cache/redisClient.js";
import { sendNotification } from "../../kafka/index.js";
import { sendPushToUser } from "../notifications/webPush.service.js";

/**
 * Send an AEGIS autonomous agent notification across:
 *   1. In-app real-time WebSocket toast (Redis `IN_APP_ALERT`)
 *   2. External channels (Kafka `notifications.incoming` → Email / WhatsApp / Telegram)
 * Respects the user's unified notify_email / notify_whatsapp / notify_telegram flags.
 * Never throws so agent execution is never interrupted by notification issues.
 */
export async function notifyAgentEvent({
  userId,
  agentId,
  agentName,
  eventType,
  title,
  message,
  symbol,
  side,
  quantity,
  price,
  status,
}) {
  try {
    const payload = {
      userId,
      user_id: userId,
      agentId: agentId ? String(agentId) : undefined,
      agentName: agentName || "AEGIS Agent",
      stockName: symbol || agentName || "AEGIS Agent",
      category: "AEGIS_AGENT",
      type: eventType || "AEGIS_AGENT_UPDATE",
      title,
      message,
      symbol,
      side,
      quantity,
      price,
      status,
      timestamp: new Date().toISOString(),
    };

    try {
      const userRes = await sql.query(
        `SELECT id, name, email, "Mobile", telegram_chat_id,
                notify_email, notify_whatsapp, notify_telegram
         FROM users WHERE uid = $1 LIMIT 1`,
        [userId]
      );
      if (userRes.rows.length > 0) {
        const u = userRes.rows[0];
        payload.name = u.name || "Trader";
        if (u.email) payload.email = u.email;
        if (u.Mobile) {
          payload.mobile = u.Mobile;
          payload.whatsapp_number = u.Mobile;
        }
        if (u.telegram_chat_id) payload.telegram_chat_id = u.telegram_chat_id;
        payload.notify_email = u.notify_email !== false;
        payload.notify_whatsapp = u.notify_whatsapp !== false;
        payload.notify_telegram = u.notify_telegram !== false;
      }
    } catch (dbErr) {
      console.warn("[AgentNotify] Failed to load user contact:", dbErr.message);
    }

    try {
      if (redis) {
        await redis.publish("IN_APP_ALERT", JSON.stringify(payload));
      }
    } catch (redisErr) {
      console.warn("[AgentNotify] Redis IN_APP_ALERT publish failed:", redisErr.message);
    }

    try {
      await sendNotification(payload);
    } catch (kafkaErr) {
      console.warn("[AgentNotify] Kafka notification publish failed:", kafkaErr.message);
    }

    // Native OS / mobile push notification bar (Windows / Android / iOS)
    try {
      await sendPushToUser(userId, {
        title: title || `${agentName || "AEGIS Agent"} · Update`,
        body: message || "Agent event recorded.",
        symbol,
        url: "/aegis",
        tag: `agent-${agentId || "update"}`,
        actionLabel: status === "PENDING_APPROVAL" ? "Review & Approve" : "Open Agent",
        requireInteraction: status === "PENDING_APPROVAL" || status === "FAILED" || status === "REJECTED",
      });
    } catch (pushErr) {
      console.warn("[AgentNotify] Web Push send failed:", pushErr.message);
    }
  } catch (err) {
    console.warn("[AgentNotify] Unexpected notification error:", err.message);
  }
}
