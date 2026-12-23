"""
Simulatedata.py
───────────────
Simulated Upstox Feed Microservice for Offline & After-Market Hours Testing.

Acts as a 100% drop-in replacement for the real Upstox-Backend:
  1. REST API on port 4141 (/api/resolve, /api/subscribe, /api/snapshot, /health)
  2. Subscribes to Redis control channel ('upstox:control')
  3. Fetches the real last traded prices (LTP, open, high, low, prev_close) from Yahoo Finance
  4. Continuously generates realistic tick-by-tick random price continuation
  5. Publishes ticks to Redis channels:
       • ticks:<instrument_key> (e.g. ticks:NSE_EQ|INE002A01018)
       • ticks:<clean_symbol>   (e.g. ticks:RELIANCE)
       • ticks:<clean_symbol>.NS
  6. Maintains 'ticks:latest' Redis Hash snapshot cache
  7. Direct WebSocket streaming on ws://0.0.0.0:4141/ws/ticks

Run:
  python Simulatedata.py
"""

import os
import sys
import json
import random
import asyncio
import logging
import time
from datetime import datetime, timezone, timedelta
from contextlib import asynccontextmanager
from typing import Dict, Any, List, Optional
from concurrent.futures import ThreadPoolExecutor

from dotenv import load_dotenv
load_dotenv()

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse
from pydantic import BaseModel
import uvicorn
import yfinance as yf

# ── Logging ───────────────────────────────────────────────────────────────────
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    datefmt="%H:%M:%S",
)
log = logging.getLogger("upstox-simulator")

# ── Configuration ─────────────────────────────────────────────────────────────
REDIS_URL = os.getenv(
    "REDIS_URL",
    "redis://default:AUd9F1nNtQX86sRpLPQdHut91bOR8B3G@redis-11499.c264.ap-south-1-1.ec2.cloud.redislabs.com:11499",
)
PORT = int(os.getenv("PORT", 4141))
HOST = os.getenv("HOST", "0.0.0.0")
CONTROL_CHANNEL = os.getenv("CONTROL_CHANNEL", "upstox:control")
TICK_INTERVAL_SEC = float(os.getenv("TICK_INTERVAL_SEC", 0.2))
IST = timezone(timedelta(hours=5, minutes=30))
CLOCK_SPEEDS = (1, 5, 15, 60)


class MarketClock:
    """Continuous exchange time, independent of quote freshness and tick frequency."""
    def __init__(self, speed=60, start=None, timer=time.monotonic):
        if speed not in CLOCK_SPEEDS:
            raise ValueError("Unsupported market speed")
        self.timer = timer
        self.anchor = timer()
        self.speed = speed
        self.open = (start or datetime.now(IST)).astimezone(IST).replace(
            hour=9, minute=15, second=0, microsecond=0)
        while self.open.weekday() >= 5:
            self.open += timedelta(days=1)

    def now(self):
        elapsed = (self.timer() - self.anchor) * self.speed
        days, seconds = divmod(elapsed, 375 * 60)
        weekends = (self.open.weekday() + int(days)) // 5
        return self.open + timedelta(days=int(days) + 2 * weekends, seconds=seconds)

    def set_speed(self, speed):
        if speed not in CLOCK_SPEEDS:
            raise ValueError("Unsupported market speed")
        anchor = self.timer()
        self.anchor = anchor - (anchor - self.anchor) * self.speed / speed
        self.speed = speed

    def fields(self):
        return {"source": "paperbull_simulator", "market_timestamp": self.now().isoformat(),
                "market_speed": self.speed}

executor = ThreadPoolExecutor(max_workers=6)

