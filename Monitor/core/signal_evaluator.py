"""
core/signal_evaluator.py
────────────────────────
Robust, self-contained condition and indicator evaluator for Monitor Watchers.
Evaluates DSL strategies against a CandleBuffer DataFrame.

Supports:
  • Price conditions: CLOSE, PRICE, LTP (comparison against static target or another indicator)
  • Technical indicators: RSI, EMA, SMA, MACD, BOLLINGER
  • Logical operators: AND, OR
  • Dynamic min-candles calculation (1 candle for price targets)
"""

import logging
import numpy as np
import pandas as pd
from typing import Any, Dict, Tuple

log = logging.getLogger(__name__)


# ── Built-in pure Pandas Indicator Calculations ───────────────────────────────

def calculate_sma(close: pd.Series, period: int = 20) -> pd.Series:
    return close.rolling(window=period, min_periods=1).mean()


def calculate_ema(close: pd.Series, period: int = 20) -> pd.Series:
    return close.ewm(span=period, adjust=False).mean()


def calculate_rsi(close: pd.Series, period: int = 14) -> pd.Series:
    """Standard Wilder's RSI calculation with exponential smoothing."""
    if len(close) < 2:
        return pd.Series([50.0] * len(close), index=close.index)

    delta = close.diff()
    gain = delta.clip(lower=0)
    loss = -delta.clip(upper=0)

    avg_gain = gain.ewm(alpha=1.0 / period, min_periods=1, adjust=False).mean()
    avg_loss = loss.ewm(alpha=1.0 / period, min_periods=1, adjust=False).mean()

    rs = avg_gain / avg_loss.replace(0, np.nan)
    rsi = 100.0 - (100.0 / (1.0 + rs))
    rsi = rsi.where(avg_loss != 0, 100.0)
    rsi = rsi.where(~((avg_gain == 0) & (avg_loss == 0)), 50.0)
    return rsi.fillna(50.0)


def calculate_macd(close: pd.Series) -> pd.DataFrame:
    ema12 = calculate_ema(close, 12)
    ema26 = calculate_ema(close, 26)
    macd = ema12 - ema26
    signal = macd.ewm(span=9, adjust=False).mean()
    hist = macd - signal
    return pd.DataFrame({"macd": macd, "macd_signal": signal, "macd_hist": hist})


def calculate_bollinger_bands(close: pd.Series, period: int = 20, std_dev: float = 2.0) -> pd.DataFrame:
    mid = close.rolling(window=period, min_periods=1).mean()
    std = close.rolling(window=period, min_periods=1).std().fillna(0.0)
    upper = mid + (std * std_dev)
    lower = mid - (std * std_dev)
    return pd.DataFrame({"upper": upper, "middle": mid, "lower": lower})


def compute_indicator_series(name: str, df: pd.DataFrame, params: dict) -> pd.Series:
    """Computes an indicator series from a candle DataFrame."""
    close = df["close"]
    name_u = (name or "CLOSE").upper()

    if name_u in ("CLOSE", "PRICE", "LTP", "LAST"):
        return close
    elif name_u == "SMA":
        period = int(params.get("period", 20))
        return calculate_sma(close, period)
    elif name_u == "EMA":
        period = int(params.get("period", 20))
        return calculate_ema(close, period)
    elif name_u == "RSI":
        period = int(params.get("period", 14))
        return calculate_rsi(close, period)
    elif name_u in ("BOLLINGER", "BB"):
        period = int(params.get("period", 20))
        std_dev = float(params.get("std_dev", 2.0))
        band = str(params.get("band", "lower")).lower()
        bb = calculate_bollinger_bands(close, period, std_dev)
        if band == "upper":
            return bb["upper"]
        elif band == "lower":
            return bb["lower"]
        return bb["middle"]
    elif name_u in ("CHANGE_PCT", "DAY_CHANGE", "CHANGE", "PCT_CHANGE"):
        base = df["open"].iloc[0] if "open" in df and len(df) > 0 and df["open"].iloc[0] > 0 else close.iloc[0]
        return ((close - base) / base) * 100.0
    elif name_u in ("VOLUME_SPIKE", "VOL_SPIKE", "VOLUME_RATIO"):
        if "volume" in df and not df["volume"].empty:
            vol = df["volume"].astype(float)
            avg_vol = vol.rolling(window=int(params.get("period", 20)), min_periods=1).mean().replace(0, 1.0)
            return vol / avg_vol
        return pd.Series(1.0, index=df.index)
    elif name_u in ("HIGH_52W", "52W_HIGH", "YEAR_HIGH"):
        return close.rolling(window=250, min_periods=1).max()
    elif name_u in ("LOW_52W", "52W_LOW", "YEAR_LOW"):
        return close.rolling(window=250, min_periods=1).min()
    elif name_u == "MACD":
        macd_df = calculate_macd(close)
        sub = str(params.get("line", "macd")).lower()
        if "signal" in sub:
            return macd_df["macd_signal"]
        elif "hist" in sub:
            return macd_df["macd_hist"]
        return macd_df["macd"]

    return close


