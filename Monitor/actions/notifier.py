"""
actions/notifier.py
───────────────────
Dispatches live indicator alerts to external channels:
  • Telegram Bot
  • Twilio WhatsApp
  • Webhook (optional)

Non-blocking: all external HTTP calls run asynchronously with timeouts.
If a channel fails or credentials are missing, it logs a warning without
interrupting the core monitoring event loop.
"""

import os
import json
import logging
import asyncio
import smtplib
import urllib.request
import urllib.parse
from email.mime.text import MIMEText
from email.mime.multipart import MIMEMultipart
from datetime import datetime

log = logging.getLogger(__name__)

TELEGRAM_BOT_TOKEN = os.getenv("TELEGRAM_BOT_TOKEN", "")
TELEGRAM_CHAT_ID   = os.getenv("TELEGRAM_CHAT_ID", "")

TWILIO_ACCOUNT_SID   = os.getenv("TWILIO_ACCOUNT_SID", "")
TWILIO_AUTH_TOKEN    = os.getenv("TWILIO_AUTH_TOKEN", "")
TWILIO_WHATSAPP_FROM = os.getenv("TWILIO_WHATSAPP_FROM", "+14155238886")

SMTP_HOST = os.getenv("SMTP_HOST", "")
SMTP_PORT = int(os.getenv("SMTP_PORT", 587))
SMTP_USER = os.getenv("SMTP_USER", "")
SMTP_PASS = os.getenv("SMTP_PASS", "")
SMTP_FROM = os.getenv("SMTP_FROM", os.getenv("SMTP_USER", "alerts@paperbull.app"))
DEFAULT_ALERT_EMAIL = os.getenv("DEFAULT_ALERT_EMAIL", "")
DEFAULT_WHATSAPP_NUMBER = os.getenv("DEFAULT_WHATSAPP_NUMBER", "+919573986621")
BACKEND_URL = os.getenv("BACKEND_URL", os.getenv("STOCKIFY_API_URL", "http://localhost:4000"))
REDIS_URL   = os.getenv("REDIS_URL", "")


async def publish_alert_to_redis(payload: dict) -> bool:
    """
    Publish alert directly to Redis channel 'IN_APP_ALERT' for real-time WebSocket broadcast.
    """
    if not REDIS_URL:
        return False
    try:
        import redis.asyncio as aioredis
        client = aioredis.from_url(REDIS_URL, decode_responses=True)
        await client.publish("IN_APP_ALERT", json.dumps(payload))
        await client.aclose()
        log.info(f"[Notifier] 🔔 Direct In-App alert published to Redis for {payload.get('symbol')}")
        return True
    except Exception as e:
        log.debug(f"[Notifier] Direct Redis publish warning: {e}")
        return False