# ── Pre-mapped Instruments & Subscriptions Loader ─────────────────────────────
KNOWN_INDICES: Dict[str, Dict[str, str]] = {
    "^NSEI":       {"key": "NSE_INDEX|Nifty 50",       "name": "Nifty 50",            "yf": "^NSEI"},
    "NIFTY":       {"key": "NSE_INDEX|Nifty 50",       "name": "Nifty 50",            "yf": "^NSEI"},
    "NIFTY 50":    {"key": "NSE_INDEX|Nifty 50",       "name": "Nifty 50",            "yf": "^NSEI"},
    "NIFTY50":     {"key": "NSE_INDEX|Nifty 50",       "name": "Nifty 50",            "yf": "^NSEI"},
    "NSE":         {"key": "NSE_INDEX|Nifty 50",       "name": "Nifty 50",            "yf": "^NSEI"},
    "^NSEBANK":    {"key": "NSE_INDEX|Nifty Bank",     "name": "Nifty Bank",          "yf": "^NSEBANK"},
    "BANKNIFTY":   {"key": "NSE_INDEX|Nifty Bank",     "name": "Nifty Bank",          "yf": "^NSEBANK"},
    "NIFTY BANK":  {"key": "NSE_INDEX|Nifty Bank",     "name": "Nifty Bank",          "yf": "^NSEBANK"},
    "^BSESN":      {"key": "BSE_INDEX|SENSEX",         "name": "BSE Sensex",          "yf": "^BSESN"},
    "SENSEX":      {"key": "BSE_INDEX|SENSEX",         "name": "BSE Sensex",          "yf": "^BSESN"},
    "BSESN":       {"key": "BSE_INDEX|SENSEX",         "name": "BSE Sensex",          "yf": "^BSESN"},
    "FINNIFTY":    {"key": "NSE_INDEX|Nifty Fin Service", "name": "Nifty Fin Service","yf": "^CNXFIN"},
    "NIFTY_FIN_SERVICE": {"key": "NSE_INDEX|Nifty Fin Service", "name": "Nifty Fin Service", "yf": "^CNXFIN"},
    "^CNXIT":      {"key": "NSE_INDEX|Nifty IT",          "name": "Nifty IT",           "yf": "^CNXIT"},
    "NIFTY IT":    {"key": "NSE_INDEX|Nifty IT",          "name": "Nifty IT",           "yf": "^CNXIT"},
    "NIFTY_IT":    {"key": "NSE_INDEX|Nifty IT",          "name": "Nifty IT",           "yf": "^CNXIT"},
    "NIFTYIT":     {"key": "NSE_INDEX|Nifty IT",          "name": "Nifty IT",           "yf": "^CNXIT"},
    "MIDCPNIFTY":  {"key": "NSE_INDEX|Nifty Midcap 100",  "name": "Nifty Midcap 100",  "yf": "NIFTY_MIDCAP_100.NS"},
}

STOCK_MAP_BY_KEY: Dict[str, Dict[str, str]] = {}
STOCK_MAP_BY_SYM: Dict[str, Dict[str, str]] = {}
SUBSCRIPTIONS_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "subscriptions.json")


def load_subscriptions(file_path: str = SUBSCRIPTIONS_FILE):
    """Load all symbols from subscriptions.json into fast lookup dictionaries."""
    if not os.path.exists(file_path):
        log.warning(f"subscriptions.json not found at {file_path}. Using index fallbacks.")
        return

    try:
        with open(file_path, "r", encoding="utf-8") as f:
            data = json.load(f)

        items = data if isinstance(data, list) else data.get("instruments", []) or []
        count = 0
        for item in items:
            if not isinstance(item, dict):
                continue
            key = item.get("instrument_key") or item.get("instrumentKey") or item.get("key")
            symbol = item.get("symbol") or item.get("stockName") or key
            name = item.get("name") or symbol
            if not key or not symbol:
                continue

            clean_sym = symbol.strip().upper().replace(".NS", "").replace(".BO", "")
            yf_alias = {"ZOMATO": "ETERNAL.NS", "ZOMOTO": "ETERNAL.NS", "TATAMOTORS": "TMPV.NS"}
            yf_sym = yf_alias.get(clean_sym, f"{clean_sym}.NS" if not clean_sym.startswith("^") else clean_sym)
            meta = {
                "key": key,
                "symbol": clean_sym,
                "name": name,
                "yf": yf_sym,
            }
            STOCK_MAP_BY_KEY[key] = meta
            STOCK_MAP_BY_SYM[clean_sym] = meta
            count += 1

        log.info(f"📋 Loaded {count:,} market instruments from {os.path.basename(file_path)}")
    except Exception as e:
        log.error(f"Failed to load subscriptions.json: {e}")


# Pre-load on module initialization
load_subscriptions()


def normalize_symbol(symbol: str) -> str:
    """Strip exchange suffixes and whitespace."""
    if not symbol:
        return ""
    clean = symbol.strip().upper()
    if clean.startswith("^"):
        return clean
    return clean.replace(".NS", "").replace(".BO", "")


def get_instrument_meta(query: str) -> Dict[str, str]:
    """
    Resolve any symbol, instrument_key, or name using subscriptions.json and known indices.
    """
    if not query:
        return {"key": "NSE_EQ|UNKNOWN", "name": "Unknown", "yf": "RELIANCE.NS"}

    q = str(query).strip()
    clean = normalize_symbol(q)

    # 1. Known Index fast path
    if clean in KNOWN_INDICES:
        return KNOWN_INDICES[clean]
    if q.upper() in KNOWN_INDICES:
        return KNOWN_INDICES[q.upper()]

    # 2. Direct instrument_key match
    if q in STOCK_MAP_BY_KEY:
        return STOCK_MAP_BY_KEY[q]

    # 3. Exact symbol match in subscriptions.json
    if clean in STOCK_MAP_BY_SYM:
        return STOCK_MAP_BY_SYM[clean]

    # 4. Fuzzy / substring match in subscriptions.json
    for sym, meta in STOCK_MAP_BY_SYM.items():
        if sym.startswith(clean) or clean.startswith(sym):
            return meta

    # 5. Fallback standard key
    key = f"NSE_EQ|{clean}"
    yf_alias = {"ZOMATO": "ETERNAL.NS", "ZOMOTO": "ETERNAL.NS", "TATAMOTORS": "TMPV.NS"}
    yf_sym = yf_alias.get(clean, clean if clean.startswith("^") else f"{clean}.NS")
    return {
        "key": key,
        "symbol": clean,
        "name": clean.title(),
        "yf": yf_sym,
    }


