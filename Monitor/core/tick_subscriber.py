"""
core/tick_subscriber.py
───────────────────────
Subscribes to live price ticks for multiple symbols simultaneously
via the existing Redis pub/sub channel published by Upstox-Backend.

Design
──────
• One Redis pub/sub connection shared across ALL watched symbols.
• Incoming tick → routed to the correct CandleBuffer by symbol name.
• Callback `on_tick(symbol, ltp, volume, ts)` fires for every tick.
• Completely reuses the instrument resolution logic from AutoTrading's
  redis_tick_feed.py (resolve → subscribe → listen).

Usage
─────
    sub = TickSubscriber()
    await sub.start()

    # Register symbols you want to watch
    await sub.add_symbol("TCS")
    await sub.add_symbol("INFY")
    await sub.add_symbol("RELIANCE")

    # Set a callback (can be an async function)
    sub.on_tick = my_handler   # async def my_handler(symbol, ltp, volume, ts)

    # To stop cleanly
    await sub.stop()
"""

import os
import json
import asyncio
import logging
import time
import datetime
import urllib.request
import urllib.parse
import gzip

log = logging.getLogger(__name__)

REDIS_URL       = os.getenv("REDIS_URL", "")
FEED_API_URL    = os.getenv("FEED_API_URL", "http://localhost:4141")
CONTROL_CHANNEL = "upstox:control"
SERVICE_ID      = os.getenv("SERVICE_ID", "monitor")
HEARTBEAT_SECS  = 15


def _parse_ts(raw_ts) -> float:
    """Parse raw timestamp (ISO string, unix ms/sec, or None) to float unix timestamp in seconds."""
    if raw_ts is None:
        return time.time()
    if isinstance(raw_ts, (int, float)):
        return float(raw_ts / 1000.0) if raw_ts > 1e11 else float(raw_ts)
    if isinstance(raw_ts, str):
        try:
            val = float(raw_ts)
            return val / 1000.0 if val > 1e11 else val
        except ValueError:
            pass
        try:
            clean_str = raw_ts.replace("Z", "+00:00")
            return datetime.datetime.fromisoformat(clean_str).timestamp()
        except Exception:
            pass
    return time.time()


# ── Sync REST helpers (identical to AutoTrading's redis_tick_feed.py) ─────────

_LOCAL_KEY_CACHE: dict[str, str] = {}

def _resolve_symbol(symbol: str) -> str | None:
    """Ask Upstox-Backend to map a display symbol → instrument_key."""
    clean = symbol.upper().replace(".NS", "").replace(".BO", "").strip()
    if clean in _LOCAL_KEY_CACHE:
        return _LOCAL_KEY_CACHE[clean]

    try:
        url = f"{FEED_API_URL}/api/resolve/{urllib.parse.quote(clean)}"
        with urllib.request.urlopen(url, timeout=3) as resp:
            data = json.loads(resp.read().decode())
            if data.get("found") and data.get("instrument_key"):
                _LOCAL_KEY_CACHE[clean] = data["instrument_key"]
                return data["instrument_key"]
    except Exception as e:
        log.warning(f"[TickSubscriber] REST resolve failed for {symbol}: {e}")
    return None


