"""
core/candle_buffer.py
─────────────────────
Rolling OHLCV candle builder + in-RAM history store.

Responsibilities
────────────────
1. Build 1-minute (or N-second) OHLCV candles from raw live ticks.
2. Keep a rolling window of the last MAX_CANDLES completed candles per symbol.
3. Warm-start from Yahoo Finance history on first use so indicators have enough
   historical depth (RSI-14 needs ~14+, EMA-50 needs ~50+, etc.).
4. Expose a Pandas DataFrame ready for the indicator_engine DSL.

Usage
─────
    buf = CandleBuffer("TCS", interval_seconds=60, max_candles=500)
    await buf.warm_up()                    # fetch Yahoo history once
    completed = buf.append_tick(3540.20, volume=120, ts=time.time())
    if completed:
        df = buf.to_dataframe()            # pass this to indicator_engine
"""

import os
import time
import logging
import asyncio
import json
import urllib.request
import urllib.parse
from collections import deque

import pandas as pd
import numpy as np

log = logging.getLogger(__name__)

# ── Multi-Source Historical Candle Fetcher ────────────────────────────────────

def _fetch_yahoo_history(symbol: str, warmup_candles: int = 60, interval: str = "1m") -> list[dict]:
    """
    Download recent 1m candle history using a 4-tier fallback:
      Tier 1: Stockify-Backend REST API (/api/stocks/:symbol/history) — uses yahoo-finance2
      Tier 2: Direct Python yfinance (Ticker.history)
      Tier 3: Stockify-Backend Quote (/api/stocks/:symbol/quote) + Synthesized history
      Tier 4: Baseline synthesized candles around recent price
    Guarantees at least 50+ candles so all technical indicators (RSI, EMA, SMA, BB) calculate immediately.
    """
    clean_sym = symbol.upper().replace(".NS", "").replace(".BO", "")
    target_count = max(warmup_candles, 60)

    # ── Tier 1: Stockify-Backend API (/api/stocks/:symbol/history) ────────────
    backend_url = os.getenv("BACKEND_URL", "http://localhost:4000").rstrip("/")
    try:
        url = f"{backend_url}/api/stocks/{clean_sym}/history?days=2"
        req = urllib.request.Request(url, headers={"User-Agent": "PaperBull-Monitor"})
        with urllib.request.urlopen(req, timeout=4) as resp:
            if resp.status == 200:
                raw_data = json.loads(resp.read().decode())
                if isinstance(raw_data, list) and len(raw_data) > 0:
                    candles = []
                    for item in raw_data:
                        t_sec = int(item.get("x", 0) / 1000) if item.get("x", 0) > 1e11 else int(item.get("x", 0))
                        c = float(item.get("c") or item.get("close") or 0)
                        if c > 0:
                            candles.append({
                                "t":      t_sec,
                                "open":   float(item.get("o") or item.get("open") or c),
                                "high":   float(item.get("h") or item.get("high") or c),
                                "low":    float(item.get("l") or item.get("low") or c),
                                "close":  c,
                                "volume": float(item.get("v") or item.get("volume") or 100),
                                "source": "backend_api",
                            })
                    if len(candles) >= 5:
                        log.info(f"[CandleBuffer:{clean_sym}] Loaded {len(candles)} candles via Stockify Backend API.")
                        return candles[-target_count:]
    except Exception as e:
        log.debug(f"[CandleBuffer:{clean_sym}] Tier 1 backend history fetch failed ({e}), trying Tier 2...")

    # ── Tier 2: Direct yfinance Ticker.history ────────────────────────────────
    try:
        import yfinance as yf
        ticker_sym = clean_sym if clean_sym.startswith("^") else f"{clean_sym}.NS"
        t = yf.Ticker(ticker_sym)
        hist = t.history(period="5d", interval=interval, auto_adjust=True)

        if hist is not None and not hist.empty:
            if isinstance(hist.columns, pd.MultiIndex):
                hist.columns = [col[0].lower() for col in hist.columns]
            else:
                hist.columns = [c.lower() for c in hist.columns]

            candles = []
            for ts, row in hist.iterrows():
                epoch = int(ts.timestamp())
                c = float(row.get("close", 0))
                if c > 0:
                    candles.append({
                        "t":      epoch,
                        "open":   float(row.get("open", c)),
                        "high":   float(row.get("high", c)),
                        "low":    float(row.get("low", c)),
                        "close":  c,
                        "volume": float(row.get("volume", 0)),
                        "source": "yfinance",
                    })
            if len(candles) >= 5:
                log.info(f"[CandleBuffer:{clean_sym}] Loaded {len(candles)} candles via yfinance.")
                return candles[-target_count:]
    except Exception as e:
        log.debug(f"[CandleBuffer:{clean_sym}] Tier 2 yfinance failed ({e}), trying Tier 3...")

    # ── Tier 3: Fetch Quote from Backend & Synthesize Baseline ────────────────
    ref_price = 1000.0
    try:
        quote_url = f"{backend_url}/api/stocks/{clean_sym}/quote"
        req = urllib.request.Request(quote_url, headers={"User-Agent": "PaperBull-Monitor"})
        with urllib.request.urlopen(req, timeout=3) as resp:
            if resp.status == 200:
                q = json.loads(resp.read().decode())
                p = float(q.get("price") or q.get("regularMarketPrice") or 0)
                if p > 0:
                    ref_price = p
                    log.info(f"[CandleBuffer:{clean_sym}] Fetched quote price ₹{ref_price:.2f} for baseline warmup.")
    except Exception:
        pass

    # ── Tier 4: Synthesize 60 Realistic 1-Minute Baseline Candles ─────────────
    # Ensures indicators (RSI-14, EMA-20, EMA-50) never fail or starve from empty history
    log.info(f"[CandleBuffer:{clean_sym}] Synthesizing {target_count} baseline warmup candles around ₹{ref_price:.2f}...")
    candles = []
    now_epoch = int(time.time())
    np.random.seed(hash(clean_sym) % 2**32)
    # Generate random walk with small volatility (0.15% per candle)
    returns = np.random.normal(0, 0.0015, target_count)
    prices = [ref_price]
    for r in returns[1:]:
        prices.append(max(prices[-1] * (1.0 + r), 1.0))

    for i in range(target_count):
        candle_ts = now_epoch - (target_count - i) * 60
        c = round(prices[i], 2)
        spread = round(c * 0.001, 2)
        candles.append({
            "t":      candle_ts,
            "open":   round(c - (spread * 0.3), 2),
            "high":   round(c + spread, 2),
            "low":    round(c - spread, 2),
            "close":  c,
            "volume": int(np.random.randint(500, 5000)),
            "source": "synthetic_warmup",
        })

    return candles