# ── Stock Simulation State ───────────────────────────────────────────────────

class StockSimulationState:
    """Maintains running simulated prices and stats for a single stock."""

    def __init__(self, symbol: str, key: str, name: str, initial_data: dict):
        self.symbol = symbol
        self.key = key
        self.name = name
        self.prev_close = float(initial_data.get("prev_close") or initial_data.get("ltp") or 1000.0)
        self.open = float(initial_data.get("open") or self.prev_close)
        self.high = float(initial_data.get("high") or self.open)
        self.low = float(initial_data.get("low") or self.open)
        self.ltp = float(initial_data.get("ltp") or self.open)
        self.volume = int(initial_data.get("volume") or 50000)
        self.base_price = self.ltp
        self.subscribers_count = 1
        self.depth_rng = random.Random()
        self.trend = "random"  # 'random', 'bullish', 'bearish', 'frozen'

    def _depth(self, timestamp: str) -> dict:
        # Synthetic five-level book for UI testing. Prices use a 0.05 test tick.
        best_bid = max(0.05, round(self.ltp / 0.05) * 0.05 - 0.05)
        bids = [{"price": round(best_bid - i * 0.05, 2), "quantity": self.depth_rng.randint(1, 2000)}
                for i in range(5) if best_bid - i * 0.05 > 0]
        asks = [{"price": round(best_bid + (i + 2) * 0.05, 2), "quantity": self.depth_rng.randint(1, 2000)}
                for i in range(5)]
        return {"bids": bids, "asks": asks,
                "totalBuyQuantity": sum(row["quantity"] for row in bids),
                "totalSellQuantity": sum(row["quantity"] for row in asks),
                "source": "simulated", "timestamp": timestamp}

    def _format_tick(self) -> dict:
        change = round(self.ltp - self.prev_close, 2)
        pct = round((change / self.prev_close) * 100, 2) if self.prev_close else 0.0
        ts_now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"
        return {
            "symbol": self.symbol,
            "symbolNS": f"{self.symbol}.NS",
            "name": self.name,
            "instrument_key": self.key,
            "price": self.ltp,
            "ltp": self.ltp,
            "prev_close": self.prev_close,
            "open": self.open,
            "high": self.high,
            "low": self.low,
            "close": self.ltp,
            "change": change,
            "percent": pct,
            "volume": self.volume,
            "timestamp": ts_now,
            "depth": self._depth(ts_now),
        }

    def nudge_delta(self, delta: float) -> dict:
        self.ltp = max(0.5, round(self.ltp + delta, 2))
        self.base_price = self.ltp
        if self.ltp > self.high:
            self.high = self.ltp
        if self.ltp < self.low:
            self.low = self.ltp
        self.volume += random.randint(50, 500)
        return self._format_tick()

    def nudge_percent(self, pct: float) -> dict:
        delta = round(self.ltp * (pct / 100.0), 2)
        if delta == 0:
            delta = 0.05 if pct > 0 else -0.05
        return self.nudge_delta(delta)

    def set_absolute_price(self, price: float) -> dict:
        self.ltp = max(0.5, round(price, 2))
        self.base_price = self.ltp
        if self.ltp > self.high:
            self.high = self.ltp
        if self.ltp < self.low:
            self.low = self.ltp
        self.volume += random.randint(50, 500)
        return self._format_tick()

    def set_trend(self, trend: str):
        self.trend = trend.lower()

    def next_tick(self) -> dict:
        """
        Generate the next continuous tick using a constrained random walk or locked trend.
        """
        if self.trend == "frozen":
            pct_change = 0.0
        elif self.trend == "bullish":
            pct_change = random.uniform(0.0005, 0.0025)
        elif self.trend == "bearish":
            pct_change = random.uniform(-0.0025, -0.0005)
        else:
            # Micro volatility drift
            pct_change = random.gauss(0.0001, 0.0008)
            # Soft mean-reversion pull to keep prices within ±5% of base price
            deviation = (self.ltp - self.base_price) / self.base_price
            if abs(deviation) > 0.04:
                pct_change -= (deviation * 0.002)

        delta = round(self.ltp * pct_change, 2)
        if delta == 0 and self.trend != "frozen":
            delta = random.choice([0.05, -0.05, 0.10, -0.10])

        new_ltp = max(1.0, round(self.ltp + delta, 2))
        self.ltp = new_ltp

        # Update high / low
        if self.ltp > self.high:
            self.high = self.ltp
        if self.ltp < self.low:
            self.low = self.ltp

        # Increment volume
        self.volume += random.randint(10, 250)
        return self._format_tick()


