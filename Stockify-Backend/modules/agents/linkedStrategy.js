import { ObjectId } from "mongodb";

const allowed = new Set(["CLOSE", "SMA", "EMA", "RSI", "MACD", "BOLLINGER"]);

const TIMEFRAME_MINUTES = {
  "1m": 1,
  "3m": 3,
  "5m": 5,
  "15m": 15,
  "30m": 30,
  "1h": 60,
  "1D": 375, // 1 NSE trading session (09:15 - 15:30)
  "1d": 375,
  "1w": 1875,
  "1W": 1875,
};

function parseRule(raw) {
  if (!raw) return null;
  try {
    return typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    return null;
  }
}

function inspectRule(rule, sideLabel, issues) {
  if (!rule) {
    issues.push(`${sideLabel} condition is empty or invalid JSON.`);
    return;
  }
  if (Array.isArray(rule.conditions)) {
    if (rule.conditions.length === 0) {
      issues.push(`${sideLabel} condition has no rules.`);
      return;
    }
    rule.conditions.forEach((c) => inspectRule(c, sideLabel, issues));
    return;
  }

  const checkIndicator = (ind, params) => {
    const name = String(ind || "").toUpperCase();
    if (!name || !allowed.has(name)) {
      issues.push(
        `${sideLabel}: indicator "${ind || "unknown"}" is not supported on live close-price bars. Replace it with one of: CLOSE, SMA, EMA, RSI, MACD, or BOLLINGER.`
      );
      return;
    }
    if (params && typeof params === "object") {
      for (const [k, rawVal] of Object.entries(params)) {
        if (!["period", "fast", "slow", "signal"].includes(k)) continue;
        const val = Number(rawVal);
        if (!Number.isFinite(val) || val < 1) {
          issues.push(`${sideLabel}: ${name} "${k}" (${rawVal}) must be at least 1.`);
        } else if (val > 100) {
          issues.push(
            `${sideLabel}: ${name} "${k}" = ${val} exceeds the 100-bar live window. Lower "${k}" to 100 or less (or switch to a higher interval).`
          );
        }
      }
    }
  };

  checkIndicator(rule.indicator, rule.params);
  if (rule.value && typeof rule.value === "object") {
    checkIndicator(rule.value.indicator, rule.value.params);
  }
}

/**
 * Verify whether a saved Studio strategy can be used with an agent running
 * at `agentIntervalMinutes` (1..60), regardless of the strategy's original timeframe.
 * Returns { compatible, originalTimeframe, agentTimeframe, issues, suggestions }.
 */
export function verifyLinkedStrategy(strategy, agentIntervalMinutes = 1) {
  const interval = Math.max(1, Math.min(60, Number(agentIntervalMinutes) || 1));
  const originalTimeframe = String(strategy?.timeframe || "1m");
  const agentTimeframe = `${interval}m`;
  const issues = [];
  const suggestions = [];

  const buyRule = parseRule(strategy?.buyDsl);
  const sellRule = parseRule(strategy?.sellDsl);

  inspectRule(buyRule, "Buy", issues);
  inspectRule(sellRule, "Sell", issues);

  // Build helpful timeframe/indicator suggestions when converting across intervals
  const origMins = TIMEFRAME_MINUTES[originalTimeframe];
  const sameTf = origMins ? origMins === interval : originalTimeframe.toLowerCase() === agentTimeframe.toLowerCase();
  if (!sameTf) {
    if (origMins && origMins > interval) {
      const ratio = origMins / interval;
      suggestions.push(
        `Original strategy uses ${originalTimeframe}; running it on the agent's ${agentTimeframe} interval evaluates faster signals (approx. ${ratio.toFixed(ratio >= 10 ? 0 : 1)}x shorter lookback).`
      );
      if (interval < 60 && origMins >= 5) {
        const recommendedInterval = Math.min(60, origMins);
        suggestions.push(
          `For closer behavior to ${originalTimeframe}, consider raising "Check every (min)" to ${recommendedInterval}m.`
        );
      }
    } else if (origMins && origMins < interval) {
      suggestions.push(
        `Original strategy uses ${originalTimeframe}; running it on ${agentTimeframe} smooths signals over wider bars.`
      );
    } else {
      suggestions.push(
        `Original timeframe "${originalTimeframe}" will be evaluated using the agent's ${agentTimeframe} interval.`
      );
    }
  }

  return {
    compatible: issues.length === 0,
    strategyId: strategy?._id ? String(strategy._id) : undefined,
    strategyName: strategy?.name || "",
    originalTimeframe,
    agentTimeframe,
    issues,
    suggestions,
  };
}