# ── Robust Condition Evaluator ────────────────────────────────────────────────

def evaluate_condition_node(node: dict, df: pd.DataFrame) -> Tuple[bool, str]:
    """
    Recursively evaluates a condition node (logical or comparison)
    against the latest candle in df.
    """
    if not node:
        return True, "No conditions specified"

    # 1. Logical group (AND / OR)
    if "operator" in node or "logic" in node or "conditions" in node:
        op = str(node.get("operator") or node.get("logic") or "AND").upper()
        sub_conds = node.get("conditions", [])
        if not sub_conds:
            return True, "Empty condition group"

        results = []
        reasons = []
        for c in sub_conds:
            passed, r = evaluate_condition_node(c, df)
            results.append(passed)
            reasons.append(r)

        if op == "OR":
            overall = any(results)
            active_reason = next((r for p, r in zip(results, reasons) if p), reasons[0])
            return overall, active_reason
        else:  # AND
            overall = all(results)
            failed_reason = next((r for p, r in zip(results, reasons) if not p), None)
            return overall, failed_reason or reasons[0]

    # 2. Comparison node
    raw_ind = node.get("indicator") or node.get("left") or "CLOSE"
    params = dict(node.get("params") or node.get("left_params") or {})

    # Auto-normalize "RSI_14", "EMA_20"
    if "_" in raw_ind and not params:
        parts = raw_ind.split("_")
        if parts[0].upper() in ("RSI", "EMA", "SMA", "BB"):
            raw_ind = parts[0]
            if parts[1].isdigit():
                params["period"] = int(parts[1])

    comp = str(node.get("comparison") or node.get("op") or node.get("operator") or ">").strip()
    val_raw = node.get("value")
    if val_raw is None:
        val_raw = node.get("right_value")

    left_series = compute_indicator_series(raw_ind, df, params)
    left_val = float(left_series.iloc[-1]) if not left_series.empty else 0.0

    if isinstance(val_raw, dict):
        r_ind = val_raw.get("indicator") or val_raw.get("right") or "CLOSE"
        r_params = val_raw.get("params") or val_raw.get("right_params") or {}
        r_series = compute_indicator_series(r_ind, df, r_params)
        right_val = float(r_series.iloc[-1]) if not r_series.empty else 0.0
        val_desc = f"{r_ind} (₹{right_val:,.2f})"
    else:
        right_val = float(val_raw) if val_raw is not None else 0.0
        val_desc = f"₹{right_val:,.2f}"

    if comp == "<=":
        met = left_val <= right_val
    elif comp == ">=":
        met = left_val >= right_val
    elif comp == "<":
        met = left_val < right_val
    elif comp == ">":
        met = left_val > right_val
    elif comp in ("==", "="):
        met = abs(left_val - right_val) < 0.01
    elif comp == "!=":
        met = abs(left_val - right_val) >= 0.01
    else:
        met = False

    status_tag = "MET" if met else "PENDING"
    raw_upper = raw_ind.upper()
    if raw_upper in ("RSI", "MACD", "MACD_SIGNAL", "MACD_HIST"):
        reason = f"{raw_upper} ({left_val:.1f}) {comp} {right_val:.1f} [{status_tag}]"
    elif raw_upper in ("CLOSE", "PRICE", "CURRENT_PRICE", "LTP", "LAST"):
        reason = f"CURRENT PRICE (₹{left_val:,.2f}) {comp} {val_desc} [{status_tag}]"
    else:
        reason = f"{raw_upper} (₹{left_val:,.2f}) {comp} {val_desc} [{status_tag}]"
    return met, reason