# ── Historical Price Fetcher (Yahoo Finance) ──────────────────────────────────

def sync_fetch_last_price(yf_symbol: str) -> dict:
    """Fetch latest real market candle/price from Yahoo Finance."""
    try:
        ticker = yf.Ticker(yf_symbol)
        hist = ticker.history(period="5d", interval="1m")
        if not hist.empty:
            last_row = hist.iloc[-1]
            prev_close = float(hist.iloc[0]["Open"]) if len(hist) > 1 else float(last_row["Close"])
            return {
                "ltp": round(float(last_row["Close"]), 2),
                "open": round(float(hist["Open"].iloc[0]), 2),
                "high": round(float(hist["High"].max()), 2),
                "low": round(float(hist["Low"].min()), 2),
                "prev_close": round(prev_close, 2),
                "volume": int(hist["Volume"].sum()),
            }

        # Fallback to fast_info if intraday 1m history is empty
        info = ticker.fast_info
        if hasattr(info, "last_price") and info.last_price:
            ltp = round(float(info.last_price), 2)
            prev = round(float(getattr(info, "previous_close", ltp) or ltp), 2)
            return {
                "ltp": ltp,
                "open": round(float(getattr(info, "open", ltp) or ltp), 2),
                "high": round(float(getattr(info, "day_high", ltp) or ltp), 2),
                "low": round(float(getattr(info, "day_low", ltp) or ltp), 2),
                "prev_close": prev,
                "volume": int(getattr(info, "last_volume", 50000) or 50000),
            }
    except Exception as e:
        log.warning(f"Yahoo Finance fetch error for {yf_symbol}: {e}")

    # Realistic fallback prices if network or Yahoo is down
    default_prices = {
        "RELIANCE": 2450.0,
        "TCS": 3520.0,
        "INFY": 1580.0,
        "HDFCBANK": 1640.0,
        "TATAMOTORS": 780.0,
        "SBIN": 810.0,
        "^NSEI": 23500.0,
        "^NSEBANK": 50500.0,
    }
    clean = normalize_symbol(yf_symbol)
    base = default_prices.get(clean, 1000.0)
    return {
        "ltp": base,
        "open": base * 0.998,
        "high": base * 1.005,
        "low": base * 0.995,
        "prev_close": base * 0.995,
        "volume": 75000,
    }


# ── Simulation Manager ────────────────────────────────────────────────────────