export async function loadLinkedStrategy(db, userId, strategyId, agentIntervalMinutes = 1) {
  if (!strategyId) return null;
  if (!ObjectId.isValid(strategyId)) throw Error("Invalid saved strategy ID.");
  const strategy = await db.collection("paperbull_strategies").findOne({ _id: new ObjectId(strategyId), userId });
  if (!strategy) throw Error("Saved strategy unavailable. Choose another strategy.");

  const check = verifyLinkedStrategy(strategy, agentIntervalMinutes);
  if (!check.compatible) {
    throw Error(`Strategy cannot be added: ${check.issues.join(" ")}`);
  }
  return strategy;
}

/**
 * Resample per-symbol 1m candles into `intervalMinutes`-wide OHLCV bars so linked
 * strategies evaluate strictly on the agent's configured interval.
 */
export function resampleCandlesToInterval(candlesBySymbol, intervalMinutes = 1) {
  const interval = Math.max(1, Math.min(60, Math.round(Number(intervalMinutes) || 1)));
  if (interval <= 1 || !candlesBySymbol || typeof candlesBySymbol !== "object") {
    return candlesBySymbol;
  }
  const bucketMs = interval * 60 * 1000;
  const out = {};
  for (const [sym, bars] of Object.entries(candlesBySymbol)) {
    if (!Array.isArray(bars) || bars.length === 0) {
      out[sym] = bars;
      continue;
    }
    const buckets = new Map();
    for (const bar of bars) {
      const rawTs = bar?.t ?? bar?.time ?? bar?.timestamp ?? bar?.x;
      const ms = typeof rawTs === "number" ? (rawTs < 1e12 ? rawTs * 1000 : rawTs) : new Date(rawTs).getTime();
      if (!Number.isFinite(ms)) continue;
      const bKey = Math.floor(ms / bucketMs) * bucketMs;
      const close = Number(bar?.close ?? bar?.c ?? bar?.price);
      if (!Number.isFinite(close) || close <= 0) continue;
      const open = Number(bar?.open ?? bar?.o ?? close);
      const high = Number(bar?.high ?? bar?.h ?? close);
      const low = Number(bar?.low ?? bar?.l ?? close);
      const volume = Number(bar?.volume ?? bar?.v ?? 0);

      const existing = buckets.get(bKey);
      if (!existing) {
        buckets.set(bKey, { ...bar, t: Math.floor(bKey / 1000), open, high, low, close, volume });
      } else {
        existing.high = Math.max(existing.high, high);
        existing.low = Math.min(existing.low, low);
        existing.close = close;
        existing.volume = (Number(existing.volume) || 0) + (Number.isFinite(volume) ? volume : 0);
      }
    }
    out[sym] = Array.from(buckets.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, bar]) => bar);
  }
  return out;
}

export async function linkedSignals(strategy, candles, intervalMinutes = 1) {
  const resampled = resampleCandlesToInterval(candles, intervalMinutes);
  const url = process.env.AUTOTRADING_URL || process.env.AUTO_TRADING_URL || "http://127.0.0.1:8000";
  const response = await fetch(url + "/internal/strategy-signals", {
    method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(8000),
    body: JSON.stringify({ buyDsl: strategy.buyDsl, sellDsl: strategy.sellDsl, candles: resampled }),
  });
  if (!response.ok) throw Error("Saved strategy evaluation unavailable (" + response.status + ").");
  return (await response.json()).results;
}

export function signalAllows(signals, order) {
  if (!signals || !order) return true;
  const key = String(order.symbol || "").toUpperCase().replace(/\.(NS|BO)$/, "");
  return signals[key]?.ready === true && signals[key][order.side === "BUY" ? "buy" : "sell"] === true;
}

export function isProtectiveExit(order) {
  return order?.side === "SELL" && (order.exitReason ||
    ["trailing_stop", "stop_loss_protection", "take_profit_exit"].includes(order.strategy));
}
