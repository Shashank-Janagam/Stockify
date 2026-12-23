export type Holding = {
  symbol: string;
  name: string;
  quantity: number;
  avgPrice: number;
  invested: number;
  currentPrice: number | null;
  current: number | null;
  previousClose: number | null;
  quoteTime: number;
  openingQuantity: number;
  netCost: number;
  dayChangePercent: number | null;
  dayReturns: number | null;
  pnl: number | null;
  pnlPercent: number | null;
  allocationPercent: number | null;
  allocatedQty: number;
  stopLoss: number | null;
};

export type HoldingsSnapshot = {
  holdings: Holding[];
  closedDayReturns: number | null;
  summary: {
    missingPriceCount?: number;
    investedValue: number;
    currentValue: number | null;
    totalReturns: number | null;
    totalReturnsPercent: number | null;
    dayReturns: number | null;
    dayReturnsPercent: number | null;
  };
};

type Quote = { symbol: string; price: number; previousClose: number | null; timestamp: number };
const round = (n: number) => Number(n.toFixed(2));
const percent = (value: number, base: number) => base > 0 ? round(value / base * 100) : 0;

export function applyHoldingTicks(snapshot: HoldingsSnapshot, ticks: Quote[]): HoldingsSnapshot {
  const prices = new Map(ticks.map(tick => [tick.symbol, tick]));
  let changed = false;
  const rows = snapshot.holdings.map(row => {
    const tick = prices.get(row.symbol.toUpperCase().replace(/\.NS$/, ""));
    if (!tick || !Number.isFinite(tick.price) || tick.price <= 0 ||
        (tick.timestamp && tick.timestamp < row.quoteTime)) return row;
    const previousClose = tick.previousClose ?? row.previousClose;
    const current = round(row.quantity * tick.price);
    const pnl = round(current - row.invested);
    // Net cost is today's buys minus sale proceeds, including partial exits.
    const dayReturns = row.openingQuantity && previousClose == null
      ? null : round(current - row.openingQuantity * (previousClose ?? 0) - row.netCost);
    changed = true;
    return {
      ...row, currentPrice: tick.price, quoteTime: tick.timestamp || row.quoteTime,
      previousClose, current, pnl, dayReturns, pnlPercent: percent(pnl, row.invested),
      dayChangePercent: previousClose ? percent(tick.price - previousClose, previousClose) : null
    };
  });
  if (!changed) return snapshot;

  let current: number | null = 0;
  let daily = snapshot.closedDayReturns;
  for (const row of rows) {
    current = (current ?? 0) + (row.current ?? 0);
    daily = daily == null || row.dayReturns == null ? null : daily + row.dayReturns;
  }
  const currentValue = current == null ? null : round(current);
  const investedValue = snapshot.summary.investedValue;
  const totalReturns = currentValue == null ? null : round(currentValue - rows.filter(r => r.current != null).reduce((sum,r) => sum + r.invested,0));
  const dayReturns = daily == null ? null : round(daily);
  const holdings = rows.map(row => {
    const allocationPercent = currentValue == null || row.current == null ? null : percent(row.current, currentValue);
    return row.allocationPercent === allocationPercent ? row : { ...row, allocationPercent };
  });
  return {
    ...snapshot, holdings,
    summary: {
      investedValue, currentValue, totalReturns, dayReturns, missingPriceCount: rows.filter(r => r.current == null).length,
      totalReturnsPercent: totalReturns == null ? null : percent(totalReturns, rows.filter(r => r.current != null).reduce((sum,r) => sum + r.invested,0)),
      dayReturnsPercent: dayReturns == null || currentValue == null ? null : percent(dayReturns, currentValue - dayReturns)
    }
  };
}