class UpstoxSimulationServer:
    """Manages active stock simulations, Redis pub/sub, and tick loops."""

    def __init__(self):
        self.stocks: Dict[str, StockSimulationState] = {}
        self.key_to_symbol: Dict[str, str] = {}
        self.latest_snapshots: Dict[str, dict] = {}
        self.redis_client = None
        self.redis_pubsub = None
        self.running = False
        self.tick_interval = TICK_INTERVAL_SEC
        self.clock = MarketClock(int(os.getenv("SIM_MARKET_SPEED", "60")))
        self.ws_clients: set = set()
        self._lock = asyncio.Lock()

    async def start(self):
        self.running = True
        log.info(f"Connecting to Redis at {REDIS_URL.split('@')[-1]}...")
        try:
            import redis.asyncio as aioredis
            self.redis_client = aioredis.from_url(
                REDIS_URL,
                decode_responses=True,
                max_connections=2,
                health_check_interval=30,
                socket_keepalive=True,
            )
            self.redis_pubsub = self.redis_client.pubsub(ignore_subscribe_messages=True)
            await self.redis_pubsub.subscribe(CONTROL_CHANNEL)
            log.info(f"Subscribed to Redis control channel: {CONTROL_CHANNEL}")
        except Exception as e:
            log.error(f"Failed to connect to Redis: {e}. Sim will continue via REST/WS.")

        # Seed initial default stocks (NIFTY 50, RELIANCE, TCS, TMPV)
        initial_seeds = ["RELIANCE", "TCS", "TMPV", "INFY", "HDFCBANK", "^NSEI"]
        for sym in initial_seeds:
            asyncio.create_task(self.subscribe_symbol(sym))

        # Launch background loops
        asyncio.create_task(self._control_channel_loop())
        asyncio.create_task(self._tick_generator_loop())

    async def stop(self):
        self.running = False
        if self.redis_pubsub:
            await self.redis_pubsub.unsubscribe(CONTROL_CHANNEL)
        if self.redis_client:
            await self.redis_client.close()
        log.info("Simulation server stopped cleanly.")

    async def subscribe_symbol(self, symbol: str) -> dict:
        """Add symbol to active simulated ticks (fetches last real price)."""
        clean = normalize_symbol(symbol)
        if not clean:
            return {}

        async with self._lock:
            if clean in self.stocks:
                self.stocks[clean].subscribers_count += 1
                return self.latest_snapshots.get(clean) or {}

        meta = get_instrument_meta(clean)
        key = meta["key"]
        name = meta["name"]
        yf_sym = meta["yf"]

        log.info(f"Fetching real base price for {clean} ({yf_sym})...")
        loop = asyncio.get_running_loop()
        price_data = await loop.run_in_executor(executor, sync_fetch_last_price, yf_sym)

        state = StockSimulationState(clean, key, name, price_data)
        initial_tick = state.next_tick()

        async with self._lock:
            self.stocks[clean] = state
            self.key_to_symbol[key] = clean
            self.latest_snapshots[clean] = initial_tick
            self.latest_snapshots[key] = initial_tick
            self.latest_snapshots[f"{clean}.NS"] = initial_tick

        log.info(f"Activated simulation for {clean} ({key}) at starting LTP: ₹{state.ltp}")
        await self._publish_tick(initial_tick)
        return initial_tick

    async def unsubscribe_symbol(self, symbol: str):
        clean = normalize_symbol(symbol)
        async with self._lock:
            if clean in self.stocks:
                self.stocks[clean].subscribers_count -= 1
                if self.stocks[clean].subscribers_count <= 0:
                    del self.stocks[clean]
                    log.info(f"Released simulation for {clean}")

    async def nudge_symbol(self, symbol: str, delta: Optional[float] = None, percent: Optional[float] = None) -> Optional[dict]:
        """Manually nudge a stock price up or down."""
        clean = normalize_symbol(symbol)
        tick = None
        async with self._lock:
            state = self.stocks.get(clean)
            if not state:
                return None
            if percent is not None:
                tick = state.nudge_percent(percent)
            elif delta is not None:
                tick = state.nudge_delta(delta)
            else:
                return None

            self.latest_snapshots[state.symbol] = tick
            self.latest_snapshots[state.key] = tick
            self.latest_snapshots[f"{state.symbol}.NS"] = tick

        log.info(f"⚡ [Control] Nudged {clean}: new LTP ₹{tick['ltp']} ({tick['percent']}%)")
        await self._publish_tick(tick)
        return tick

    async def set_symbol_price(self, symbol: str, target_price: float) -> Optional[dict]:
        """Manually set an exact price for a stock."""
        clean = normalize_symbol(symbol)
        tick = None
        async with self._lock:
            state = self.stocks.get(clean)
            if not state:
                return None
            tick = state.set_absolute_price(target_price)
            self.latest_snapshots[state.symbol] = tick
            self.latest_snapshots[state.key] = tick
            self.latest_snapshots[f"{state.symbol}.NS"] = tick

        log.info(f"🎯 [Control] Set {clean} price directly to ₹{target_price}")
        await self._publish_tick(tick)
        return tick

    async def set_symbol_trend(self, symbol: str, trend: str) -> Optional[dict]:
        """Set price trend drift: random, bullish, bearish, frozen."""
        clean = normalize_symbol(symbol)
        async with self._lock:
            state = self.stocks.get(clean)
            if not state:
                return None
            state.set_trend(trend)
            log.info(f"📈 [Control] Trend for {clean} set to '{state.trend}'")
            return {"symbol": clean, "trend": state.trend}

    async def bulk_nudge(self, percent: float) -> List[dict]:
        """Nudge ALL tracked stocks simultaneously (market rally / dump)."""
        ticks = []
        async with self._lock:
            for state in self.stocks.values():
                tick = state.nudge_percent(percent)
                self.latest_snapshots[state.symbol] = tick
                self.latest_snapshots[state.key] = tick
                self.latest_snapshots[f"{state.symbol}.NS"] = tick
                ticks.append(tick)

        log.info(f"💥 [Control] Bulk nudged all {len(ticks)} stocks by {percent}%")
        for t in ticks:
            await self._publish_tick(t)
        return ticks

    async def _publish_tick(self, tick: dict):
        """Broadcast tick to Redis pub/sub, Redis snapshot cache, and WebSockets."""
        tick.update(self.clock.fields())
        tick_json = json.dumps(tick)
        key = tick.get("instrument_key")
        sym = tick.get("symbol")

        # 1. Redis Pub/Sub
        if self.redis_client:
            try:
                pipeline = self.redis_client.pipeline()
                if key:
                    pipeline.publish(f"ticks:{key}", tick_json)
                if sym:
                    pipeline.publish(f"ticks:{sym}", tick_json)
                    pipeline.publish(f"ticks:{sym}.NS", tick_json)

                # 2. Redis Hash Cache (ticks:latest)
                if key:
                    pipeline.hset("ticks:latest", key, tick_json)
                if sym:
                    pipeline.hset("ticks:latest", sym, tick_json)
                    pipeline.hset("ticks:latest", f"{sym}.NS", tick_json)

                await pipeline.execute()
            except Exception as e:
                log.warning(f"Redis publish error: {e}")

        # 3. Direct WebSocket Clients
        if self.ws_clients:
            dead_clients = set()
            for ws in self.ws_clients:
                try:
                    await ws.send_text(tick_json)
                except Exception:
                    dead_clients.add(ws)
            for ws in dead_clients:
                self.ws_clients.discard(ws)

    async def _publish_ticks_batch(self, ticks: List[dict]):
        """Broadcast a batch of ticks in a single Redis pipeline and to all WebSocket clients."""
        if not ticks:
            return

        clock = self.clock.fields()
        for tick in ticks:
            tick.update(clock)
        serialized = [(t, json.dumps(t)) for t in ticks]

        # 1. Single batched Redis pipeline for all stocks (avoids N network round-trips)
        if self.redis_client:
            try:
                pipeline = self.redis_client.pipeline()
                for tick, tick_json in serialized:
                    key = tick.get("instrument_key")
                    sym = tick.get("symbol")
                    if key:
                        pipeline.publish(f"ticks:{key}", tick_json)
                        pipeline.hset("ticks:latest", key, tick_json)
                    if sym:
                        pipeline.publish(f"ticks:{sym}", tick_json)
                        pipeline.publish(f"ticks:{sym}.NS", tick_json)
                        pipeline.hset("ticks:latest", sym, tick_json)
                        pipeline.hset("ticks:latest", f"{sym}.NS", tick_json)
                await pipeline.execute()
            except Exception as e:
                log.warning(f"Redis batch publish error: {e}")
                if "max number of clients" in str(e).lower():
                    await asyncio.sleep(3.0)

        # 2. Direct WebSocket Clients
        if self.ws_clients:
            dead_clients = set()
            for ws in list(self.ws_clients):
                try:
                    for _, tick_json in serialized:
                        await ws.send_text(tick_json)
                except Exception:
                    dead_clients.add(ws)
            for ws in dead_clients:
                self.ws_clients.discard(ws)

    async def _tick_generator_loop(self):
        """Continuously pulses simulated ticks for all subscribed stocks."""
        log.info(f"Tick generator active (Interval: {self.tick_interval}s — {round(1.0/self.tick_interval, 1)} ticks/sec)...")
        while self.running:
            try:
                await asyncio.sleep(self.tick_interval)
                async with self._lock:
                    active_states = list(self.stocks.values())

                batch_ticks = []
                for state in active_states:
                    tick = state.next_tick()
                    self.latest_snapshots[state.symbol] = tick
                    self.latest_snapshots[state.key] = tick
                    self.latest_snapshots[f"{state.symbol}.NS"] = tick
                    batch_ticks.append(tick)

                await self._publish_ticks_batch(batch_ticks)

            except asyncio.CancelledError:
                break
            except Exception as e:
                log.error(f"Error in tick generator loop: {e}")
                await asyncio.sleep(1.0)

    async def _control_channel_loop(self):
        """Listens for subscribe/unsubscribe commands from Stockify-Backend & Monitor."""
        if not self.redis_pubsub:
            return

        log.info(f"Listening on Redis control channel '{CONTROL_CHANNEL}'...")
        while self.running:
            try:
                msg = await self.redis_pubsub.get_message(ignore_subscribe_messages=True, timeout=1.0)
                if not msg or msg.get("type") != "message":
                    await asyncio.sleep(0.05)
                    continue

                data_str = msg.get("data")
                if not data_str:
                    continue

                payload = json.loads(data_str)
                action = payload.get("action")
                symbols = payload.get("symbols") or []
                if "symbol" in payload:
                    symbols.append(payload["symbol"])

                if action == "subscribe":
                    log.info(f"Redis control command: SUBSCRIBE {symbols} (service: {payload.get('serviceId', 'unknown')})")
                    for s in symbols:
                        asyncio.create_task(self.subscribe_symbol(s))

                elif action == "unsubscribe":
                    log.info(f"Redis control command: UNSUBSCRIBE {symbols}")
                    for s in symbols:
                        asyncio.create_task(self.unsubscribe_symbol(s))

                elif action == "heartbeat":
                    # Keep-alive heartbeat from Stockify-Backend
                    pass

            except asyncio.CancelledError:
                break
            except Exception as e:
                log.warning(f"Error handling control message: {e}")
                await asyncio.sleep(0.5)


