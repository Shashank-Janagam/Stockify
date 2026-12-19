require('dotenv').config();
const { Worker } = require('bullmq');
const twilio = require('twilio');
const emailjs = require('@emailjs/nodejs');
const fs = require('fs');
const path = require('path');

// ─── Kafka Library Loader ─────────────────────────────────
let kafkaLib = null;
try {
  kafkaLib = require('../Kafka-communication/index.cjs');
} catch (e1) {
  try {
    kafkaLib = require('./Kafka-communication/index.cjs');
  } catch (e2) {
    console.warn('[Notification Service] Kafka-communication library not found locally or in parent directory.');
  }
}

// ─── Twilio ─────────────────────────────────────────────
let twilioClient = null;
if (process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN) {
  twilioClient = twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);
}

function formatTwilioWhatsAppNumber(mobile) {
  if (!mobile) return null;
  let digits = String(mobile).replace(/\D/g, '');
  if (digits.startsWith('0') && digits.length === 11) {
    digits = digits.slice(1);
  }
  if (digits.length === 10) {
    digits = '91' + digits; // Default India
  }
  return `whatsapp:+${digits}`;
}

// ─── Deduplication Cache (prevents duplicate notifications within 30s) ────
const recentNotifications = new Map();
const DEDUP_WINDOW_MS = 30_000;

function isDuplicateNotification(body) {
  const cat = body.category || body.type || 'REGULAR';
  const sym = (body.symbol || 'STOCK').replace(/\.NS$/i, '').toUpperCase();
  const detail = body.reason || body.orderId || `${body.side || ''}_${body.quantity || ''}_${body.PricePerShare || body.price || ''}`;
  const dest = body.email || body.mobile || body.telegram_chat_id || 'default';
  const key = `${cat}:${sym}:${detail}:${dest}`;

  const now = Date.now();
  // Clean expired keys occasionally
  if (recentNotifications.size > 200) {
    for (const [k, ts] of recentNotifications.entries()) {
      if (now - ts > DEDUP_WINDOW_MS) recentNotifications.delete(k);
    }
  }

  const lastSent = recentNotifications.get(key);
  if (lastSent && (now - lastSent) < DEDUP_WINDOW_MS) {
    return true;
  }
  recentNotifications.set(key, now);
  return false;
}

