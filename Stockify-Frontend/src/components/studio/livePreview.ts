// Display only. Each tick replaces the forming close, never another period.
function ema(values: number[], period: number) {
  const alpha = 2 / (period + 1);
  let result = values[0];
  return values.map(value => (result += alpha * (value - result)));
}

export function previewValue(key: string, prices: number[]): number | undefined {
  const n = prices.length;
  if (!n) return;
  const simple = /^(RSI|EMA|SMA)_(\d+)$/.exec(key);
  if (simple) {
    const period = Number(simple[2]);
    if (!period || n < period) return;
    if (simple[1] === "EMA") return ema(prices, period)[n - 1];
    if (simple[1] === "SMA") return prices.slice(-period).reduce((a, b) => a + b, 0) / period;
    if (n <= period) return;
    // Wilder smoothing, seeded from the first period of close differences.
    let gain = 0, loss = 0;
    for (let i = 1; i < n; i++) {
      const delta = prices[i] - prices[i - 1];
      gain += (Math.max(delta, 0) - gain) / Math.min(i, period);
      loss += (Math.max(-delta, 0) - loss) / Math.min(i, period);
    }
    if (gain + loss > 0) return 100 * gain / (gain + loss);
  }
  if (key.startsWith("MACD_")) {
    const fast = Number(key.match(/_fast(\d+)/)?.[1] ?? 12);
    const slow = Number(key.match(/_slow(\d+)/)?.[1] ?? 26);
    const signal = Number(key.match(/_signal(\d+)/)?.[1] ?? 9);
    if (n < slow + signal - 1) return;
    const baseline = ema(prices, slow);
    const line = ema(prices, fast).map((v, i) => v - baseline[i]);
    const avg = ema(line, signal)[n - 1];
    if (/_column(macd_)?signal/.test(key)) return avg;
    return key.includes("_columnmacd_hist") ? line[n - 1] - avg : line[n - 1];
  }
  if (key.startsWith("BOLLINGER_")) {
    const period = Number(key.match(/_period(\d+)/)?.[1] ?? 20);
    if (n < period || period < 2) return;
    const sample = prices.slice(-period);
    const mean = sample.reduce((a, b) => a + b, 0) / period;
    const variance = sample.reduce((a, b) => a + (b - mean) ** 2, 0) / (period - 1);
    const width = Math.sqrt(variance) * Number(key.match(/_std_dev([\d.]+)/)?.[1] ?? 2);
    return key.includes("_columnupper") ? mean + width : key.includes("_columnlower") ? mean - width : mean;
  }
}
