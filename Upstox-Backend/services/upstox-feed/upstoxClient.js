import { marketDepth, subscriptionMode } from "./marketDepth.js";
/**
 * upstoxClient.js
 *
 * Owns the single Upstox Market Data WebSocket connection.
 * - Decodes protobuf binary frames
 * - Calls publishTick() for every live tick
 * - Exposes subscribe() / unsubscribe() helpers for the control listener
 * - Auto-reconnects and re-subscribes all active keys from the registry
 */

import WebSocket from "ws";
import protobuf from "protobufjs";
import axios from "axios";
import path from "path";
import { fileURLToPath } from "url";
import { publishTick } from "./redisPublisher.js";
import { getAllActiveKeys, getSubscriptionRegistry } from "./symbolRegistry.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROTO_PATH = path.resolve(__dirname, "../../MarketDataFeedV3.proto");

let FeedResponseProto = null;
let _ws = null;
let _accessToken = null;

// stockMap is passed in from index.js (loaded from subscriptions.json)
let _stockMap = new Map();

// ── Throttled tick diagnostics ───────────────────────────────────────────────
let _tickCount = 0;
let _lastDiagLog = 0;
const DIAG_INTERVAL_MS = 5000; // log a sample tick summary every 5 s

export function setStockMap(map) {
  _stockMap = map;
}

export function setAccessToken(token) {
  _accessToken = token;
}

// ─── Protobuf ───────────────────────────────────────────────────────────────

export async function initProtobuf() {
  const root = await protobuf.load(PROTO_PATH);
  FeedResponseProto = root.lookupType(
    "com.upstox.marketdatafeederv3udapi.rpc.proto.FeedResponse"
  );
  console.log("✅ [upstoxClient] Protobuf schema loaded");
}

// ─── Upstox Auth ─────────────────────────────────────────────────────────────

async function getMarketFeedUrl() {
  const response = await axios.get(
    "https://api.upstox.com/v3/feed/market-data-feed/authorize",
    {
      headers: {
        Authorization: `Bearer ${_accessToken}`,
        Accept: "application/json",
      },
      timeout: 10000,
    }
  );
  return response.data.data.authorizedRedirectUri;
}

// ─── Subscribe / Unsubscribe helpers ─────────────────────────────────────────

const CHUNK_SIZE = 500;

const activeModes = new Map();

let subscriptionQueue = Promise.resolve();
export function subscribeKeys(instrumentKeys) {
  const next = subscriptionQueue.then(() => reconcileKeys(instrumentKeys));
  subscriptionQueue = next.catch(() => {});
  return next;
}

async function reconcileKeys(instrumentKeys) {
  const registry = await getSubscriptionRegistry();
  if (!_ws || _ws.readyState !== WebSocket.OPEN) return;
  const fullKeys = Object.entries(registry)
    .filter(([, services]) => subscriptionMode(services) === "full").map(([key]) => key)
    .sort((a, b) => Number(activeModes.get(b) === "full") - Number(activeModes.get(a) === "full") || a.localeCompare(b));
  const allowed = new Set(fullKeys.slice(0, 1500));
  if (fullKeys.length > 1500) console.warn("[Upstox] Full-depth subscription limit reached");
  const batches = new Map();
  for (const key of instrumentKeys) {
    if (!registry[key]?.length) continue;
    const desired = subscriptionMode(registry[key]);
    const mode = desired === "full" && allowed.has(key) ? "full" : "ltpc";
    const current = activeModes.get(key);
    if (mode === current) continue;
    const method = current ? "change_mode" : "sub";
    const group = method + ":" + mode;
    if (!batches.has(group)) batches.set(group, []);
    batches.get(group).push(key);

  }
  for (const [group, keys] of batches) {
    const [method, mode] = group.split(":");
    for (let i = 0; i < keys.length; i += CHUNK_SIZE) {
      const batch = keys.slice(i, i + CHUNK_SIZE);
      _ws.send(Buffer.from(JSON.stringify({
        guid: method + "_" + Date.now() + "_" + i,
        method, data: {mode, instrumentKeys: batch}
      })));
      for (const key of batch) activeModes.set(key, mode);
    }
  }
}

export function unsubscribeKeys(instrumentKeys) {
  const next = subscriptionQueue.then(() => sendUnsubscribe(instrumentKeys));
  subscriptionQueue = next.catch(() => {});
  return next;
}

function sendUnsubscribe(instrumentKeys) {
  for (const key of instrumentKeys) activeModes.delete(key);
  if (!_ws || _ws.readyState !== WebSocket.OPEN) return;
  for (let i = 0; i < instrumentKeys.length; i += CHUNK_SIZE) {
    const batch = instrumentKeys.slice(i, i + CHUNK_SIZE);
    _ws.send(
      Buffer.from(
        JSON.stringify({
          guid: `unsub_${Date.now()}_${Math.floor(i / CHUNK_SIZE)}`,
          method: "unsub",
          data: { mode: "ltpc", instrumentKeys: batch },
        })
      )
    );
    console.log(
      `📴 [upstoxClient] Unsubscribed batch (${batch.length} keys): ${batch.slice(0, 3).join(", ")}…`
    );
  }
}

