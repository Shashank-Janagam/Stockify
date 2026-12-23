import * as webpush from "web-push";
import { db } from "../../db/sql.js";

const VAPID_PUBLIC_KEY = (process.env.VAPID_PUBLIC_KEY || "").trim();
const VAPID_PRIVATE_KEY = (process.env.VAPID_PRIVATE_KEY || "").trim();
const VAPID_SUBJECT = (process.env.VAPID_SUBJECT || "mailto:admin@stockifyindia.app").trim();

const configured = Boolean(VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY);

if (configured) {
  try {
    webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
    console.log("✅ Web Push (VAPID) initialized.");
  } catch (err) {
    console.warn("⚠️ Web Push VAPID initialization failed:", err.message);
  }
} else {
  console.warn("ℹ️ Web Push disabled (set VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY to enable OS notifications).");
}

export function isPushConfigured() {
  return configured;
}

export function getVapidPublicKey() {
  return VAPID_PUBLIC_KEY || null;
}

export async function savePushSubscription(uid, subscription, userAgent = "") {
  if (!subscription?.endpoint || !subscription?.keys?.p256dh || !subscription?.keys?.auth) {
    throw new Error("Invalid push subscription object");
  }
  const userRes = await db.query(`SELECT id FROM users WHERE uid = $1 LIMIT 1`, [uid]);
  if (userRes.rows.length === 0) {
    throw new Error("User not found");
  }
  const userId = userRes.rows[0].id;
  await db.query(
    `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, user_agent)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (endpoint) DO UPDATE SET
       user_id = EXCLUDED.user_id,
       p256dh = EXCLUDED.p256dh,
       auth = EXCLUDED.auth,
       user_agent = EXCLUDED.user_agent,
       last_used_at = NOW()`,
    [
      userId,
      subscription.endpoint,
      subscription.keys.p256dh,
      subscription.keys.auth,
      String(userAgent || "").slice(0, 255),
    ]
  );
  return { saved: true };
}

export async function removePushSubscription(uid, endpoint) {
  const userRes = await db.query(`SELECT id FROM users WHERE uid = $1 LIMIT 1`, [uid]);
  if (userRes.rows.length === 0) return { removed: false };
  const userId = userRes.rows[0].id;
  if (endpoint) {
    await db.query(`DELETE FROM push_subscriptions WHERE user_id = $1 AND endpoint = $2`, [userId, endpoint]);
  } else {
    await db.query(`DELETE FROM push_subscriptions WHERE user_id = $1`, [userId]);
  }
  return { removed: true };
}

const DEFAULT_LOGO = "https://mystockifyassets.blob.core.windows.net/assets/logos/pbbg.png";
const AZURE_BLOB_BASE = "https://mystockifyassets.blob.core.windows.net/assets";

const KNOWN_AZURE_LOGOS = {
  "^NSEI": `${AZURE_BLOB_BASE}/%5ENSEI.webp`,
  "^BSESN": `${AZURE_BLOB_BASE}/%5EBSESN.webp`,
  "^NSEBANK": `${AZURE_BLOB_BASE}/%5ENSEBANK.webp`,
  "^CNXIT": `${AZURE_BLOB_BASE}/%5ECNXIT.webp`,
  "^CNXFIN": `${AZURE_BLOB_BASE}/%5ECNXFIN.webp`,
  NIFTY: `${AZURE_BLOB_BASE}/%5ENSEI.webp`,
  NIFTY50: `${AZURE_BLOB_BASE}/%5ENSEI.webp`,
  SENSEX: `${AZURE_BLOB_BASE}/%5EBSESN.webp`,
  BANKNIFTY: `${AZURE_BLOB_BASE}/%5ENSEBANK.webp`,
  NIFTYBANK: `${AZURE_BLOB_BASE}/%5ENSEBANK.webp`,
  FINNIFTY: `${AZURE_BLOB_BASE}/%5ECNXFIN.webp`,
  TCS: `${AZURE_BLOB_BASE}/TCS.webp`,
  RELIANCE: `${AZURE_BLOB_BASE}/RELIANCE.png`,
  INFY: `${AZURE_BLOB_BASE}/INFY.png`,
  SBIN: `${AZURE_BLOB_BASE}/SBIN.png`,
  HDFCBANK: `${AZURE_BLOB_BASE}/HDFCBANK.png`,
  ITC: `${AZURE_BLOB_BASE}/ITC.png`,
};

