import { isDeepStrictEqual } from "node:util";
import { createHoldingCache, quoteFromTick, snapshotLifetime, ticker, valueHoldings } from "./holdingSnapshots.js";

export function createHoldingStream(db, feed) {
  const cache = createHoldingCache(db);
  const users = new Map();
  const watchers = new Map();
  const dirty = new Set();
  let flushTimer, detach;

  function onTick(tick) {
    if (!tick?.symbol) return;
    const symbol = ticker(tick.symbol);
    const interested = watchers.get(symbol);
    if (!interested) return;
    const quote = quoteFromTick(tick);
    if (quote.price == null) return;
    for (const user of interested) {
      const pending = user.pending.get(symbol);
      if (pending && pending.timestamp > quote.timestamp) continue;
      if (user.waitingForClose.has(symbol) && quote.previousClose) {
        user.waitingForClose.delete(symbol);
        user.needsSnapshot = true;
      }
      user.pending.set(symbol, {symbol, ...quote});
      dirty.add(user);
    }
    flushTimer ??= setTimeout(() => {
      flushTimer = undefined;
      for (const user of dirty) {
        if (user.needsSnapshot && user.rows) {
          sendSnapshot(user, user.listeners);
          continue;
        }
        const quotes = [...user.pending.values()];
        user.pending.clear();
        for (const send of user.listeners) send("HOLDINGS_TICKS", quotes);
      }
      dirty.clear();
    }, 200);
  }

  function watch(user, symbols) {
    const added = [], removed = [];
    for (const symbol of user.symbols) {
      if (symbols.has(symbol)) continue;
      const set = watchers.get(symbol);
      set.delete(user);
      user.pending.delete(symbol);
      if (!set.size) {
        watchers.delete(symbol);
        removed.push(symbol);
      }
    }
    for (const symbol of symbols) {
      if (user.symbols.has(symbol)) continue;
      if (!watchers.has(symbol)) {
        watchers.set(symbol, new Set());
        added.push(symbol);
      }
      watchers.get(symbol).add(user);
    }
    user.symbols = symbols;
    if (removed.length) feed.unsubscribe(removed);
    if (added.length) feed.subscribe(added);
  }

  function sendSnapshot(user, listeners) {
    const payload = valueHoldings(user.rows, feed);
    if (listeners === user.listeners) {
      if (user.needsSnapshot) {
        const active = user.rows.filter(row => Number(row.quantity) > 0).map(row => ticker(row.symbol));
        watch(user, new Set([...active, ...user.waitingForClose]));
      }
      user.needsSnapshot = false;
      user.pending.clear();
      dirty.delete(user);
    }
    for (const send of listeners) send("HOLDINGS_UPDATE", payload);
  }

  async function refresh(user) {
    clearTimeout(user.timer);
    const version = ++user.version;
    let delay = snapshotLifetime;
    try {
      const rows = await cache.get(user.id);
      if (version !== user.version) return;
      const changed = !isDeepStrictEqual(user.rows, rows);
      user.rows = rows;
      const wasWaiting = user.waitingForClose?.size;
      user.waitingForClose = new Set(rows.filter(row => !Number(row.quantity) &&
        Number(row.net_qty) !== 0 && !quoteFromTick(feed.getTick(row.symbol)).previousClose
      ).map(row => ticker(row.symbol)));
      const symbols = new Set(rows.filter(row => Number(row.quantity) > 0).map(row => ticker(row.symbol)));
      for (const symbol of user.waitingForClose) symbols.add(symbol);
      watch(user, symbols);
      if (changed || user.needsSnapshot || (wasWaiting && !user.waitingForClose.size)) {
        sendSnapshot(user, user.listeners);
      }
      // The feed publishes fallback results as ordinary ticks, shared across users.
      const missing = [...symbols].filter(s => user.waitingForClose.has(s) || !quoteFromTick(feed.getTick(s)).price);
      if (missing.length) void feed.fetchYahooPrices(missing);
    } catch (err) {
      console.error("Holdings refresh failed:", err.message);
      delay = 5000;
    } finally {
      if (version === user.version) {
        user.timer = setTimeout(() => refresh(user), delay);
        user.timer.unref();
      }
    }
  }

  function subscribe(userId, send) {
    const id = String(userId);
    let user = users.get(id);
    if (!user) {
      user = {id, listeners: new Set(), pending: new Map(), symbols: new Set(), version: 0};
      users.set(id, user);
      detach ??= feed.onTick(onTick);
      user.listeners.add(send);
      void refresh(user);
    } else {
      user.listeners.add(send);
      if (user.rows) sendSnapshot(user, [send]);
    }
    return () => {
      if (!user.listeners.delete(send) || user.listeners.size) return;
      user.version++;
      clearTimeout(user.timer);
      dirty.delete(user);
      watch(user, new Set());
      users.delete(id);
      if (!users.size) {
        detach();
        detach = undefined;
      }
    };
  }

  function invalidate(userId) {
    if (userId == null) return;
    cache.invalidate(userId);
    const user = users.get(String(userId));
    if (user) {
      user.rows = undefined;
      void refresh(user);
    }
  }
  // Legacy event streams expect a full valuation, even for a price-only update.
  function subscribeSse(userId, write) {
    let timer;
    const release = subscribe(userId, (type, data) => {
      if (type === "HOLDINGS_UPDATE") {
        clearTimeout(timer);
        timer = undefined;
        write(data);
      } else {
        timer ??= setTimeout(() => {
          timer = undefined;
          const rows = users.get(String(userId))?.rows;
          if (rows) write(valueHoldings(rows, feed));
        }, 15000);
      }
    });
    return () => {
      clearTimeout(timer);
      release();
    };
  }

  return { subscribe, subscribeSse, invalidate, get: cache.get };
}