// ─── Core processor ─────────────────────────────────────
async function processNotification(job) {
  const body = job.data;

  if (body && isDuplicateNotification(body)) {
    console.log(`[Job ${job.id}] Skipping duplicate notification for ${body.symbol} (${body.category || 'REGULAR'}) within 30s window.`);
    return;
  }

  // Enrich with system defaults if alert was emitted without contact info
  if (!body.mobile && (body.whatsapp_number || process.env.DEFAULT_WHATSAPP_NUMBER || '+919573986621')) {
    body.mobile = body.whatsapp_number || process.env.DEFAULT_WHATSAPP_NUMBER || '+919573986621';
  }
  if (!body.email && process.env.DEFAULT_ALERT_EMAIL) {
    body.email = process.env.DEFAULT_ALERT_EMAIL;
  }

  if (!body || (!body.mobile && !body.email && !body.telegram_chat_id && !process.env.TELEGRAM_CHAT_ID)) {
    console.warn(`[Job ${job.id}] Skipping — no contact destinations (mobile, email, or telegram) in payload.`);
    return;
  }

  console.log(`[Job ${job.id}] Processing notification for ${body.name} (${body.symbol}) [Category: ${body.category || 'REGULAR'}]`);

  const symbolClean = (body.symbol || 'STOCK').replace('.NS', '');
  const formattedPrice = Number(body.PricePerShare || body.price || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 });
  const logoUrl = `https://mystockifyassets.blob.core.windows.net/assets/${symbolClean}.png`;
  const promises = [];

  // ── 1. WhatsApp via Twilio ───────────────────────────
  if (body.notify_whatsapp !== false && twilioClient) {
    promises.push((async () => {
      try {
        const toWhatsApp = formatTwilioWhatsAppNumber(body.mobile);
        if (!toWhatsApp) {
          console.warn(`[Job ${job.id}] Skipping WhatsApp: Missing or invalid mobile number (${body.mobile})`);
          return;
        }

        let waTemplate = fs.readFileSync(path.join(__dirname, 'templates', 'whatsapp.txt'), 'utf8');

        let waText = waTemplate
          .replace(/{{NAME}}/g, body.name || 'User')
          .replace(/{{STATUS}}/g, body.status || 'EXECUTED')
          .replace(/{{SIDE}}/g, body.side || 'BUY')
          .replace(/{{STOCK_NAME}}/g, body.stockName || symbolClean)
          .replace(/{{QUANTITY}}/g, body.quantity || 1)
          .replace(/{{PRICE}}/g, formattedPrice)
          .replace(/{{ORDER_TYPE}}/g, body.order_type || 'MARKET')
          .replace(/{{INVESTMENT}}/g, body.totalValue || '0.00')
          .replace(/{{WALLET}}/g, Number(body.walletBalance || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 }));

        if (body.category === 'ALERT' || body.reason) {
          waText = `*PAPERBULL | PRICE ALERT*\n` +
            `------------------------\n` +
            `Hello ${body.name || 'Trader'},\n\n` +
            `*${body.stockName || symbolClean}* (\`${symbolClean}\`)\n` +
            `Current Price: *₹${formattedPrice}*\n\n` +
            `*Triggered Condition*\n` +
            `${body.reason || body.message || 'Price condition satisfied'}\n` +
            `------------------------\n` +
            `_PaperBull Live Monitor_`;
        }

        const fromNumber = `whatsapp:${process.env.TWILIO_WHATSAPP_FROM.replace(/^whatsapp:/, '')}`;
        console.log(`[Job ${job.id}] Sending WhatsApp to ${toWhatsApp} from ${fromNumber}...`);

        // Send text-only directly to eliminate Twilio Error 63019 (Media failed to download)
        await twilioClient.messages.create({
          from: fromNumber,
          to: toWhatsApp,
          body: waText
        });
        console.log(`[Job ${job.id}] ✅ WhatsApp sent successfully!`);
      } catch (err) {
        console.error(`[Job ${job.id}] ❌ WhatsApp Error [Code: ${err.code || 'N/A'}]:`, err.message);
        if (err.code === 63015 || err.code === 21608 || (err.message && (err.message.includes('From address') || err.message.includes('unverified')))) {
          console.warn(
            `\n⚠️ [Twilio WhatsApp Sandbox Action Required]\n` +
            `Your number (${body.mobile}) has not joined your Twilio WhatsApp Sandbox yet!\n` +
            `👉 To enable WhatsApp alerts on your phone:\n` +
            `1. Open WhatsApp on your phone.\n` +
            `2. Send your Twilio Sandbox join code (e.g. "join <sandbox-keyword>") to +1 415 523 8886.\n` +
            `3. Once Twilio replies "You are all set!", notifications will be delivered instantly.\n`
          );
        }
      }
    })());
  } else {
    console.warn(`[Job ${job.id}] Skipping WhatsApp: ${body.notify_whatsapp === false ? 'Disabled in user notification settings.' : 'Missing Twilio credentials.'}`);
  }

  // ── 2. Telegram ──────────────────────────────────────
  const targetTelegramChatId = body.telegram_chat_id || process.env.TELEGRAM_CHAT_ID;
  if (body.notify_telegram !== false && process.env.TELEGRAM_BOT_TOKEN && targetTelegramChatId) {
    promises.push((async () => {
      try {
        let tgTemplate = fs.readFileSync(path.join(__dirname, 'templates', 'telegram.txt'), 'utf8');

        let tgText = tgTemplate
          .replace(/{{NAME}}/g, body.name || 'User')
          .replace(/{{STATUS}}/g, body.status || 'EXECUTED')
          .replace(/{{SIDE}}/g, body.side || 'BUY')
          .replace(/{{STOCK_NAME}}/g, body.stockName || symbolClean)
          .replace(/{{QUANTITY}}/g, body.quantity || 1)
          .replace(/{{PRICE}}/g, formattedPrice)
          .replace(/{{ORDER_TYPE}}/g, body.order_type || 'MARKET')
          .replace(/{{INVESTMENT}}/g, body.totalValue || '0.00')
          .replace(/{{WALLET}}/g, Number(body.walletBalance || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 }));

        if (body.category === 'ALERT' || body.reason) {
          tgText = `*PaperBull Alert: ${symbolClean}*\n\n` +
            `Hello ${body.name || 'Trader'},\n\n` +
            `Condition: ${body.reason || body.message || 'Price condition satisfied'}\n` +
            `Current Price: ₹${formattedPrice}\n\n` +
            `Sent via PaperBull Monitor`;
        }

        console.log(`[Job ${job.id}] Sending Telegram to ${targetTelegramChatId}...`);
        let sent = false;
        try {
          const tgPhotoUrl = `https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendPhoto`;
          const photoRes = await fetch(tgPhotoUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: targetTelegramChatId,
              photo: logoUrl,
              caption: tgText,
              parse_mode: 'Markdown'
            })
          });
          if (photoRes.ok) {
            sent = true;
            console.log(`[Job ${job.id}] ✅ Telegram photo sent!`);
          }
        } catch (_) {}

        if (!sent) {
          const tgMsgUrl = `https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`;
          const msgRes = await fetch(tgMsgUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: targetTelegramChatId,
              text: tgText,
              parse_mode: 'Markdown'
            })
          });
          if (!msgRes.ok) {
            const errBody = await msgRes.text();
            throw new Error(`Telegram API Error: ${errBody}`);
          }
          console.log(`[Job ${job.id}] ✅ Telegram text sent!`);
        }
      } catch (err) {
        console.error(`[Job ${job.id}] Telegram Error:`, err.message);
      }
    })());
  } else {
    console.warn(`[Job ${job.id}] Skipping Telegram: ${body.notify_telegram === false ? 'Disabled in user notification settings.' : 'Missing bot token or Telegram Chat ID.'}`);
  }

  // ── 3. Email via EmailJS ─────────────────────────────
  if (body.notify_email !== false && process.env.EMAILJS_SERVICE_ID && process.env.EMAILJS_TEMPLATE_ID && process.env.EMAILJS_PUBLIC_KEY) {
    promises.push((async () => {
      try {
        const isAlert = body.category === 'ALERT' || Boolean(body.reason);
        const templateFile = isAlert ? 'alert_email.html' : 'email.html';
        let emailTemplate = fs.readFileSync(path.join(__dirname, 'templates', templateFile), 'utf8');

        emailTemplate = emailTemplate
          .replace(/{{NAME}}/g, body.name || 'Trader')
          .replace(/{{STATUS}}/g, body.status || (isAlert ? 'TRIGGERED' : 'EXECUTED'))
          .replace(/{{SIDE}}/g, body.side || (isAlert ? 'ALERT' : 'BUY'))
          .replace(/{{SYMBOL}}/g, symbolClean)
          .replace(/{{STOCK_NAME}}/g, body.stockName || symbolClean)
          .replace(/{{LOGO_URL}}/g, logoUrl)
          .replace(/{{QUANTITY}}/g, body.quantity || 1)
          .replace(/{{PRICE}}/g, formattedPrice)
          .replace(/{{ORDER_TYPE}}/g, body.order_type || (isAlert ? 'PRICE ALERT' : 'MARKET'))
          .replace(/{{INVESTMENT}}/g, body.totalValue || '0.00')
          .replace(/{{WALLET}}/g, Number(body.walletBalance || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 }))
          .replace(/{{REASON}}/g, body.reason || body.message || 'Price condition satisfied');

        console.log(`[Job ${job.id}] Sending Email (${isAlert ? 'Alert Template' : 'Trade Template'})...`);
        await emailjs.send(
          process.env.EMAILJS_SERVICE_ID,
          process.env.EMAILJS_TEMPLATE_ID,
          {
            message: emailTemplate,
            to_email: body.email || 'user@example.com',
            subject: body.subject || (isAlert ? `PaperBull Alert: ${symbolClean}` : 'PaperBull Trade Notification')
          },
          {
            publicKey: process.env.EMAILJS_PUBLIC_KEY,
            privateKey: process.env.EMAILJS_PRIVATE_KEY,
          }
        );
        console.log(`[Job ${job.id}] ✅ Email sent successfully!`);
      } catch (err) {
        console.error(`[Job ${job.id}] Email Error:`, err.message);
      }
    })());
  } else {
    console.warn(`[Job ${job.id}] Skipping Email: Missing EmailJS credentials.`);
  }

  await Promise.allSettled(promises);
  console.log(`[Job ${job.id}] ✅ All channels processed.`);
}

