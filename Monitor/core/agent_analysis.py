"""Shared one-minute analysis for agents. No watcher subscriptions or synthetic warmups."""
import asyncio
import json
import logging
import math
import os
import re
import time
import urllib.request
from functools import lru_cache

import pandas as pd
from core.signal_evaluator import (
    calculate_rsi,
    calculate_ema,
    calculate_sma,
    calculate_macd,
    calculate_bollinger_bands,
)


log = logging.getLogger(__name__)


@lru_cache(maxsize=512)
def calculate(clean, rows):
    df = pd.DataFrame(rows, columns=["t", "close"]).set_index("t")
    close = df["close"].astype(float)
    ltp = float(close.iloc[-1])
    prev = float(close.iloc[-2]) if len(close) > 1 else ltp
    chg_pct = ((ltp - prev) / prev * 100.0) if prev else 0.0

    rsi_series = calculate_rsi(close, 14)
    ema9_series = calculate_ema(close, 9)
    ema21_series = calculate_ema(close, 21)
    sma50_series = calculate_sma(close, 50)
    rsi_val = float(rsi_series.iloc[-1])
    ema9_val = float(ema9_series.iloc[-1])
    ema21_val = float(ema21_series.iloc[-1])
    sma50_val = float(sma50_series.iloc[-1])
    macd_df = calculate_macd(close)
    macd_hist = float(macd_df["macd_hist"].iloc[-1])
    bb_df = calculate_bollinger_bands(close, 20, 2.0)
    bb_upper = float(bb_df["upper"].iloc[-1])
    bb_lower = float(bb_df["lower"].iloc[-1])

    tail_n = min(50, len(close))
    series = []
    for idx_i in range(len(close) - tail_n, len(close)):
        ts_idx = df.index[idx_i]
        t_label = time.strftime("%H:%M", time.gmtime(ts_idx + 19800))
        series.append({
            "time": t_label,
            "close": round(float(close.iloc[idx_i]), 2),
            "ema9": round(float(ema9_series.iloc[idx_i]), 2),
            "ema21": round(float(ema21_series.iloc[idx_i]), 2),
            "rsi14": round(float(rsi_series.iloc[idx_i]), 2),
        })

    if rsi_val <= 32:
        sig = "OVERSOLD"
    elif rsi_val >= 72:
        sig = "OVERBOUGHT"
    elif ema9_val > ema21_val and macd_hist > 0:
        sig = "BULLISH_CROSS"
    elif ema9_val < ema21_val and macd_hist < 0:
        sig = "BEARISH_CROSS"
    else:
        sig = "NEUTRAL"

    return {
        "symbol": clean,
        "price": round(ltp, 2),
        "changePct": round(chg_pct, 2),
        "rsi14": round(rsi_val, 2),
        "ema9": round(ema9_val, 2),
        "ema21": round(ema21_val, 2),
        "sma50": round(sma50_val, 2),
        "macdHist": round(macd_hist, 4),
        "bbUpper": round(bb_upper, 2),
        "bbLower": round(bb_lower, 2),
        "signal": sig,
        "source": "monitor",
        "series": series,
    }


def history(symbol):
    url = os.getenv("BACKEND_URL", "http://127.0.0.1:4000").rstrip("/")
    with urllib.request.urlopen(f"{url}/api/stocks/{symbol}/history?days=2&interval=1m", timeout=4) as r:
        bars = json.load(r)
    values = {}
    for bar in bars:
        ts, price = int(bar["x"] / 1000), float(bar["c"])
        if 0 < ts < int(time.time() // 60) * 60 and math.isfinite(price) and price > 0:
            values[ts // 60 * 60] = price
    stamps = sorted(values)
    # Yahoo can silently return 2m/5m history.
    if sum(y-x == 60 for x,y in zip(stamps, stamps[1:])) < 10:
        return {}
    return {t: values[t] for t in stamps[-130:]}


class AgentAnalysis:
    def __init__(self):
        self.cache = {}
        self.pending = {}
        self.slots = asyncio.Semaphore(6)

    async def warm(self, symbol):
        async with self.slots:
            try:
                bars = await asyncio.to_thread(history, symbol)
            except Exception as exc:
                log.warning("History unavailable for %s (%s)", symbol, type(exc).__name__)
                bars = {}
            if len(self.cache) >= 512:
                self.cache.pop(next(iter(self.cache)))
            self.cache[symbol] = (time.monotonic() + (60 if bars else 15), bars)
            return bars

    async def one(self, symbol, candles, cutoff):
        closed = {int(t): float(p) for t,p in candles[-120:]
                  if 0 < t < cutoff and t % 60 == 0 and p > 0 and math.isfinite(p)}
        bars = {}
        if len(closed) < 120:
            expires, bars = self.cache.get(symbol, (0, {}))
            # Live rows extend the cached warm-up until the buffer is self-sufficient.
            continuous = closed and bars and min(closed) <= max(bars) + 60 and len(bars) >= 50
            if expires <= time.monotonic() and not continuous:
                task = self.pending.get(symbol)
                if task is None and len(self.pending) < 128:
                    task = self.pending[symbol] = asyncio.create_task(self.warm(symbol))
                    task.add_done_callback(lambda _: self.pending.pop(symbol, None))
                if task:
                    bars = await asyncio.shield(task)
        merged = {t:p for t,p in bars.items() if t < cutoff}
        merged.update(closed)
        rows = tuple(sorted(merged.items())[-120:])
        if len(rows) < 50 or rows[-1][0] != cutoff - 60:
            return None
        return await asyncio.to_thread(calculate, symbol, rows)

    async def analyze(self, symbols, candles, cutoff):
        keys = list(dict.fromkeys(s.upper().removesuffix(".NS") for s in symbols))[:100]
        jobs = {asyncio.create_task(self.one(k, candles.get(k, []), cutoff)): k
                for k in keys if re.fullmatch(r"[A-Z0-9&_\-]{1,32}", k)}
        if not jobs:
            return {}
        done, pending = await asyncio.wait(jobs, timeout=6)
        for task in pending:
            task.cancel()
        results = {}
        for task in done:
            if task.exception():
                log.warning("Analysis failed for %s (%s)", jobs[task], type(task.exception()).__name__)
            elif task.result():
                results[jobs[task]] = task.result()
        return results
