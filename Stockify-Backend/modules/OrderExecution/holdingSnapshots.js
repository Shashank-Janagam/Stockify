// Read positions and today's fills in one PostgreSQL snapshot, including stocks
// sold in full today. All trade timestamps are stored as IST wall time.
const snapshotSql = `
  WITH lots AS (
    SELECT stock_id, SUM(remaining_quantity) AS quantity,
           SUM(remaining_quantity * entry_price) / NULLIF(SUM(remaining_quantity), 0) AS avg_price,
           MIN(created_at) AS created_at
    FROM positions
    WHERE user_id=$1 AND sell_type='Delivery' AND
      (status='OPEN' OR (status='CLOSED' AND updated_at >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date))
    GROUP BY stock_id
  ), fills AS (
    SELECT t.stock_id,
      SUM(CASE WHEN t.side='BUY' THEN t.quantity ELSE -t.quantity END) AS net_qty,
      SUM(CASE WHEN t.side='BUY' THEN t.quantity*t.price ELSE -t.quantity*t.price END) AS net_cost
    FROM trades t JOIN orders o ON o.id=t.order_id
    WHERE t.user_id=$1 AND o.sell_type='Delivery'
      AND t.created_at >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date
    GROUP BY t.stock_id
  ), stops AS (
    SELECT stock_id, SUM(quantity) AS allocated_qty, MAX(stop_trigger_price) AS stop_loss
    FROM orders WHERE user_id=$1 AND status='PENDING' AND category='STOPLOSS'
      AND side='SELL' AND sell_type='Delivery'
    GROUP BY stock_id
  )
  SELECT s.symbol, s.stock_name AS name, COALESCE(l.quantity,0) AS quantity,
         l.avg_price, l.created_at, COALESCE(st.allocated_qty,0) AS allocated_qty,
         st.stop_loss, COALESCE(f.net_qty,0) AS net_qty, COALESCE(f.net_cost,0) AS net_cost
  FROM lots l FULL JOIN fills f USING (stock_id)
  JOIN stocks s ON s.id=COALESCE(l.stock_id,f.stock_id)
  LEFT JOIN stops st ON st.stock_id=s.id
  ORDER BY s.symbol`;

export const snapshotLifetime = 30000;

export function createHoldingCache(db) {
  const entries = new Map();
  function invalidate(userId) {
    const key = String(userId);
    clearTimeout(entries.get(key)?.timer);
    entries.delete(key);
  }

  async function get(userId) {
    const key = String(userId);
    const now = Date.now();
    const untilMidnight = 86400000 - (now + 330 * 60000) % 86400000;
    let entry = entries.get(key);
    if (!entry || now >= entry.expires) {
      invalidate(key);
      const ttl = Math.min(snapshotLifetime, untilMidnight);
      entry = {
        expires: now + ttl,
        rows: db.query(snapshotSql, [userId]).then(result => result.rows),
        timer: setTimeout(() => invalidate(key), ttl)
      };
      entry.timer.unref();
      entries.set(key, entry);
    }
    try {
      const rows = await entry.rows;
      // A fill can arrive while the query is running.
      return entries.get(key) === entry ? rows : get(userId);
    } catch (err) {
      if (entries.get(key) === entry) invalidate(key);
      throw err;
    }
  }
  return { get, invalidate };
}

export const ticker = symbol => symbol.toUpperCase().replace(/\.NS$/, "");
const round = value => value == null ? null : Number(value.toFixed(2));
const percent = (value, base) => value == null ? null : base > 0 ? round(value / base * 100) : 0;

export function quoteFromTick(tick) {
  const price = Number(tick?.price ?? tick?.ltp);
  const close = Number(tick?.prev_close);
  return {
    price: price > 0 && Number.isFinite(price) ? price : null,
    previousClose: close > 0 && Number.isFinite(close) ? close : null,
    timestamp: new Date(tick?.timestamp ?? 0).getTime() || 0
  };
}

export function valueHoldings(rows, feed) {
  const holdings = [];
  let investedValue = 0, currentValue = 0, dayReturns = 0, closedDayReturns = 0;
  let missingPrice = false, missingClose = false, missingClosedReturn = false;
  for (const row of rows) {
    const quantity = Number(row.quantity);
    const avgPrice = quantity === 0 ? 0 : Number(row.avg_price);
    const {price, previousClose, timestamp} = quoteFromTick(feed.getTick(row.symbol));
    const openingQuantity = Math.max(0, quantity - Number(row.net_qty));
    const netCost = Number(row.net_cost);
    const invested = round(quantity * avgPrice);
    const current = quantity === 0 ? 0 : price == null ? null : round(quantity * price);
    const pnl = current == null ? null : round(current - invested);
    const daily = current == null || (openingQuantity && previousClose == null)
      ? null : round(current - openingQuantity * (previousClose ?? 0) - netCost);
    if (daily == null) missingClose = true;
    else dayReturns += daily;
    if (!quantity) {
      if (daily == null) missingClosedReturn = true;
      else closedDayReturns += daily;
      continue;
    }
    if (current == null) missingPrice = true;
    investedValue += invested;
    currentValue += current ?? 0;
    holdings.push({
      symbol: row.symbol, name: row.name, datetime: row.created_at, quantity, avgPrice,
      allocatedQty: Number(row.allocated_qty), stopLoss: row.stop_loss == null ? null : Number(row.stop_loss),
      currentPrice: price, previousClose, quoteTime: timestamp, openingQuantity, netCost,
      dayChangePercent: price && previousClose ? percent(price - previousClose, previousClose) : null,
      invested, current, pnl, pnlPercent: percent(pnl, invested), dayReturns: daily
    });
  }
  for (const h of holdings) h.allocationPercent = h.current == null ? null : percent(h.current, currentValue);
  const pricedInvested = holdings.filter(h => h.current != null).reduce((sum,h) => sum + h.invested,0);
  const total = round(currentValue - pricedInvested);
  const day = missingClose ? null : round(dayReturns);
  return {
    holdings, closedDayReturns: missingClosedReturn ? null : round(closedDayReturns),
    summary: {
      investedValue: round(investedValue), currentValue: round(currentValue), missingPriceCount: holdings.filter(h => h.current == null).length,
      totalReturns: total, totalReturnsPercent: percent(total, pricedInvested),
      dayReturns: day, dayReturnsPercent: percent(day, currentValue - dayReturns)
    },
    isMarketClosed: !feed.isMarketLive()
  };
}