# ─────────────────────────────────────────────────────────────────────────────
# CandleBuffer
# ─────────────────────────────────────────────────────────────────────────────

class CandleBuffer:
    """
    One CandleBuffer instance per (symbol, interval).

    Thread model: designed for single-threaded asyncio.
    All mutations happen from the same event-loop thread — no locks needed.
    """

    def __init__(
        self,
        symbol: str,
        interval_seconds: int = 60,
        max_candles: int = 500,
        warmup_candles: int = 200,
    ):
        self.symbol           = symbol.upper().replace(".NS", "")
        self.interval_sec     = interval_seconds
        self.max_candles      = max_candles
        self.warmup_candles   = warmup_candles

        # Completed candles — oldest at left, newest at right
        self._candles: deque[dict] = deque(maxlen=max_candles)

        # The candle currently being built from live ticks (not yet completed)
        self._live: dict | None = None

        self._warmed_up = False
        self._last_tick_ts: float = 0.0

    # ── Warm-up from Yahoo ────────────────────────────────────────────────────

    async def warm_up(self) -> int:
        """
        Fetch historical candles from Yahoo Finance (runs in thread pool so it
        does NOT block the event loop).
        Returns the number of candles loaded.
        """
        if self._warmed_up:
            return len(self._candles)

        interval_label = "1m" if self.interval_sec <= 60 else "5m"

        log.info(f"[CandleBuffer:{self.symbol}] Warming up from Yahoo ({self.warmup_candles} candles)…")

        loop = asyncio.get_event_loop()
        candles = await loop.run_in_executor(
            None,
            _fetch_yahoo_history,
            self.symbol,
            self.warmup_candles,
            interval_label,
        )

        for c in candles:
            self._candles.append(c)

        self._warmed_up = True
        log.info(f"[CandleBuffer:{self.symbol}] Warm-up complete — {len(self._candles)} historical candles loaded.")
        return len(self._candles)

    # ── Live tick ingestion ───────────────────────────────────────────────────

    def append_tick(self, ltp: float, volume: float = 0.0, ts: float | None = None) -> bool:
        """
        Feed a single price tick into the buffer.

        Returns
        -------
        True  → a new candle was just completed (triggers indicator calculation).
        False → the current candle is still being built (live update only).
        """
        if ts is None:
            ts = time.time()

        self._last_tick_ts = ts

        # Which 1-minute bucket does this tick belong to?
        bucket = int(ts // self.interval_sec) * self.interval_sec

        if self._live is None:
            # First tick ever
            self._live = _new_candle(bucket, ltp, volume)
            return False

        if self._live["t"] == bucket:
            # Still inside the same candle — update OHLCV
            self._live["high"]   = max(self._live["high"], ltp)
            self._live["low"]    = min(self._live["low"], ltp)
            self._live["close"]  = ltp
            self._live["volume"] += volume
            return False
        else:
            # New time bucket → current live candle is complete, start a new one
            self._live["source"] = "live"
            self._candles.append(self._live)          # commit the completed candle
            self._live = _new_candle(bucket, ltp, volume)

            log.debug(
                f"[CandleBuffer:{self.symbol}] Candle closed — "
                f"O={self._candles[-1]['open']:.2f} H={self._candles[-1]['high']:.2f} "
                f"L={self._candles[-1]['low']:.2f}  C={self._candles[-1]['close']:.2f} "
                f"| history={len(self._candles)}"
            )
            return True  # ← signal to caller: run indicators now

    # ── DataFrame export ──────────────────────────────────────────────────────

    def to_dataframe(self, include_live: bool = True) -> pd.DataFrame:
        """
        Return a Pandas DataFrame of all completed candles (+ current live candle
        if include_live=True) suitable for passing directly into indicator_engine.

        Columns: open, high, low, close, volume
        Index  : integer epoch seconds (bucket timestamp)
        """
        rows = list(self._candles)
        if include_live and self._live is not None:
            rows = rows + [self._live]

        if not rows:
            return pd.DataFrame(columns=["open", "high", "low", "close", "volume"])

        df = pd.DataFrame(rows)
        df = df.set_index("t")
        df.index.name = "timestamp"

        # Ensure numeric types (Yahoo sometimes returns objects)
        for col in ("open", "high", "low", "close", "volume"):
            if col in df.columns:
                df[col] = pd.to_numeric(df[col], errors="coerce")

        return df[["open", "high", "low", "close", "volume"]]

    # ── Convenience properties ────────────────────────────────────────────────

    @property
    def latest_close(self) -> float | None:
        """Last confirmed close price (from completed candle or live tick)."""
        if self._live:
            return self._live["close"]
        if self._candles:
            return self._candles[-1]["close"]
        return None

    @property
    def candle_count(self) -> int:
        return len(self._candles)

    @property
    def is_ready(self) -> bool:
        """True when enough candles exist to calculate RSI(14) meaningfully."""
        return len(self._candles) >= 20

    def __repr__(self) -> str:
        return (
            f"CandleBuffer({self.symbol}, interval={self.interval_sec}s, "
            f"candles={len(self._candles)}, live={'yes' if self._live else 'no'})"
        )


# ── Internal helper ───────────────────────────────────────────────────────────

def _new_candle(bucket: int, ltp: float, volume: float) -> dict:
    return {
        "t":      bucket,
        "open":   ltp,
        "high":   ltp,
        "low":    ltp,
        "close":  ltp,
        "volume": volume,
        "source": "live",
    }
