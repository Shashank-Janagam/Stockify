import { LimitBook } from "./limitBook.js";
import { freshQuoteTime } from "./quoteTime.js";

const pending = `SELECT o.id, o.user_id, s.symbol, o.side, o.quantity, o.price, o.sell_type,
    floor(extract(epoch FROM (o.created_at AT TIME ZONE 'Asia/Kolkata')) * 1000) AS placed_ms
  FROM orders o JOIN stocks s ON s.id=o.stock_id
  WHERE o.status='PENDING' AND o.order_type::text='LIMIT' AND o.price > 0`;

export async function expireIntradayLimits(db) {
  await db.query(`UPDATE orders SET status='CANCELLED', updated_at=NOW() AT TIME ZONE 'Asia/Kolkata'
    WHERE status='PENDING' AND order_type::text='LIMIT' AND sell_type='Intraday'
      AND created_at::date + TIME '15:15' <= (NOW() AT TIME ZONE 'Asia/Kolkata')`);
}

export function startLimitMatcher({ db, feed, publish }) {
  const book = new LimitBook();
  const retries = new Map();
  const changed = new Set();
  let stopped = false;
  let active;
  let full = false;
  let flush;
  let lastSweep = 0;
  let nextExpiry = 0;

  function match(tick) {
    if (stopped || !tick) return;
    const symbol = tick.symbol?.toUpperCase().replace(/\.NS$/, "");
    if (!book.symbols.has(symbol)) return;
    const quoteTime = freshQuoteTime(tick.timestamp);
    const price = Number(tick.ltp ?? tick.price);
    if (!quoteTime || !Number.isFinite(price) || price <= 0) return;
    for (const { id, row } of book.take(symbol, price, Date.parse(quoteTime))) {
      retries.set(id, Date.now() + 15000);
      publish({ orderId: row.id, userId: row.user_id, symbol: row.symbol, side: row.side,
        quantity: Number(row.quantity), productType: row.sell_type, orderType: "LIMIT",
        executionPrice: price, quoteTime, source: "limit-monitor" })
        .catch(err => {
          if (retries.has(id)) retries.set(id, Date.now() + 1000);
          console.warn("Limit delivery failed:", err.message);
        });
    }
  }

  // Notifications carry only IDs. Read authoritative rows in batches, including
  // after failed sends or missing execution acknowledgements.
  function change(id) {
    if (stopped || !/^\d+$/.test(String(id))) return;
    changed.add(String(id));
    flush ??= setTimeout(() => {
      flush = undefined;
      void refresh(false);
    }, 10);
  }

  async function sync(all, ids) {
    const now = Date.now();
    if (now >= nextExpiry) all = true;
    if (all) {
      // Recheck on reconciliation in case the database clock trails the monitor.
      await expireIntradayLimits(db);
      // 15:15 IST = 09:45 UTC. Also sweep on startup after any downtime.
      const cutoff = Math.floor(now / 86400000) * 86400000 + 585 * 60000;
      nextExpiry = cutoff > now ? cutoff : cutoff + 86400000;
    }
    const { rows } = all ? await db.query(pending)
      : await db.query(pending + " AND o.id = ANY($1)", [ids]);
    if (stopped) return;
    const live = new Set(rows.map(row => String(row.id)));
    const affected = new Map();
    const touch = symbol => {
      if (!affected.has(symbol)) affected.set(symbol, book.symbols.has(symbol));
    };
    for (const id of all ? book.orders.keys() : ids) {
      if (live.has(id)) continue;
      const entry = book.orders.get(id);
      if (entry) touch(entry.symbol);
      retries.delete(id);
      book.delete(id);
    }
    for (const row of rows) {
      const id = String(row.id);
      const symbol = row.symbol.toUpperCase().replace(/\.NS$/, "");
      if (!book.orders.has(id)) {
        touch(symbol);
        book.add(row);
      } else if (retries.get(id) <= now) {
        touch(symbol);
        retries.delete(id);
        book.rearm(id);
      }
    }
    const added = [], removed = [];
    for (const [symbol, had] of affected) {
      const has = book.symbols.has(symbol);
      if (has && !had) added.push(symbol);
      if (!has && had) removed.push(symbol);
    }
    if (removed.length) feed.unsubscribe(removed);
    if (added.length) feed.subscribe(added);
    for (const symbol of affected.keys()) match(feed.getTick(symbol));
    if (all) lastSweep = now;
  }

  function refresh(all = true) {
    full ||= all;
    if (active) return active;
    active = (async () => {
      while (!stopped && (full || changed.size)) {
        const ids = [...changed];
        changed.clear();
        const scan = full;
        full = false;
        try {
          await sync(scan, ids);
        } catch (err) {
          console.warn("Limit reconciliation failed:", err.message);
          lastSweep = 0;
          break;
        }
      }
    })().finally(() => { active = undefined; });
    return active;
  }

  const off = feed.onTick(match);
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [id, due] of retries) if (due <= now) changed.add(id);
    if (now >= nextExpiry || now - lastSweep >= 60000) void refresh();
    else if (changed.size) void refresh(false);
  }, 1000);
  timer.unref();
  const ready = refresh();
  return { ready, refresh, change, async stop() {
    stopped = true;
    clearInterval(timer);
    clearTimeout(flush);
    off();
    await active;
    if (book.symbols.size) feed.unsubscribe([...book.symbols.keys()]);
  }};
}
