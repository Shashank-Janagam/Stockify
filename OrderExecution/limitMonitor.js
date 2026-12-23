import "dotenv/config";
import { readFileSync } from "node:fs";
import { getKafkaProducer, sendOrder, disconnectProducer } from "../Kafka-communication/index.js";
import db from "./db/sql.js";
import redis from "./cache/redisClient.js";
import { createLimitFeed } from "./services/limitFeed.js";
import { startLimitMatcher } from "./services/limitMatcher.js";

const instruments = JSON.parse(readFileSync(new URL("../Upstox-Backend/subscriptions.json", import.meta.url), "utf8"));
const subscriber = redis.duplicate({ enableReadyCheck: false });
subscriber.on("error", err => console.warn("Limit subscriber:", err.message));
let matcher;
const feed = createLimitFeed({
  redis, subscriber, instruments: Array.isArray(instruments) ? instruments : instruments.instruments,
  onChange: id => matcher?.change(id),
  onReconnect: () => matcher?.refresh()
});

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  await matcher?.stop();
  await feed.close();
  await Promise.allSettled([db.end(), redis.quit(), disconnectProducer()]);
}

try {
  await getKafkaProducer("limit-monitor");
  await feed.start();
  matcher = startLimitMatcher({ db, feed, publish: sendOrder });
  await matcher.ready;
  console.log("[Limit monitor] Listening for price ticks and order changes");
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
} catch (error) {
  console.error("[Limit monitor] Startup failed:", error.message);
  process.exit(1);
}