// ─── BullMQ Worker ───────────────────────────────────────
const worker = new Worker(
  'notifications',          // must match queue name in backend/queue/notificationQueue.js
  processNotification,
  {
    connection: { url: process.env.REDIS_URL },
    concurrency: 5,          // process up to 5 notifications in parallel
  }
);

worker.on('ready', () => {
  console.log('✅ BullMQ Notification Worker ready — listening on queue: notifications');
});

worker.on('completed', (job) => {
  console.log(`✅ Job ${job.id} completed successfully.`);
});

worker.on('failed', (job, err) => {
  console.error(`❌ Job ${job?.id} failed (attempt ${job?.attemptsMade}):`, err.message);
  if (job?.attemptsMade >= job?.opts?.attempts) {
    console.error(`💀 Job ${job?.id} exhausted all retries. Check job data:`, job?.data?.symbol);
  }
});

worker.on('error', (err) => {
  console.error('❌ Worker error:', err);
});

console.log('🚀 PaperBull Notification Worker starting...');
console.log('   Redis:', process.env.REDIS_URL ? process.env.REDIS_URL.replace(/:\/\/[^@]+@/, '://***@') : 'NOT SET');
console.log('   Channels: WhatsApp | Telegram | Email');
console.log('   Retries: 3x with exponential backoff (5s → 10s → 20s)');

