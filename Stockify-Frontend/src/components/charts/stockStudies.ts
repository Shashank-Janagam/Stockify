import { IndicatorsSync } from "@ixjb94/indicators";

type Bar = {
  x: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v?: number;
  volume?: number;
};
type Field = "open" | "high" | "low" | "close" | "volume";
type Options = Record<string, number>;
export type Study = {
  id: string;
  key: string;
  params: Options;
  color: string;
  width: number;
  hidden: boolean;
};
export type Plot = {
  key: string;
  label: string;
  color: string;
  width: number;
  values: { x: number; y: number }[];
};
const engine = new IndicatorsSync();
// Input and parameter order matches IndicatorsSync 1.2.6. Only numeric studies are exposed.
export const catalog: Record<string, [Field[], Options]> = {
  ad: [["high", "low", "close", "volume"], {}],
  adosc: [
    ["high", "low", "close", "volume"],
    { short_period: 12, long_period: 26 },
  ],
  adx: [["high", "low"], { period: 14 }],
  adxr: [["high", "low"], { period: 14 }],
  ao: [["high", "low"], {}],
  apo: [["close"], { short_period: 12, long_period: 26 }],
  aroon: [["high", "low"], { period: 14 }],
  aroonosc: [["high", "low"], { period: 14 }],
  atr: [["high", "low", "close"], { period: 14 }],
  avgprice: [["open", "high", "low", "close"], {}],
  bbands: [["close"], { period: 20, stddev: 2 }],
  bop: [["open", "high", "low", "close"], {}],
  cci: [["high", "low", "close"], { period: 14 }],
  cmo: [["close"], { period: 14 }],
  cvi: [["high", "low"], { period: 14 }],
  decay: [["close"], { period: 14 }],
  dema: [["close"], { period: 14 }],
  di: [["high", "low", "close"], { period: 14 }],
  dm: [["high", "low"], { period: 14 }],
  dpo: [["close"], { period: 14 }],
  dx: [["high", "low"], { period: 14 }],
  edecay: [["close"], { period: 14 }],
  ema: [["close"], { period: 20 }],
  emv: [["high", "low", "volume"], {}],
  fisher: [["high", "low"], { period: 14 }],
  fosc: [["close"], { period: 14 }],
  hma: [["close"], { period: 14 }],
  kama: [["close"], { period: 14 }],
  kvo: [
    ["high", "low", "close", "volume"],
    { short_period: 12, long_period: 26 },
  ],
  lag: [["close"], { period: 14 }],
  linreg: [["close"], { period: 14 }],
  linregintercept: [["close"], { period: 14 }],
  linregslope: [["close"], { period: 14 }],
  macd: [["close"], { short_period: 12, long_period: 26, signal_period: 9 }],
  marketfi: [["high", "low", "volume"], {}],
  mass: [["high", "low"], { period: 14 }],
  max: [["close"], { period: 14 }],
  md: [["close"], { period: 14 }],
  medprice: [["high", "low"], {}],
  mfi: [["high", "low", "close", "volume"], { period: 14 }],
  min: [["close"], { period: 14 }],
  mom: [["close"], { period: 14 }],
  msw: [["close"], { period: 14 }],
  natr: [["high", "low", "close"], { period: 14 }],
  nvi: [["close", "volume"], {}],
  obv: [["close", "volume"], {}],
  ppo: [["close"], { short_period: 12, long_period: 26 }],
  psar: [["high", "low"], { accel_step: 0.02, accel_max: 0.2 }],
  pvi: [["close", "volume"], {}],
  qstick: [["open", "close"], { period: 14 }],
  roc: [["close"], { period: 14 }],
  rocr: [["close"], { period: 14 }],
  rsi: [["close"], { period: 14 }],
  sma: [["close"], { period: 20 }],
  stddev: [["close"], { period: 14 }],
  stderr: [["close"], { period: 14 }],
  stoch: [["high", "low", "close"], { kperiod: 14, kslow: 3, dperiod: 3 }],
  stochrsi: [["close"], { period: 14 }],
  sum: [["close"], { period: 14 }],
  tema: [["close"], { period: 14 }],
  tr: [["high", "low", "close"], {}],
  trima: [["close"], { period: 14 }],
  trix: [["close"], { period: 14 }],
  tsf: [["close"], { period: 14 }],
  typprice: [["high", "low", "close"], {}],
  ultosc: [
    ["high", "low", "close"],
    { short_period: 7, medium_period: 14, long_period: 28 },
  ],
  var: [["close"], { period: 14 }],
  vhf: [["close"], { period: 14 }],
  vidya: [["close"], { short_period: 12, long_period: 26, alpha: 0.2 }],
  volatility: [["close"], { period: 14 }],
  vosc: [["close"], { short_period: 12, long_period: 26 }],
  vwma: [["close", "volume"], { period: 14 }],
  wad: [["high", "low", "close"], {}],
  wcprice: [["high", "low", "close"], {}],
  wilders: [["close"], { period: 14 }],
  willr: [["high", "low", "close"], { period: 14 }],
  wma: [["close"], { period: 14 }],
  zlema: [["close"], { period: 14 }],
  abands: [["high", "low", "close"], { period: 14 }],
  alma: [["close"], { period: 14, offset: 0.85, sigma: 6 }],
  ce: [["high", "low", "close"], { period: 14, coef: 3 }],
  cmf: [["high", "low", "close", "volume"], { period: 14 }],
  dc: [["high", "low"], { period: 20 }],
  fi: [["close", "volume"], { period: 14 }],
  kc: [["high", "low", "close"], { period: 20, multiple: 2 }],
  kst: [
    ["close"],
    {
      roc1: 10,
      roc2: 15,
      roc3: 20,
      roc4: 30,
      ma1: 10,
      ma2: 10,
      ma3: 10,
      ma4: 15,
    },
  ],
  pbands: [["high", "low", "close"], { period: 14 }],
  pfe: [["close"], { period: 14, ema_period: 5 }],
  posc: [["high", "low", "close"], { period: 14, ema_period: 5 }],
  rmi: [["close"], { period: 14, lookback_period: 5 }],
  rmta: [["close"], { period: 14, beta: 0.5 }],
  rvi: [["close"], { sma_period: 10, stddev_period: 14 }],
  smi: [["high", "low", "close"], { q_period: 13, r_period: 25, s_period: 2 }],
  tsi: [["close"], { y_period: 25, z_period: 13 }],
  vwap: [["high", "low", "close", "volume"], { period: 14 }],
  bandwidth: [["close"], { period: 20, stddev: 2 }],
  percentb: [["close"], { period: 20, stddev: 2 }],
  zscore: [["close"], { period: 20 }],
  envelope: [["close"], { period: 20, percent: 2 }],
  disparity: [["close"], { period: 14 }],
  logreturn: [["close"], { period: 1 }],
  range: [["high", "low"], {}],
  body: [["open", "close"], {}],
  relativevolume: [["volume"], { period: 20 }],
};
const overlays = new Set(
  "avgprice bbands dema ema hma kama lag linreg linregintercept max medprice min psar sma tema trima tsf typprice vidya vwma wcprice wilders wma zlema abands alma ce dc kc pbands rmta vwap envelope".split(
    " ",
  ),
);
const volatility = new Set(
  "atr cvi mass md natr stddev stderr tr var volatility bandwidth range".split(
    " ",
  ),
);
export function group(key: string) {
  if (catalog[key][0].includes("volume")) return "Volume";
  if (overlays.has(key)) return "Price";
  return volatility.has(key) ? "Volatility" : "Oscillators";
}
const titles: Record<string, string> = {
  rsi: "Relative strength index",
  ema: "Exponential moving average",
  sma: "Simple moving average",
  wma: "Weighted moving average",
  bbands: "Bollinger bands",
  macd: "Moving average convergence divergence",
  atr: "Average true range",
  adx: "Average directional index",
  cci: "Commodity channel index",
  stoch: "Stochastic",
  mom: "Momentum",
  roc: "Rate of change",
  willr: "Williams %R",
  dc: "Donchian channel",
  kc: "Keltner channel",
  psar: "Parabolic SAR",
  obv: "On balance volume",
  vwap: "Volume weighted average price",
  hma: "Hull moving average",
  kama: "Kaufman adaptive moving average",
  bandwidth: "Bollinger bandwidth %",
  percentb: "Bollinger %B",
  zscore: "Rolling Z-score",
  envelope: "Moving average envelope",
  disparity: "Disparity index %",
  logreturn: "Log return %",
  range: "Candle range",
  body: "Candle body size",
  relativevolume: "Relative volume",
};
export const title = (key: string) => titles[key] || key.toUpperCase();
export const components: Record<string, string[]> = {
  macd: ["MACD", "Signal", "Histogram"],
  bbands: ["Lower", "Mean", "Upper"],
  dc: ["Upper", "Middle", "Lower"],
  abands: ["Upper", "Lower", "Middle"],
  kc: ["Lower", "Middle", "Upper"],
  aroon: ["Down", "Up"],
  stoch: ["%K", "%D"],
  di: ["+DI", "-DI"],
  dm: ["+DM", "-DM"],
  fisher: ["Fisher", "Signal"],
  msw: ["Sine", "Lead"],
  ce: ["High", "Low"],
  kst: ["KST", "Signal"],
  pbands: ["Lower", "Upper"],
  envelope: ["Lower", "Upper"],
};
export function validParams(key: string, p: Options) {
  const spec = catalog[key]?.[1];
  return (
    !!spec &&
    !!p &&
    Object.keys(spec).every((k) => {
      const v = p[k];
      if (!Number.isFinite(v) || v <= 0) return false;
      if (["alpha", "offset", "beta", "accel_step", "accel_max"].includes(k))
        return v <= 1;
      if (["percent", "stddev", "sigma", "coef", "multiple"].includes(k))
        return v <= 20;
      return (
        Number.isInteger(v) &&
        v <= (k === "period" ? 500 : 200) &&
        v >= (k === "period" && key !== "logreturn" ? 2 : 1)
      );
    }) &&
    (!p.short_period ||
      (p.short_period < p.long_period &&
        (!p.medium_period ||
          (p.short_period < p.medium_period &&
            p.medium_period < p.long_period)))) &&
    (!p.roc1 || (p.roc1 < p.roc2 && p.roc2 < p.roc3 && p.roc3 < p.roc4)) &&
    (!p.accel_step || p.accel_step <= p.accel_max)
  );
}