async def publish_alert_to_kafka(payload: dict) -> bool:
    """
    Publishes an alert notification event to Kafka via the Stockify-Backend
    producer endpoint (/api/notifications/publish).
    The Notification Service consumes from Kafka topic "notifications.incoming"
    and handles external delivery (WhatsApp, Telegram, EmailJS).
    """
    url = f"{BACKEND_URL}/api/notifications/publish"

    def _post():
        req = urllib.request.Request(
            url,
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            return resp.status in (200, 201)

    try:
        loop = asyncio.get_event_loop()
        ok = await loop.run_in_executor(None, _post)
        if ok:
            log.info(f"[Notifier] 🚀 Published alert for {payload.get('symbol')} to Kafka (Topic: notifications.incoming)")
        return ok
    except Exception as e:
        log.warning(f"[Notifier] Failed to publish alert to Kafka via {url}: {e}")
        return False


# ── Formatting Helpers ────────────────────────────────────────────────────────

def format_telegram_alert(
    symbol: str,
    price: float | None,
    strategy_name: str,
    reason: str,
    indicators: dict,
    timestamp: float | None = None,
) -> str:
    """Format a clean, readable Markdown message for Telegram."""
    dt_str = datetime.fromtimestamp(timestamp).strftime("%H:%M:%S IST, %d %b %Y") if timestamp else datetime.now().strftime("%H:%M:%S IST")
    price_str = f"₹{price:,.2f}" if price else "N/A"

    # Build key indicator summary
    ind_lines = []
    for k, v in list(indicators.items())[:6]:
        if v is not None:
            ind_lines.append(f"• `{k}`: *{v}*")
    ind_text = "\n".join(ind_lines) if ind_lines else "• _N/A_"

    return (
        f"🚨 *STOCKIFY MONITOR ALERT* 🚨\n\n"
        f"📈 *Symbol:* `{symbol}`\n"
        f"💰 *Trigger Price:* *{price_str}*\n"
        f"⚙️ *Strategy:* _{strategy_name}_\n"
        f"⏰ *Time:* {dt_str}\n\n"
        f"🎯 *Trigger Reason:*\n"
        f"> {reason}\n\n"
        f"📊 *Indicators Snapshot:*\n"
        f"{ind_text}\n\n"
        f"⚡ _Generated automatically by Stockify Indicator Engine_"
    )


def format_whatsapp_alert(symbol: str, price: float | None, reason: str) -> str:
    price_str = f"₹{price:,.2f}" if price else ""
    return (
        f"🚨 *PaperBull Alert: {symbol}* 🚨\n"
        f"Price: {price_str}\n"
        f"Reason: {reason}\n"
        f"Time: {datetime.now().strftime('%H:%M:%S IST')}"
    )


def format_email_alert(
    symbol: str,
    price: float | None,
    strategy_name: str,
    reason: str,
    indicators: dict,
    timestamp: float | None = None,
) -> str:
    price_str = f"₹{price:,.2f}" if price else "N/A"
    dt_str = datetime.fromtimestamp(timestamp).strftime("%H:%M:%S IST, %d %b %Y") if timestamp else datetime.now().strftime("%H:%M:%S IST")
    
    ind_html = "".join([f"<li><strong>{k}:</strong> {v}</li>" for k, v in list(indicators.items())[:6] if v is not None]) or "<li>N/A</li>"

    return f"""<!DOCTYPE html>
<html>
<head><meta charset="utf-8"></head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background-color: #f8fafc; padding: 24px; color: #0f172a; margin: 0;">
  <div style="max-width: 560px; margin: 0 auto; background: #ffffff; border-radius: 14px; border: 1px solid #e2e8f0; overflow: hidden; box-shadow: 0 4px 12px rgba(0,0,0,0.05);">
    <div style="background: #059669; padding: 18px 24px; color: #ffffff;">
      <h2 style="margin: 0; font-size: 20px;">🚨 PaperBull Stock Alert: {symbol}</h2>
      <p style="margin: 4px 0 0 0; font-size: 13px; opacity: 0.9;">Real-Time Price & Indicator Trigger</p>
    </div>
    <div style="padding: 24px;">
      <p style="font-size: 15px; margin-top: 0;">An alert has triggered for <strong>{symbol}</strong> according to your watcher rule: <em>{strategy_name}</em>.</p>
      <div style="background: #f1f5f9; border-left: 4px solid #059669; padding: 14px 16px; border-radius: 6px; margin: 18px 0;">
        <div style="font-size: 13px; color: #475569;">Trigger Price</div>
        <div style="font-size: 24px; font-weight: 700; color: #0f172a;">{price_str}</div>
        <div style="margin-top: 8px; font-size: 13px; color: #1e293b;"><strong>Reason:</strong> {reason}</div>
        <div style="margin-top: 4px; font-size: 12px; color: #64748b;">Time: {dt_str}</div>
      </div>
      <h4 style="margin: 16px 0 8px 0; font-size: 13px; color: #475569; text-transform: uppercase;">Technical Indicators</h4>
      <ul style="font-size: 13px; line-height: 1.6; color: #334155; padding-left: 20px; margin: 0;">
        {ind_html}
      </ul>
      <div style="margin-top: 24px; padding-top: 16px; border-top: 1px solid #e2e8f0; font-size: 12px; color: #94a3b8; text-align: center;">
        Sent automatically by PaperBull Live Monitor based on your notification preferences.
      </div>
    </div>
  </div>
</body>
</html>"""



# ── Unified Dispatcher (Kafka + In-App WebSocket ONLY) ─────────────────────────

class Notifier:
    """Dispatches alerts ONLY to Kafka topic 'notifications.incoming' and Redis in-app toast."""

    async def dispatch_alert(
        self,
        symbol: str,
        price: float | None,
        strategy_name: str,
        reason: str,
        indicators: dict,
        actions_config: dict | None = None,
        timestamp: float | None = None,
    ):
        actions = actions_config or {}
        channels = actions.get("notify", [])
        tasks = []

        # Build alert payload for Kafka
        alert_payload = {
            "type": "ALERT",
            "category": "ALERT",
            "symbol": symbol,
            "stockName": actions.get("stock_name") or symbol,
            "price": price,
            "strategy_name": strategy_name,
            "strategyName": strategy_name,
            "reason": reason,
            "indicators": indicators,
            "userId": actions.get("user_id"),
            "timestamp": timestamp or datetime.utcnow().isoformat(),
            "notify_email": "email" in channels or actions.get("notify_email", False),
            "notify_whatsapp": "whatsapp" in channels or actions.get("notify_whatsapp", False),
            "notify_telegram": "telegram" in channels or actions.get("notify_telegram", False),
            "email": actions.get("email") or DEFAULT_ALERT_EMAIL or None,
            "mobile": actions.get("whatsapp_number") or actions.get("mobile") or DEFAULT_WHATSAPP_NUMBER,
            "whatsapp_number": actions.get("whatsapp_number") or actions.get("mobile") or DEFAULT_WHATSAPP_NUMBER,
            "telegram_chat_id": actions.get("telegram_chat_id") or TELEGRAM_CHAT_ID or None,
            "subject": f"🚨 PaperBull Alert: {symbol} @ ₹{price:,.2f}" if price else f"🚨 PaperBull Alert: {symbol}",
        }

        # Publish ONLY via Kafka (consumed exclusively by notification_service) and Redis (in-app WebSocket toast)
        tasks.append(publish_alert_to_kafka(alert_payload))
        tasks.append(publish_alert_to_redis(alert_payload))

        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)


notifier = Notifier()