// ─── Message decoder ─────────────────────────────────────────────────────────

function handleMessage(data) {
  try {
    const decoded = FeedResponseProto.decode(data);
    const parsed = FeedResponseProto.toObject(decoded, {
      longs: String,
      enums: String,
      bytes: String,
    });

    if (!parsed.feeds || Object.keys(parsed.feeds).length === 0) return;

    for (const [instrumentKey, feedData] of Object.entries(parsed.feeds)) {
      const stockInfo = _stockMap.get(instrumentKey) || {
        symbol: instrumentKey,
        name: instrumentKey,
      };

      const marketFF =
        feedData.fullFeed?.marketFF || feedData.fullFeed?.indexFF;
      const ltpData = marketFF?.ltpc || feedData.ltpc;
      const ohlc = marketFF?.marketOHLC;
      const daily = ohlc?.ohlc?.find(bar => bar.interval === "1d");
      const rawCurrentTs = Number(parsed.currentTs) || Date.now();
      const depthTimestamp = new Date(rawCurrentTs).toISOString();
      const lttMs = Number(ltpData?.ltt);
      // proto3 omits default enum 0 ("initial_feed") in toObject() without defaults: true.
      const isInitialFeed = decoded.type === 0 || parsed.type === "initial_feed";
      const tickTs = isInitialFeed && lttMs > 1e11 ? lttMs : rawCurrentTs;
      const timestamp = new Date(tickTs).toISOString();

      const ltp = ltpData?.ltp;
      const cp = ltpData?.cp;

      if (!ltp) continue;

      const tickPayload = {
        type: "LIVE_TICK",
        symbol: stockInfo.symbol,
        name: stockInfo.name,
        instrument_key: instrumentKey,
        ltp,
        prev_close: cp || null,
        open: daily?.open || null,
        high: daily?.high || null,
        low: daily?.low || null,
        close: daily?.close || null,
        timestamp,
        volume: marketFF?.vtt == null ? null : Number(marketFF.vtt),
        depth: marketDepth(marketFF, depthTimestamp),
      };

      publishTick(instrumentKey, tickPayload).catch((err) => {
        console.error(`❌ [upstoxClient] publishTick failed for ${instrumentKey}:`, err.message);
      });

      // Throttled diagnostic: log one sample tick every 5 s
      _tickCount++;
      const now = Date.now();
      if (now - _lastDiagLog >= DIAG_INTERVAL_MS) {
        _lastDiagLog = now;
        console.log(
          `📊 [upstoxClient] ${_tickCount} ticks received in last 5s | last: ${stockInfo.symbol} ₹${ltp}`
        );
        _tickCount = 0;
      }
    }
  } catch (err) {
    // ignore non-proto frames (Upstox sends text ping frames too)
    if (data?.length > 2) {
      console.warn(`⚠️ [upstoxClient] decode error (${data?.length} bytes):`, err.message);
    }
  }
}

// ─── Connect / Reconnect ─────────────────────────────────────────────────────

export async function startUpstoxFeed() {
  try {
    const wsUrl = await getMarketFeedUrl();
    console.log("🔑 [upstoxClient] Got authorized feed URL");

    _ws = new WebSocket(wsUrl);

    _ws.on("open", async () => {
      console.log("⚡ [upstoxClient] Connected to Upstox Market Data Feed");

      activeModes.clear();
      // Re-subscribe all keys currently in the Redis registry
      const activeKeys = await getAllActiveKeys();
      if (activeKeys.length > 0) {
        await subscribeKeys(activeKeys);
        console.log(
          `📋 [upstoxClient] Restored ${activeKeys.length} subscriptions from registry`
        );
      } else {
        console.log("📋 [upstoxClient] No active subscriptions in registry — waiting for services");
      }
    });

    _ws.on("message", handleMessage);

    _ws.on("error", (err) =>
      console.error("❌ [upstoxClient] WS error:", err.message)
    );

    _ws.on("close", (code, reason) => {
      console.log(
        `🔌 [upstoxClient] Disconnected (${code}: ${reason || "none"}). Reconnecting in 5s…`
      );
      setTimeout(startUpstoxFeed, 5000);
    });
  } catch (err) {
    console.error("❌ [upstoxClient] Failed to start feed:", err.message);
    console.log("⏳ [upstoxClient] Retrying in 10s…");
    setTimeout(startUpstoxFeed, 10000);
  }
}