function derived(key: string, a: number[], b: number[], p: Options) {
  const n = p.period;
  if (key === "range" || key === "body")
    return a.map((v, i) => Math.abs(v - b[i]));
  if (key === "logreturn")
    return a.slice(n).map((v, i) => 100 * Math.log(v / a[i]));
  if (["bandwidth", "percentb", "zscore"].includes(key)) {
    const [lo, mid, hi] = engine.bbands(a, n, p.stddev ?? 1);
    return mid.map((v, i) =>
      key === "bandwidth"
        ? (100 * (hi[i] - lo[i])) / v
        : key === "zscore"
          ? (a[i + n - 1] - v) / (hi[i] - v)
          : (a[i + n - 1] - lo[i]) / (hi[i] - lo[i]),
    );
  }
  if (["envelope", "disparity", "relativevolume"].includes(key)) {
    const avg = engine.sma(a, n);
    if (key === "envelope")
      return [-1, 1].map((sign) =>
        avg.map((v) => v * (1 + (sign * p.percent) / 100)),
      );
    return avg.map((v, i) =>
      key === "disparity" ? 100 * (a[i + n - 1] / v - 1) : a[i + n - 1] / v,
    );
  }
}
export function computeStudies(bars: Bar[], studies: Study[]) {
  const rows = Array.from(new Map(bars.map((b) => [b.x, b])).values()).sort(
    (a, b) => a.x - b.x,
  );
  const fields: Record<Field, number[]> = {
    open: [],
    high: [],
    low: [],
    close: [],
    volume: [],
  };
  for (const b of rows) {
    fields.open.push(Number(b.o));
    fields.high.push(Number(b.h));
    fields.low.push(Number(b.l));
    fields.close.push(Number(b.c));
    fields.volume.push(Number(b.v ?? b.volume ?? NaN));
  }
  return studies.map((s) => {
    const plots: Plot[] = [];
    const { key, params: p } = s;
    const [inputs, defaults] = catalog[key];
    const overlay = overlays.has(key);
    const result = { plots, overlay, error: "" };
    if (s.hidden) return result;
    if (!validParams(key, p))
      return { ...result, error: "Check periods and parameter ranges." };
    const args = inputs.map((k) => fields[k]);
    if (inputs.includes("volume") && !fields.volume.every(Number.isFinite))
      return { ...result, error: "Volume unavailable for this feed." };
    if (args.some((a) => !a.every(Number.isFinite)))
      return { ...result, error: "Incomplete candle data." };
    const periods = Object.keys(defaults).map((k) => p[k]);
    const min =
      key === "macd"
        ? p.long_period + p.signal_period - 1
        : Math.max(1, ...periods);
    const insufficient = {
      ...result,
      error: "Need more candles. Try a shorter period or longer range.",
    };
    if (rows.length <= min) return insufficient;
    try {
      const fn = engine[key as keyof IndicatorsSync] as (
        ...args: (number | number[])[]
      ) => number[] | number[][];
      const raw =
        derived(key, args[0], args[1], p) ??
        fn.call(engine, ...args, ...periods);
      const outputs = (Array.isArray(raw[0]) ? raw : [raw]) as number[][];
      outputs.forEach((series, j) => {
        const offset = rows.length - series.length;
        const values = series.flatMap((y, i) =>
          i + offset >= min - 1 && Number.isFinite(y)
            ? [{ x: rows[i + offset].x, y }]
            : [],
        );
        if (values.length > 1)
          plots.push({
            key: s.id + "-" + j,
            label: components[key]?.[j] ?? key.toUpperCase(),
            color: [s.color, "#db9244", "#9b80de"][j],
            width: s.width,
            values,
          });
      });
      return plots.length ? result : insufficient;
    } catch {
      return {
        ...result,
        error: "Cannot calculate with these candles and settings.",
      };
    }
  });
}

// A study's threshold must use the same scale as its line.
export function studyAxis(key: string) {
  const parts = key.toLowerCase().replace(/^indicator_/, "").split("_");
  const name = parts[0] === "threshold" ? parts[2] : parts[0];
  if (name === "obi" || name === "macd" || name === "rsi") return name;
  return Object.prototype.hasOwnProperty.call(catalog, name) && !overlays.has(name) ? name : "price";
}