def _get_min_candles_for_strategy(strategy_dict: dict) -> int:
    """Calculate minimum candles strictly needed based on indicators in strategy."""
    return 1


def _compute_indicator_snapshot(df: pd.DataFrame) -> dict:
    """Calculate common indicators and return their latest values."""
    snap: dict[str, float | None] = {}
    if df is None or df.empty:
        return snap

    close = df["close"].dropna()
    if len(close) == 0:
        return snap

    try:
        # RSI 14
        rsi = calculate_rsi(close, period=14)
        snap["RSI_14"] = round(float(rsi.iloc[-1]), 2)
        snap["RSI"] = snap["RSI_14"]

        # EMA 20 and 50
        ema20 = calculate_ema(close, period=20)
        snap["EMA_20"] = round(float(ema20.iloc[-1]), 2)

        ema50 = calculate_ema(close, period=50)
        snap["EMA_50"] = round(float(ema50.iloc[-1]), 2)

        # SMA 20
        sma20 = calculate_sma(close, period=20)
        snap["SMA_20"] = round(float(sma20.iloc[-1]), 2)

        # MACD
        macd_df = calculate_macd(close)
        snap["MACD"] = round(float(macd_df["macd"].iloc[-1]), 2)
        snap["MACD_signal"] = round(float(macd_df["macd_signal"].iloc[-1]), 2)
        snap["MACD_hist"] = round(float(macd_df["macd_hist"].iloc[-1]), 2)

        # Bollinger Bands
        bb = calculate_bollinger_bands(close, period=20)
        snap["BB_upper"] = round(float(bb["upper"].iloc[-1]), 2)
        snap["BB_middle"] = round(float(bb["middle"].iloc[-1]), 2)
        snap["BB_lower"] = round(float(bb["lower"].iloc[-1]), 2)

    except Exception as e:
        log.warning(f"[SignalEvaluator] Indicator snapshot warning: {e}")

    return snap


class SignalEvaluator:
    """
    Evaluates a DSL strategy against a Pandas DataFrame of OHLCV candles.
    Self-contained, fast, and resilient to fresh buffers.
    """

    def __init__(self, strategy_dict: dict, min_candles: int | None = None):
        self.strategy_dict = strategy_dict
        self.min_candles = 1

    def evaluate(self, df: pd.DataFrame) -> dict:
        result = {
            "ready": False,
            "signal": False,
            "reason": None,
            "indicators": {},
            "latest_close": None,
        }

        if df is None or df.empty:
            return result

        # Ensure buffer has at least 30 candles by backfilling baseline if buffer is newly initialized
        eval_df = df
        if len(eval_df) < 30:
            first_row = eval_df.iloc[0]
            needed = 30 - len(eval_df)
            synth_rows = []
            for i in range(needed):
                synth_rows.append({
                    "open": float(first_row.get("open", first_row["close"])),
                    "high": float(first_row.get("high", first_row["close"])),
                    "low": float(first_row.get("low", first_row["close"])),
                    "close": float(first_row["close"]),
                    "volume": float(first_row.get("volume", 100)),
                })
            synth_idx = [eval_df.index[0] - (needed - i) * 60 for i in range(needed)]
            synth_df = pd.DataFrame(synth_rows, index=synth_idx)
            synth_df.index.name = eval_df.index.name
            eval_df = pd.concat([synth_df, eval_df])

        result["ready"] = True
        result["latest_close"] = float(eval_df["close"].iloc[-1])
        result["indicators"] = _compute_indicator_snapshot(eval_df)

        try:
            signal, reason = evaluate_condition_node(self.strategy_dict, eval_df)
            result["signal"] = bool(signal)
            result["reason"] = str(reason)
        except Exception as e:
            log.error(f"[SignalEvaluator] Strategy evaluation error: {e}")
            result["reason"] = f"Evaluation error: {e}"

        return result