# ── FastAPI App (Drop-in Upstox Backend API) ───────────────────────────────────

sim_server = UpstoxSimulationServer()

@asynccontextmanager
async def lifespan(app: FastAPI):
    await sim_server.start()
    yield
    await sim_server.stop()


app = FastAPI(
    title="Stockify Simulated Upstox Feed Backend",
    description="Offline / After-market continuous tick generator and Upstox REST emulator.",
    version="2.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ── REST API Endpoints ────────────────────────────────────────────────────────

# ── Dashboard & Health Endpoints ──────────────────────────────────────────────

DASHBOARD_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "dashboard.html")


@app.get("/", response_class=HTMLResponse)
@app.get("/dashboard", response_class=HTMLResponse)
def serve_dashboard():
    """Serves the interactive developer control cockpit."""
    if os.path.exists(DASHBOARD_FILE):
        with open(DASHBOARD_FILE, "r", encoding="utf-8") as f:
            return HTMLResponse(f.read())
    return HTMLResponse("<h2>Dashboard file not found. Place dashboard.html in same directory.</h2>")


@app.get("/health")
@app.get("/api/health")
def health():
    return {
        "status": "ok",
        "service": "upstox-feed-simulator",
        "mode": "SIMULATION_CONTINUATION",
        "active_symbols_count": len(sim_server.stocks),
        "active_symbols": list(sim_server.stocks.keys()),
        "time": datetime.utcnow().isoformat() + "Z",
    }