const KNOWN_DOMAINS = {
  ICICIBANK: "https://www.icicibank.com",
  KOTAKBANK: "https://www.kotak.com",
  AXISBANK: "https://www.axisbank.com",
  INDUSINDBK: "https://www.indusind.com",
  BAJFINANCE: "https://www.bajajfinserv.in",
  BAJAJFINSV: "https://www.bajajfinserv.in",
  JIOFIN: "https://www.jfs.in",
  HCLTECH: "https://www.hcltech.com",
  WIPRO: "https://www.wipro.com",
  TECHM: "https://www.techmahindra.com",
  LT: "https://www.larsentoubro.com",
  MARUTI: "https://www.marutisuzuki.com",
  TMPV: "https://www.tatamotors.com",
  TMCV: "https://www.tatamotors.com",
  TATAMOTORS: "https://www.tatamotors.com",
  TATASTEEL: "https://www.tatasteel.com",
  TATAPOWER: "https://www.tatapower.com",
  TATACONSUM: "https://www.tataconsumer.com",
  BHARTIARTL: "https://www.airtel.in",
  SUNPHARMA: "https://www.sunpharma.com",
  HINDUNILVR: "https://www.hul.co.in",
  ASIANPAINT: "https://www.asianpaints.com",
  TITAN: "https://www.titancompany.in",
  ONGC: "https://www.ongcindia.com",
  NTPC: "https://www.ntpc.co.in",
  POWERGRID: "https://www.powergrid.in",
  COALINDIA: "https://www.coalindia.in",
  ADANIENT: "https://www.adanienterprises.com",
  ADANIPORTS: "https://www.adaniports.com",
  SWIGGY: "https://www.swiggy.com",
  ZOMATO: "https://www.eternal.com",
  ETERNAL: "https://www.eternal.com",
  MRF: "https://www.mrftyres.com",
};

export function resolveStockLogoUrl(symbol) {
  if (!symbol) return DEFAULT_LOGO;
  const clean = String(symbol).toUpperCase().replace(/\.(NS|BO)$/i, "").trim();
  if (KNOWN_AZURE_LOGOS[clean]) return KNOWN_AZURE_LOGOS[clean];
  if (KNOWN_DOMAINS[clean]) {
    return `https://t2.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=${encodeURIComponent(KNOWN_DOMAINS[clean])}&size=128`;
  }
  return DEFAULT_LOGO;
}

export async function sendPushToUser(
  uid,
  {
    title,
    body,
    symbol,
    url = "/dashboard",
    tag,
    icon,
    actionLabel = "Open",
    requireInteraction = false,
    actions,
    data = {},
  }
) {
  if (!configured || !uid) return { sent: 0, failed: 0 };

  let subs = [];
  try {
    const isNumericId = typeof uid === "number" || /^\d+$/.test(String(uid));
    const res = await db.query(
      isNumericId
        ? `SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = $1`
        : `SELECT ps.id, ps.endpoint, ps.p256dh, ps.auth
           FROM push_subscriptions ps
           JOIN users u ON u.id = ps.user_id
           WHERE u.uid = $1`,
      [isNumericId ? Number(uid) : uid]
    );
    subs = res.rows;
  } catch (err) {
    console.warn("[WebPush] Failed to query subscriptions:", err.message);
    return { sent: 0, failed: 0 };
  }

  if (subs.length === 0) return { sent: 0, failed: 0 };

  const resolvedIcon = icon || resolveStockLogoUrl(symbol);
  const payload = JSON.stringify({
    title: title || "PaperBull",
    body: body || "",
    icon: resolvedIcon,
    badge: DEFAULT_LOGO,
    tag: tag || undefined,
    timestamp: Date.now(),
    requireInteraction: Boolean(requireInteraction),
    actionLabel,
    actions: Array.isArray(actions) ? actions : undefined,
    data: { url, symbol, ...data },
  });

  let sent = 0;
  let failed = 0;
  await Promise.all(
    subs.map(async (sub) => {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth },
          },
          payload,
          { TTL: 3600 }
        );
        sent += 1;
        await db.query(`UPDATE push_subscriptions SET last_used_at = NOW() WHERE id = $1`, [sub.id]).catch(() => {});
      } catch (err) {
        failed += 1;
        // Remove expired / unsubscribed endpoints automatically
        if (err.statusCode === 404 || err.statusCode === 410) {
          await db.query(`DELETE FROM push_subscriptions WHERE id = $1`, [sub.id]).catch(() => {});
        } else {
          console.warn("[WebPush] Send error:", err.statusCode || err.message);
        }
      }
    })
  );

  return { sent, failed };
}
