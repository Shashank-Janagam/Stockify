"""
watchers/watcher.py
────────────────────
One Watcher = one stock being monitored with one strategy.

Lifecycle
─────────
  1. warm_up()         → load Yahoo history into CandleBuffer
  2. on_tick(...)      → called by TickSubscriber for every live price tick
  3. _handle_tick(...) → updates CandleBuffer, runs SignalEvaluator on candle close
  4. _dispatch(...)    → fires actions (broadcast to WebSocket clients, notifications)
"""

import time
import asyncio
import logging
from datetime import datetime

from core.candle_buffer  import CandleBuffer
from core.signal_evaluator import SignalEvaluator
from actions.notifier      import notifier
from actions.signal_logger import signal_logger

log = logging.getLogger(__name__)


class Watcher:
    """
    Monitors a single (symbol, strategy) pair.

    Parameters
    ──────────
    watcher_id    : Unique string ID (e.g. "user123_TCS_rsi_oversold")
    symbol        : NSE symbol without .NS (e.g. "TCS", "RELIANCE")
    strategy      : Raw strategy dict (same JSON used by AutoTrading)
    actions       : dict describing what to do on signal:
                    { "dashboard": True, "notify": ["telegram"] }
    interval_sec  : Candle interval in seconds (default 60 = 1-minute candles)
    cooldown_sec  : Minimum seconds between two consecutive signal alerts
    """

    def __init__(
        self,
        watcher_id:   str,
        symbol:       str,
        strategy:     dict,
        actions:      dict     | None = None,
        interval_sec: int      = 60,
        cooldown_sec: int      = 300,
        warmup_candles: int    = 200,
        watcher_name: str      | None = None,
    ):
        self.watcher_id   = watcher_id
        self.watcher_name = watcher_name or (actions.get("name") if actions else None) or watcher_id
        self.symbol       = symbol.upper().replace(".NS", "")
        self.strategy     = strategy
        self.actions      = actions or {"dashboard": True}
        self.interval_sec = interval_sec
        self.cooldown_sec = cooldown_sec

        # Core components
        self.buffer    = CandleBuffer(
            symbol          = self.symbol,
            interval_seconds= interval_sec,
            warmup_candles  = warmup_candles,
        )
        self.evaluator = SignalEvaluator(strategy)

        # State
        self._last_signal_ts    : float            = 0.0
        self._last_tick_ts      : float            = 0.0
        self._last_tick_price   : float | None     = None
        self._last_indicators   : dict             = {}
        self._signal_count      : int              = 0
        self._tick_count        : int              = 0
        self.started_at         : str              = datetime.utcnow().isoformat()
        self.warmed_up          : bool             = False

        # Optional callbacks set by watcher_manager
        self.on_broadcast       = None   # async (event: dict) → None
        self.on_notification    = None   # async (symbol, reason) → None

    # ── Warm-up ───────────────────────────────────────────────────────────────

    async def warm_up(self):
        """Load historical candles from Yahoo Finance into the buffer and pre-calc indicators."""
        count = await self.buffer.warm_up()
        self.warmed_up = True
        log.info(f"[Watcher:{self.watcher_id}] Warm-up done — {count} candles loaded.")

        if count > 0 and len(self.buffer._candles) > 0:
            last_candle = self.buffer._candles[-1]
            if self._last_tick_price is None:
                self._last_tick_price = last_candle.get("close")
                self._last_tick_ts    = float(last_candle.get("t", time.time()))

            df = self.buffer.to_dataframe(include_live=True)
            if not df.empty:
                try:
                    result = self.evaluator.evaluate(df)
                    self._last_indicators = result.get("indicators", {})
                    self._last_reason     = result.get("reason", "")
                    self._last_signal     = bool(result.get("signal", False))
                    log.info(f"[Watcher:{self.watcher_id}] Warmup evaluation: Signal={self._last_signal}, Reason={self._last_reason}")
                    if self.actions.get("dashboard") and self.on_broadcast:
                        await self._broadcast_indicators(result)

                    # If condition met immediately on startup, dispatch signal
                    if self._last_signal:
                        now = time.time()
                        self._last_signal_ts = now
                        self._signal_count += 1
                        await self._dispatch_signal(result)
                except Exception as e:
                    log.error(f"[Watcher:{self.watcher_id}] Warmup indicator eval error: {e}")

    # ── Tick handler (called by TickSubscriber) ───────────────────────────────

    async def on_tick(self, symbol: str, ltp: float, volume: float, ts: float):
        """
        Receives each live price tick.
        Updates the candle buffer; if a candle completes → runs indicators → dispatches.
        """
        if symbol.upper() != self.symbol:
            return

        self._tick_count      += 1
        self._last_tick_ts     = ts or time.time()
        self._last_tick_price  = ltp

        candle_completed = self.buffer.append_tick(ltp, volume, ts)

        # Always broadcast the latest tick to WebSocket clients (for the live price line)
        if self.actions.get("dashboard"):
            await self._broadcast_tick(ltp)

        # Refresh indicators every 1 second or when candle completes
        now = time.time()
        if candle_completed or (now - getattr(self, "_last_eval_ts", 0) >= 1.0):
            self._last_eval_ts = now
            await self._handle_candle_close(is_candle_closed=candle_completed)

    # ── Candle close → indicator calc → signal check ──────────────────────────

    async def _handle_candle_close(self, is_candle_closed: bool = True):
        """Run indicator engine on the latest candles and dispatch if signal fires."""
        df = self.buffer.to_dataframe(include_live=True)

        try:
            result = self.evaluator.evaluate(df)
            self._last_indicators = result.get("indicators", {})
            self._last_reason     = result.get("reason", "")
            self._last_signal     = bool(result.get("signal", False))
        except Exception as e:
            log.error(f"[Watcher:{self.watcher_id}] Evaluator error: {e}")
            return

        # Always broadcast indicator snapshot to dashboard (even without signal)
        if self.actions.get("dashboard"):
            await self._broadcast_indicators(result)

        # Fire actions if the signal is True AND cooldown has passed
        if result.get("signal"):
            now = time.time()
            if now - self._last_signal_ts >= self.cooldown_sec:
                self._last_signal_ts = now
                self._signal_count  += 1
                await self._dispatch_signal(result)

    # ── Broadcast tick to WebSocket ───────────────────────────────────────────

    async def _broadcast_tick(self, ltp: float):
        """Send a lightweight TICK event to all connected dashboard clients."""
        if not self.on_broadcast:
            return
        event = {
            "type":       "TICK",
            "watcher_id": self.watcher_id,
            "symbol":     self.symbol,
            "price":      ltp,
            "timestamp":  self._last_tick_ts,
        }
        try:
            await self.on_broadcast(event)
        except Exception as e:
            log.warning(f"[Watcher:{self.watcher_id}] Broadcast TICK error: {e}")

    # ── Broadcast indicator values to WebSocket ───────────────────────────────

    async def _broadcast_indicators(self, result: dict):
        """Send a full INDICATORS event (called once per completed candle)."""
        if not self.on_broadcast:
            return
        event = {
            "type":         "INDICATORS",
            "watcher_id":   self.watcher_id,
            "symbol":       self.symbol,
            "price":        result.get("latest_close"),
            "indicators":   result.get("indicators", {}),
            "signal":       result.get("signal", False),
            "reason":       result.get("reason"),
            "timestamp":    self._last_tick_ts,
            "candle_count": self.buffer.candle_count,
        }
        try:
            await self.on_broadcast(event)
        except Exception as e:
            log.warning(f"[Watcher:{self.watcher_id}] Broadcast INDICATORS error: {e}")

    # ── Signal dispatch (notification + dashboard alert + history) ───────────

    async def _dispatch_signal(self, result: dict):
        """Signal triggered! Send a prominent alert to dashboard + notifications + logger."""
        latest_price = result.get("latest_close")
        reason_str   = result.get("reason", "")
        ind_dict     = result.get("indicators", {})

        log.info(
            f"🔔 [Watcher:{self.watcher_id}] SIGNAL on {self.symbol} @ ₹{latest_price} — {reason_str}"
        )

        # 1. Log to history store
        signal_logger.log_signal(
            watcher_id    = self.watcher_id,
            symbol        = self.symbol,
            price         = latest_price,
            strategy_name = self.watcher_id,
            reason        = reason_str,
            indicators    = ind_dict,
            timestamp     = self._last_signal_ts,
        )

        # 2. Dashboard WebSocket alert
        if self.on_broadcast:
            event = {
                "type":       "SIGNAL",
                "watcher_id": self.watcher_id,
                "symbol":     self.symbol,
                "price":      latest_price,
                "reason":     reason_str,
                "indicators": ind_dict,
                "timestamp":  self._last_signal_ts,
            }
            try:
                await self.on_broadcast(event)
            except Exception as e:
                log.warning(f"[Watcher:{self.watcher_id}] Broadcast SIGNAL error: {e}")

        # 3. External & In-App notifications
        try:
            await notifier.dispatch_alert(
                symbol         = self.symbol,
                price          = latest_price,
                strategy_name  = self.watcher_name or self.watcher_id,
                reason         = reason_str,
                indicators     = ind_dict,
                actions_config = self.actions,
                timestamp      = self._last_signal_ts,
            )
        except Exception as e:
            log.warning(f"[Watcher:{self.watcher_id}] Notifier error: {e}")

        # 4. Optional custom callback
        if self.on_notification:
            try:
                await self.on_notification(self.symbol, reason_str)
            except Exception as e:
                log.warning(f"[Watcher:{self.watcher_id}] Custom notification callback error: {e}")

    # ── Serialization ─────────────────────────────────────────────────────────

    def to_dict(self) -> dict:
        latest_p = self._last_tick_price
        if latest_p is None and len(self.buffer._candles) > 0:
            latest_p = self.buffer._candles[-1].get("close")

        ind = dict(self._last_indicators)
        if not ind and (len(self.buffer._candles) > 0 or self.buffer._live is not None):
            try:
                from core.signal_evaluator import _compute_indicator_snapshot
                df = self.buffer.to_dataframe(include_live=True)
                ind = _compute_indicator_snapshot(df)
                self._last_indicators = ind
            except Exception as e:
                log.warning(f"[Watcher:{self.watcher_id}] to_dict indicator calc error: {e}")

        return {
            "watcher_id":    self.watcher_id,
            "symbol":        self.symbol,
            "strategy":      self.strategy,
            "actions":       self.actions,
            "interval_sec":  self.interval_sec,
            "cooldown_sec":  self.cooldown_sec,
            "warmed_up":     self.warmed_up,
            "candle_count":  self.buffer.candle_count,
            "tick_count":    self._tick_count,
            "signal_count":  self._signal_count,
            "last_price":    latest_p,
            "indicators":    ind,
            "last_reason":   getattr(self, "_last_reason", None),
            "last_signal":   getattr(self, "_last_signal", False),
            "started_at":    self.started_at,
        }