@app.get("/api/resolve/{symbol}")
async def resolve_symbol(symbol: str):
    """
    Drop-in replacement for Upstox Feed REST:
    Maps display symbol (e.g. 'RELIANCE', 'TCS', '^NSEI') to instrument_key.
    """
    clean = normalize_symbol(symbol)
    meta = get_instrument_meta(clean)
    # Ensure it is actively streaming
    asyncio.create_task(sim_server.subscribe_symbol(clean))
    return {
        "found": True,
        "symbol": clean,
        "instrument_key": meta["key"],
        "name": meta["name"],
    }


class SubscribePayload(BaseModel):
    symbol: str
    instrument_key: Optional[str] = None
    name: Optional[str] = None
    serviceId: Optional[str] = None


@app.post("/api/subscribe")
async def api_subscribe(body: SubscribePayload):
    """Dynamically register a symbol to start simulated live ticks."""
    clean = normalize_symbol(body.symbol)
    tick = await sim_server.subscribe_symbol(clean)
    return {
        "ok": True,
        "subscribed": True,
        "symbol": clean,
        "instrument_key": tick.get("instrument_key"),
        "starting_price": tick.get("ltp"),
    }


@app.post("/api/unsubscribe")
async def api_unsubscribe(body: SubscribePayload):
    clean = normalize_symbol(body.symbol)
    await sim_server.unsubscribe_symbol(clean)
    return {"ok": True, "unsubscribed": clean}


@app.get("/api/snapshot/{identifier:path}")
async def get_snapshot(identifier: str):
    """
    Fetch the latest cached snapshot for an instrument key or symbol.
    Called by Stockify-Backend and Monitor Service for instant 0ms rendering.
    """
    clean_sym = normalize_symbol(identifier)
    snap = (
        sim_server.latest_snapshots.get(identifier)
        or sim_server.latest_snapshots.get(clean_sym)
        or sim_server.latest_snapshots.get(f"{clean_sym}.NS")
    )
    if snap:
        return snap

    # If not yet registered, trigger registration and return initial fallback
    meta = get_instrument_meta(clean_sym)
    asyncio.create_task(sim_server.subscribe_symbol(clean_sym))
    return {
        "symbol": clean_sym,
        "symbolNS": f"{clean_sym}.NS",
        "instrument_key": meta["key"],
        "name": meta["name"],
        "ltp": 1000.0,
        "price": 1000.0,
        "prev_close": 1000.0,
        "open": 1000.0,
        "high": 1000.0,
        "low": 1000.0,
        "close": 1000.0,
        "change": 0.0,
        "percent": 0.0,
        "volume": 50000,
        "timestamp": datetime.utcnow().isoformat() + "Z",
    }


@app.get("/api/search")
def search_instruments(q: str = ""):
    """Search instruments from subscriptions.json and known indices by symbol or name."""
    query = q.strip().upper()
    if not query:
        return {"results": []}

    alias_map = {"TATAMOTORS": "TMPV", "TATA MOTORS": "TMPV", "ZOMATO": "ETERNAL", "ZOMOTO": "ETERNAL"}
    for k, v in alias_map.items():
        if k.startswith(query) or query in k:
            query = v
            break

    results = []
    seen = set()

    for sym, meta in KNOWN_INDICES.items():
        if sym in seen:
            continue
        if query in sym or query in meta["name"].upper():
            seen.add(meta["key"])
            results.append({"symbol": sym, "name": meta["name"], "key": meta["key"], "active": sym in sim_server.stocks})

    for sym, meta in STOCK_MAP_BY_SYM.items():
        if meta["key"] in seen:
            continue
        if query in sym or query in meta["name"].upper():
            seen.add(meta["key"])
            results.append({"symbol": sym, "name": meta["name"], "key": meta["key"], "active": sym in sim_server.stocks})
            if len(results) >= 12:
                break

    return {"results": results[:12]}


