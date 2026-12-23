// Upstox publishes by instrument key. The simulator also publishes by ticker.
export function createLimitFeed({ redis, subscriber, instruments, onChange, onReconnect }) {
  const keys = new Map();
  for (const item of instruments) {
    const key = item.instrument_key || item.instrumentKey || item.key;
    if (key?.startsWith("NSE_EQ|") && item.symbol) keys.set(item.symbol.toUpperCase(), key);
  }
  const channels = new Map();
  const latest = new Map();
  const tracked = new Set();
  const serviceId = "limit-monitor-" + process.pid + "-" + Date.now();
  const warn = err => console.warn("Limit feed:", err.message);
  let listener;
  let closed = false;

  function control(action, symbols) {
    return redis.publish("upstox:control", JSON.stringify({ action, serviceId, symbols })).catch(warn);
  }

  function receive(channel, raw) {
    if (!raw || closed) return;
    let data;
    try { data = JSON.parse(raw); } catch { return; }
    if (channel === "LIMIT_CHANGED" || channel === "ORDER_EXECUTED" || channel === "ORDER_FAILED") {
      if (channel === "LIMIT_CHANGED" || data?.orderType === "Limit") onChange(data?.orderId);
      return;
    }
    const symbol = channels.get(channel);
    if (!symbol || !data || typeof data.symbol !== "string") return;
    const name = data.symbol.toUpperCase().replace(/\.NS$/, "");
    if (name !== symbol && name !== keys.get(symbol)) return;
    const timestamp = typeof data.timestamp === "number" && data.timestamp < 1e12
      ? data.timestamp * 1000 : new Date(data.timestamp).getTime();
    const price = Number(data.ltp ?? data.price);
    const previous = latest.get(symbol);
    if (!Number.isFinite(timestamp) || timestamp > Date.now() || !Number.isFinite(price) || price <= 0 ||
        previous?.timestamp > timestamp || (previous?.timestamp === timestamp && previous.ltp === price)) return;
    const tick = { symbol, timestamp, ltp: price };
    latest.set(symbol, tick);
    listener?.(tick);
  }

  async function snapshots(names) {
    for (let i = 0; i < names.length; i += 256) {
      const batch = names.slice(i, i + 256);
      const values = await redis.hmget("ticks:latest", ...batch);
      values.forEach((raw, j) => receive("ticks:" + batch[j], raw));
    }
  }

  function update(symbols, add) {
    const names = [];
    for (const symbol of symbols) {
      if (add === tracked.has(symbol)) continue;
      if (add) tracked.add(symbol);
      else {
        tracked.delete(symbol);
        latest.delete(symbol);
      }
      const key = keys.get(symbol);
      for (const name of key ? [symbol, key] : [symbol]) {
        names.push(name);
        if (add) channels.set("ticks:" + name, symbol);
        else channels.delete("ticks:" + name);
      }
    }
    if (!names.length) return;
    const topics = names.map(name => "ticks:" + name);
    if (add) {
      subscriber.subscribe(...topics).then(() => snapshots(names)).catch(warn);
      void control("subscribe", symbols);
    } else {
      subscriber.unsubscribe(...topics).catch(warn);
      void control("unsubscribe", symbols);
    }
  }

  subscriber.on("message", receive);
  const heartbeat = setInterval(() => {
    if (tracked.size) void control("heartbeat");
  }, 10000);
  heartbeat.unref();
  return {
    async start() {
      await subscriber.subscribe("LIMIT_CHANGED", "ORDER_EXECUTED", "ORDER_FAILED");
      await control("heartbeat");
      subscriber.on("ready", () => {
        if (closed) return;
        onReconnect();
        if (tracked.size) {
          subscriber.subscribe(...channels.keys()).then(() =>
            snapshots([...channels.keys()].map(channel => channel.slice(6)))).catch(warn);
          void control("subscribe", [...tracked]);
        }
      });
    },
    subscribe: symbols => update(symbols, true),
    unsubscribe: symbols => update(symbols, false),
    getTick: symbol => latest.get(symbol),
    onTick(fn) { listener = fn; return () => { listener = undefined; }; },
    async close() {
      closed = true;
      clearInterval(heartbeat);
      subscriber.off("message", receive);
      await control("unsubscribe_all");
      subscriber.disconnect();
    }
  };
}