def _subscribe_via_rest(symbol: str, instrument_key: str, name: str = "") -> bool:
    """POST /api/subscribe — tell feed service to start streaming this key."""
    try:
        payload = json.dumps({
            "symbol":         symbol,
            "instrument_key": instrument_key,
            "name":           name,
            "serviceId":      SERVICE_ID,
        }).encode()
        req = urllib.request.Request(
            f"{FEED_API_URL}/api/subscribe",
            data=payload,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            return json.loads(resp.read().decode()).get("ok", False)
    except Exception as e:
        log.warning(f"[TickSubscriber] REST subscribe failed for {symbol}: {e}")
    return False


def _fetch_snapshot_via_rest(instrument_key_or_symbol: str) -> dict | None:
    """Fetch the latest cached tick snapshot from Redis via the feed REST API."""
    try:
        url = f"{FEED_API_URL}/api/snapshot/{urllib.parse.quote(instrument_key_or_symbol)}"
        with urllib.request.urlopen(url, timeout=3) as resp:
            data = json.loads(resp.read().decode())
            if data and data.get("ltp"):
                return data
    except Exception:
        pass
    return None


def _lookup_from_upstox_cdn(symbol: str) -> tuple[str, str] | None:
    """
    Download NSE instruments from Upstox CDN and find the instrument_key.
    Returns (instrument_key, name) or None.
    """
    try:
        with urllib.request.urlopen(
            "https://assets.upstox.com/market-quote/instruments/exchange/NSE.json.gz",
            timeout=15,
        ) as resp:
            instruments = json.loads(gzip.decompress(resp.read()).decode())

        sym_upper = symbol.upper()
        for inst in instruments:
            ts = (inst.get("trading_symbol") or "").upper()
            nm = (inst.get("name") or "").upper()
            if ts == sym_upper or nm == sym_upper or ts.startswith(sym_upper):
                if inst.get("instrument_type") in ("EQUITY", "EQ", "INDEX", None):
                    return inst["instrument_key"], inst.get("name", symbol)
    except Exception as e:
        log.warning(f"[TickSubscriber] CDN lookup failed for {symbol}: {e}")
    return None


# ─────────────────────────────────────────────────────────────────────────────
# TickSubscriber
# ─────────────────────────────────────────────────────────────────────────────

class TickSubscriber:
    """
    Single shared Redis connection that listens to ALL watched symbol channels.

    Attributes
    ──────────
    on_tick : callable
        Set this to an async (or sync) function:
            async def handler(symbol: str, ltp: float, volume: float, ts: float)
        It is called for every live tick received.
    """

    def __init__(self):
        # symbol → instrument_key mapping (resolved on first add_symbol call)
        self._sym_to_key: dict[str, str]  = {}
        # instrument_key → clean display symbol
        self._key_to_sym: dict[str, str]  = {}

        self._client       = None   # redis.asyncio.Redis
        self._pubsub       = None   # redis.asyncio.client.PubSub
        self._listen_task  = None   # asyncio.Task
        self._hb_task      = None   # heartbeat asyncio.Task
        self._running      = False

        # Public callback — replace with your handler
        self.on_tick = None   # async def on_tick(symbol, ltp, volume, ts)

    # ── Lifecycle ─────────────────────────────────────────────────────────────

    async def start(self):
        """Connect to Redis and start the background listener task."""
        if self._running:
            return

        if not REDIS_URL:
            raise RuntimeError("[TickSubscriber] REDIS_URL is not set.")

        import redis.asyncio as aioredis

        self._client = aioredis.from_url(REDIS_URL, decode_responses=True)
        self._pubsub = self._client.pubsub(ignore_subscribe_messages=True)
        await self._pubsub.psubscribe("ticks:*")

        self._running     = True
        self._listen_task = asyncio.create_task(self._listen_loop(), name="monitor-tick-listener")
        self._hb_task     = asyncio.create_task(self._heartbeat_loop(), name="monitor-heartbeat")
        self._poll_task   = asyncio.create_task(self._fallback_poll_loop(), name="monitor-fallback-poller")

        log.info("[TickSubscriber] Started. Pattern subscribed to ticks:*")

    async def stop(self):
        """Unsubscribe from all channels and close Redis connection."""
        self._running = False

        if self._listen_task:
            self._listen_task.cancel()
        if self._hb_task:
            self._hb_task.cancel()
        if getattr(self, "_poll_task", None):
            self._poll_task.cancel()

        try:
            await self._client.publish(
                CONTROL_CHANNEL,
                json.dumps({"action": "unsubscribe_all", "serviceId": SERVICE_ID}),
            )
        except Exception:
            pass

        try:
            await self._pubsub.unsubscribe()
            await self._pubsub.aclose()
        except Exception:
            pass

        try:
            await self._client.aclose()
        except Exception:
            pass

        log.info("[TickSubscriber] Stopped.")

    # ── Add / remove symbols at runtime ──────────────────────────────────────

    async def add_symbol(self, symbol: str) -> bool:
        """
        Start receiving ticks for `symbol`.
        Resolves instrument_key, tells Upstox-Backend to subscribe,
        and subscribes to the Redis channel — all in one call.
        Returns True on success.
        """
        clean = symbol.upper().replace(".NS", "").replace(".BO", "")

        if clean in self._sym_to_key:
            log.info(f"[TickSubscriber] {clean} already subscribed.")
            return True

        # Resolve instrument_key (sync, run in executor)
        loop = asyncio.get_event_loop()
        key = await loop.run_in_executor(None, _resolve_symbol, clean)

        if not key:
            # Fallback: download CDN and register dynamically
            result = await loop.run_in_executor(None, _lookup_from_upstox_cdn, clean)
            if result:
                key, name = result
                await loop.run_in_executor(None, _subscribe_via_rest, clean, key, name)
                log.info(f"[TickSubscriber] Registered {clean} → {key} via CDN.")
            else:
                log.warning(f"[TickSubscriber] Could not resolve {clean}. No ticks will arrive.")
                return False
        else:
            # Tell feed service we want this symbol
            await loop.run_in_executor(None, _subscribe_via_rest, clean, key, clean)

        self._sym_to_key[clean] = key
        self._key_to_sym[key]   = clean

        channel = f"ticks:{key}"
        if self._pubsub:
            await self._pubsub.subscribe(channel)
            log.info(f"[TickSubscriber] Subscribed to channel: {channel} ({clean})")

        # Also notify control channel with BOTH clean symbol and instrument key
        payload_syms = list(set([clean, key]))
        await self._client.publish(
            CONTROL_CHANNEL,
            json.dumps({"action": "subscribe", "serviceId": SERVICE_ID, "symbols": payload_syms}),
        )

        # Check Redis ticks:latest cache for instant tick
        try:
            for k in [key, clean, f"{clean}.NS"]:
                if not k: continue
                cached = await self._client.hget("ticks:latest", k)
                if cached:
                    cdata = json.loads(cached)
                    try:
                        ltp = float(cdata.get("ltp") or cdata.get("price") or 0)
                    except (ValueError, TypeError):
                        ltp = 0.0
                    try:
                        vol = float(cdata.get("volume") or cdata.get("last_quantity") or 0)
                    except (ValueError, TypeError):
                        vol = 0.0
                    ts  = _parse_ts(cdata.get("timestamp"))
                    if ltp > 0 and self.on_tick:
                        log.info(f"[TickSubscriber] ⚡ Instant Redis snapshot for {clean}: ₹{ltp}")
                        if asyncio.iscoroutinefunction(self.on_tick):
                            await self.on_tick(clean, ltp, vol, ts)
                        else:
                            self.on_tick(clean, ltp, vol, ts)
                        break
        except Exception as e:
            log.debug(f"[TickSubscriber] Redis HGET ticks:latest error: {e}")

        # Check for instant cached snapshot via REST as second fallback
        snap = await loop.run_in_executor(None, _fetch_snapshot_via_rest, key)
        if snap and snap.get("ltp"):
            try:
                ltp = float(snap.get("ltp") or snap.get("price") or 0)
            except (ValueError, TypeError):
                ltp = 0.0
            try:
                vol = float(snap.get("volume") or snap.get("last_quantity") or 0)
            except (ValueError, TypeError):
                vol = 0.0
            ts  = _parse_ts(snap.get("timestamp"))
            if ltp > 0 and self.on_tick:
                log.info(f"[TickSubscriber] Instant cached snapshot for {clean}: ₹{ltp}")
                if asyncio.iscoroutinefunction(self.on_tick):
                    await self.on_tick(clean, ltp, vol, ts)
                else:
                    self.on_tick(clean, ltp, vol, ts)

        return True

    async def remove_symbol(self, symbol: str):
        """Stop receiving ticks for `symbol`."""
        clean = symbol.upper().replace(".NS", "").replace(".BO", "")
        key = self._sym_to_key.pop(clean, None)
        if key:
            self._key_to_sym.pop(key, None)
            channel = f"ticks:{key}"
            if self._pubsub:
                await self._pubsub.unsubscribe(channel)
            log.info(f"[TickSubscriber] Unsubscribed from {clean}.")

    # ── Background tasks ──────────────────────────────────────────────────────

    async def _listen_loop(self):
        """
        Main event loop: reads messages from all subscribed Redis channels
        and fires self.on_tick for each one.
        """
        log.info("[TickSubscriber] Listener loop started.")
        try:
            while self._running:
                try:
                    message = await asyncio.wait_for(
                        self._pubsub.get_message(ignore_subscribe_messages=True, timeout=0.5),
                        timeout=2.0,
                    )
                except asyncio.TimeoutError:
                    await asyncio.sleep(0.01)
                    continue

                if not message or message.get("type") not in ("message", "pmessage"):
                    await asyncio.sleep(0.001)
                    continue

                raw_data = message.get("data")
                if not raw_data or not isinstance(raw_data, str):
                    await asyncio.sleep(0.001)
                    continue

                try:
                    tick = json.loads(raw_data)
                except Exception:
                    continue

                # Identify symbol from payload or channel
                raw_sym = str(tick.get("symbol") or "")
                clean_sym = raw_sym.replace(".NS", "").replace(".BO", "").upper()

                channel = message.get("channel", "")
                key = channel.replace("ticks:", "")
                inst_key = str(tick.get("instrument_key") or key)

                symbol = None
                if clean_sym and (clean_sym in self._sym_to_key or not self._sym_to_key):
                    symbol = clean_sym
                elif inst_key in self._key_to_sym:
                    symbol = self._key_to_sym[inst_key]
                elif key in self._key_to_sym:
                    symbol = self._key_to_sym[key]
                elif clean_sym:
                    symbol = clean_sym

                if not symbol:
                    continue

                try:
                    try:
                        ltp = float(tick.get("ltp") or tick.get("price") or 0)
                    except (ValueError, TypeError):
                        ltp = 0.0
                    try:
                        volume = float(tick.get("volume") or tick.get("last_quantity") or 0)
                    except (ValueError, TypeError):
                        volume = 0.0
                    ts = _parse_ts(tick.get("timestamp") or tick.get("exchange_timestamp"))

                    if ltp <= 0:
                        continue

                    # Fire the callback
                    if self.on_tick:
                        if not hasattr(self, "_tick_log_count"):
                            self._tick_log_count = {}
                        cnt = self._tick_log_count.get(symbol, 0) + 1
                        self._tick_log_count[symbol] = cnt
                        if cnt == 1 or cnt % 10 == 0:
                            log.info(f"[TickSubscriber] ⚡ Live Upstox tick: {symbol} @ ₹{ltp:.2f} (tick #{cnt})")

                        if asyncio.iscoroutinefunction(self.on_tick):
                            await self.on_tick(symbol, ltp, volume, ts)
                        else:
                            self.on_tick(symbol, ltp, volume, ts)

                except Exception as e:
                    log.warning(f"[TickSubscriber] Error processing tick for {symbol}: {e}")

        except asyncio.CancelledError:
            pass
        except Exception as e:
            log.error(f"[TickSubscriber] Listener loop crashed: {e}")

    async def _heartbeat_loop(self):
        """Periodically tells Upstox-Backend that this service is still alive."""
        try:
            while self._running:
                await asyncio.sleep(HEARTBEAT_SECS)
                try:
                    await self._client.publish(
                        CONTROL_CHANNEL,
                        json.dumps({"action": "heartbeat", "serviceId": SERVICE_ID}),
                    )
                except Exception:
                    pass
        except asyncio.CancelledError:
            pass

    async def _fallback_poll_loop(self):
        """
        Polls quotes periodically if no WebSocket tick arrives,
        guaranteeing indicators and watchers evaluate even when markets/feeds are quiet.
        """
        loop = asyncio.get_event_loop()
        while self._running:
            await asyncio.sleep(3.0)
            symbols = list(self._sym_to_key.keys())
            if not symbols:
                continue

            for sym in symbols:
                # If no recent tick in last 4s, fetch latest price from Backend API or Redis
                now = time.time()
                last_ts = getattr(self, f"_last_tick_time_{sym}", 0)
                if now - last_ts < 3.5:
                    continue

                def _fetch_quote(s: str) -> float | None:
                    # 1. Check live simulation feed snapshot first (port 4141)
                    try:
                        clean_s = s.upper().replace(".NS", "").replace(".BO", "")
                        url_sim = f"{FEED_API_URL}/api/snapshot/{clean_s}"
                        req_sim = urllib.request.Request(url_sim, headers={"User-Agent": "PaperBull-Monitor"})
                        with urllib.request.urlopen(req_sim, timeout=1.5) as resp:
                            if resp.status == 200:
                                snap = json.loads(resp.read().decode())
                                p = float(snap.get("ltp") or snap.get("price") or 0)
                                if p > 0:
                                    return p
                    except Exception:
                        pass

                    # 2. Fallback to Stockify-Backend REST API (port 4000)
                    try:
                        url = f"http://localhost:4000/api/stocks/{s}/quote"
                        req = urllib.request.Request(url, headers={"User-Agent": "PaperBull-Monitor"})
                        with urllib.request.urlopen(req, timeout=2) as resp:
                            if resp.status == 200:
                                q = json.loads(resp.read().decode())
                                return float(q.get("price") or q.get("regularMarketPrice") or 0)
                    except Exception:
                        return None
                    return None

                try:
                    price = await loop.run_in_executor(None, _fetch_quote, sym)
                    if price and price > 0 and self.on_tick:
                        setattr(self, f"_last_tick_time_{sym}", now)
                        if asyncio.iscoroutinefunction(self.on_tick):
                            await self.on_tick(sym, price, 100.0, now)
                        else:
                            self.on_tick(sym, price, 100.0, now)
                except Exception:
                    pass

    # ── Convenience ───────────────────────────────────────────────────────────

    @property
    def watched_symbols(self) -> list[str]:
        return list(self._sym_to_key.keys())