@app.get("/api/subscriptions")
@app.get("/api/symbols")
def get_subscriptions():
    return {
        "count": len(sim_server.stocks),
        "symbols": list(sim_server.stocks.keys()),
        "keys": list(sim_server.key_to_symbol.keys()),
    }


@app.get("/api/clock")
async def market_clock():
    return sim_server.clock.fields()


@app.post("/api/clock")
async def change_market_speed(speed: int):
    if speed not in CLOCK_SPEEDS:
        raise HTTPException(400, "Choose 1, 5, 15 or 60")
    sim_server.clock.set_speed(speed)
    return sim_server.clock.fields()


@app.post("/api/speed")
@app.get("/api/speed")
def set_speed(interval_sec: float = 0.2):
    """Dynamically change tick speed without restarting the server."""
    sim_server.tick_interval = max(0.01, min(interval_sec, 5.0))
    tps = round(1.0 / sim_server.tick_interval, 1)
    log.info(f"⚡ Tick speed updated to {sim_server.tick_interval}s ({tps} ticks/sec)")
    return {
        "ok": True,
        "tick_interval_sec": sim_server.tick_interval,
        "ticks_per_second": tps,
    }


# ── Developer Price Control Endpoints ─────────────────────────────────────────

class NudgePayload(BaseModel):
    symbol: str
    delta: Optional[float] = None
    percent: Optional[float] = None


class SetPricePayload(BaseModel):
    symbol: str
    price: float


class SetTrendPayload(BaseModel):
    symbol: str
    trend: str  # random, bullish, bearish, frozen


class BulkNudgePayload(BaseModel):
    percent: float


@app.post("/api/control/nudge")
async def api_nudge(body: NudgePayload):
    """Nudge stock price by a delta (₹) or percent (%)."""
    tick = await sim_server.nudge_symbol(body.symbol, delta=body.delta, percent=body.percent)
    if not tick:
        raise HTTPException(status_code=404, detail=f"Stock {body.symbol} not currently tracked")
    return {"ok": True, "tick": tick}


@app.post("/api/control/price")
async def api_set_price(body: SetPricePayload):
    """Set absolute stock price directly."""
    tick = await sim_server.set_symbol_price(body.symbol, body.price)
    if not tick:
        raise HTTPException(status_code=404, detail=f"Stock {body.symbol} not currently tracked")
    return {"ok": True, "tick": tick}


@app.post("/api/control/trend")
async def api_set_trend(body: SetTrendPayload):
    """Lock directional trend: random, bullish, bearish, frozen."""
    res = await sim_server.set_symbol_trend(body.symbol, body.trend)
    if not res:
        raise HTTPException(status_code=404, detail=f"Stock {body.symbol} not currently tracked")
    return {"ok": True, **res}


@app.post("/api/control/bulk")
async def api_bulk_nudge(body: BulkNudgePayload):
    """Bulk nudge all tracked stocks simultaneously (Rally or Dump)."""
    ticks = await sim_server.bulk_nudge(body.percent)
    return {"ok": True, "count": len(ticks), "percent": body.percent}


# ── Direct WebSocket Endpoint ─────────────────────────────────────────────────

@app.websocket("/ws")
@app.websocket("/ws/ticks")
async def websocket_endpoint(websocket: WebSocket):
    """Allow direct WebSocket clients to connect and stream ticks."""
    await websocket.accept()
    sim_server.ws_clients.add(websocket)
    log.info(f"Direct WebSocket client connected from {websocket.client}")
    try:
        while True:
            data = await websocket.receive_text()
            try:
                payload = json.loads(data)
                action = payload.get("action")
                if action == "subscribe":
                    syms = payload.get("symbols") or [payload.get("symbol", "RELIANCE")]
                    for s in syms:
                        await sim_server.subscribe_symbol(s)
            except Exception:
                pass
    except WebSocketDisconnect:
        sim_server.ws_clients.discard(websocket)
        log.info("WebSocket client disconnected")


# ── Entrypoint ────────────────────────────────────────────────────────────────

if __name__ == "__main__":
    print(f"\n=======================================================")
    print(f"🚀 Stockify Upstox Feed Simulator Starting...")
    print(f"   📊 Dashboard:  http://localhost:{PORT}/")
    print(f"   🌐 REST API:   http://{HOST}:{PORT}")
    print(f"   ⚡ WebSocket:  ws://{HOST}:{PORT}/ws/ticks")
    print(f"   📦 Redis:      {REDIS_URL.split('@')[-1]}")
    print(f"   📡 Channel:    {CONTROL_CHANNEL}")
    print(f"   ⏱️  Interval:   {TICK_INTERVAL_SEC}s per tick")
    print(f"   📋 Instruments: {len(STOCK_MAP_BY_SYM):,} loaded from subscriptions.json")
    print(f"=======================================================\n")
    uvicorn.run(app, host=HOST, port=PORT)