// ─── Kafka orders.executed & orders.failed Consumer ────────
async function startNotificationKafkaConsumer() {
  if (!kafkaLib) {
    console.warn('[Notification Service] ⚠️ Skipping Kafka consumer initialization (library not loaded).');
    return;
  }

  const { TOPICS, createKafkaConsumer } = kafkaLib;
  const topicsToConsume = [
    TOPICS.ORDERS_EXECUTED,
    TOPICS.ORDERS_FAILED,
    TOPICS.NOTIFICATIONS_INCOMING || 'notifications.incoming',
  ];

  try {
    console.log(`[Notification Service] 🚀 Connecting Kafka consumer for topics: ${topicsToConsume.join(', ')} (1 partition)`);
    await createKafkaConsumer({
      groupId: 'notification-service-group',
      topics: topicsToConsume,
      fromBeginning: false,
      onMessage: async ({ topic, partition, key, payload }) => {
        if (!payload) return;

        const isAlert = topic === (TOPICS.NOTIFICATIONS_INCOMING || 'notifications.incoming') || payload.type === 'ALERT' || payload.category === 'ALERT';
        const isFailed = topic === TOPICS.ORDERS_FAILED || payload.status === 'FAILED';
        const isStoploss = payload.category === 'STOPLOSS' || payload.isStoploss;
        const isAegis = payload.category === 'AEGIS';

        console.log(`\n📥 [Notification Service] Kafka event: ${isAlert ? 'ALERT' : (payload.side || 'ORDER')} ${isFailed ? 'FAILED' : 'EXECUTED'} for ${payload.symbol} (Category: ${payload.category || (isAlert ? 'ALERT' : isStoploss ? 'STOPLOSS' : isAegis ? 'AEGIS' : 'REGULAR')})`);

        let subject = 'PaperBull Order Execution';
        if (isAlert) {
          subject = payload.subject || `🚨 PaperBull Alert: ${payload.symbol || 'Stock'}`;
        } else if (isFailed) {
          subject = `PaperBull Order Failed: ${payload.symbol || 'Stock'}`;
        } else if (isStoploss) {
          subject = `PaperBull Stoploss Executed: ${payload.symbol || 'Stock'}`;
        } else if (isAegis) {
          subject = `PaperBull Aegis AI Trade: ${payload.symbol || 'Stock'}`;
        }

        const jobLike = {
          id: `kafka-${payload.notificationId || payload.orderId || payload.tradeId || Date.now()}`,
          data: {
            ...payload,
            name: payload.name || payload.userContact?.name || 'Trader',
            mobile: payload.mobile || payload.whatsapp_number || payload.userContact?.mobile,
            email: payload.email || payload.userContact?.email,
            telegram_chat_id: payload.telegram_chat_id || payload.chat_id || payload.userContact?.telegramChatId,
            PricePerShare: payload.PricePerShare || payload.executionPrice || payload.price,
            totalValue: payload.totalValue || (payload.executionPrice && payload.quantity ? Number(payload.executionPrice) * Number(payload.quantity) : 0),
            walletBalance: payload.walletBalance || payload.walletBalanceAfter,
            order_type: payload.order_type || payload.productType || (isAlert ? 'SMART_ALERT' : 'MARKET'),
            status: isAlert ? 'TRIGGERED' : (isFailed ? 'FAILED' : (payload.status || 'EXECUTED')),
            category: payload.category || (isAlert ? 'ALERT' : isStoploss ? 'STOPLOSS' : isAegis ? 'AEGIS' : 'REGULAR'),
            stockName: payload.stockName || payload.name || payload.symbol,
            notify_email: payload.notify_email,
            notify_whatsapp: payload.notify_whatsapp,
            notify_telegram: payload.notify_telegram,
            subject: payload.subject || subject,
            reason: payload.reason,
            message: payload.message,
          },
        };

        await processNotification(jobLike);
      },
    });

    console.log(`[Notification Service] ✅ Kafka consumer active on topics "${topicsToConsume.join('", "')}".`);
  } catch (err) {
    console.error(`[Notification Service] ❌ Failed to start Kafka consumer:`, err.message);
  }
}

startNotificationKafkaConsumer();
