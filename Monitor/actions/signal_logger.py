"""
actions/signal_logger.py
────────────────────────
Logs and persists triggered indicator signals for audit trails,
historical charts, and dashboard history tables.

Stores in memory (fast queries) + persists to data/signals.json.
"""

import os
import json
import logging
from collections import deque
from datetime import datetime

log = logging.getLogger(__name__)

DATA_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data")
SIGNALS_FILE = os.path.join(DATA_DIR, "signals.json")
MAX_HISTORY = 1000


class SignalLogger:
    def __init__(self, max_history: int = MAX_HISTORY):
        self.max_history = max_history
        self._history: deque[dict] = deque(maxlen=max_history)
        self._load()

    def _load(self):
        """Load past signals from disk if available."""
        if not os.path.exists(SIGNALS_FILE):
            return
        try:
            with open(SIGNALS_FILE, "r", encoding="utf-8") as f:
                records = json.load(f)
                if isinstance(records, list):
                    for r in records[-self.max_history:]:
                        self._history.append(r)
            log.info(f"[SignalLogger] Loaded {len(self._history)} historical signals from disk.")
        except Exception as e:
            log.warning(f"[SignalLogger] Could not load signals file: {e}")

    def _save(self):
        """Persist current signals buffer to disk."""
        try:
            os.makedirs(DATA_DIR, exist_ok=True)
            with open(SIGNALS_FILE, "w", encoding="utf-8") as f:
                json.dump(list(self._history), f, indent=2)
        except Exception as e:
            log.warning(f"[SignalLogger] Failed to save signals to disk: {e}")

    def log_signal(
        self,
        watcher_id: str,
        symbol: str,
        price: float | None,
        strategy_name: str,
        reason: str,
        indicators: dict,
        timestamp: float | None = None,
    ) -> dict:
        """Record a new triggered signal event."""
        record = {
            "id":            f"{symbol}_{int(timestamp or datetime.utcnow().timestamp())}_{len(self._history)}",
            "watcher_id":    watcher_id,
            "symbol":        symbol.upper(),
            "price":         price,
            "strategy_name": strategy_name,
            "reason":        reason,
            "indicators":    indicators or {},
            "timestamp":     timestamp or datetime.utcnow().timestamp(),
            "created_at":    datetime.utcnow().isoformat() + "Z",
        }
        self._history.append(record)
        self._save()
        return record

    def get_signals(
        self,
        symbol: str | None = None,
        watcher_id: str | None = None,
        limit: int = 50,
    ) -> list[dict]:
        """Query signals with optional filtering and reverse chronological ordering."""
        results = list(self._history)
        if symbol:
            sym_clean = symbol.upper().replace(".NS", "")
            results = [r for r in results if r["symbol"] == sym_clean]
        if watcher_id:
            results = [r for r in results if r["watcher_id"] == watcher_id]

        # Return latest first
        return results[::-1][:limit]

    def clear(self):
        """Clear signal history."""
        self._history.clear()
        self._save()


signal_logger = SignalLogger()
