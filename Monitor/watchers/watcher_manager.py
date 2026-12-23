"""
watchers/watcher_manager.py
────────────────────────────
Central registry for all active Watchers.

Responsibilities
────────────────
• Create and store Watcher instances.
• Plug them into the shared TickSubscriber (routes ticks to the right watcher).
• Manage the shared WebSocket broadcaster so all watchers can push events.
• Provide CRUD operations for the REST API (add / remove / list).
"""

import asyncio
import logging
import time
from datetime import datetime
from typing import Any

from core.tick_subscriber import TickSubscriber
from watchers.watcher      import Watcher
from core.baskets          import resolve_basket_symbols

log = logging.getLogger(__name__)


class WatcherManager:
    """
    Singleton-style manager. Import and use the global `manager` instance.

    Usage
    ─────
        from watchers.watcher_manager import manager

        # On app startup
        await manager.start()

        # Add a watcher
        wid = await manager.add_watcher(symbol="TCS", strategy={...}, actions={...})

        # Remove a watcher
        await manager.remove_watcher(wid)

        # On app shutdown
        await manager.stop()
    """

    def __init__(self):
        self._watchers: dict[str, Watcher] = {}   # watcher_id → Watcher
        self._groups:   dict[str, dict]    = {}   # group_id → group dict
        self._ticker   = TickSubscriber()
        self._ws_clients: set = set()   # connected WebSocket objects

        # Wire TickSubscriber to call _on_tick
        self._ticker.on_tick = self._on_tick

    # ── Lifecycle ─────────────────────────────────────────────────────────────

    async def start(self):
        """Start the shared Redis tick listener."""
        await self._ticker.start()
        # Re-register any existing watchers' symbols
        for w in self._watchers.values():
            await self._ticker.add_symbol(w.symbol)
        log.info("[WatcherManager] Started.")

    async def stop(self):
        """Stop all watchers and disconnect from Redis."""
        await self._ticker.stop()
        log.info("[WatcherManager] Stopped.")

    def get_latest_price(self, symbol: str) -> float | None:
        """Return the most recent price seen for this symbol across active watchers or cache."""
        clean = symbol.upper().replace(".NS", "").replace(".BO", "").strip()
        for w in self._watchers.values():
            if w.symbol == clean and w._last_tick_price is not None:
                return float(w._last_tick_price)
        return None

    # ── WebSocket client management ───────────────────────────────────────────

    def add_ws_client(self, ws):
        self._ws_clients.add(ws)

    def remove_ws_client(self, ws):
        self._ws_clients.discard(ws)

    async def _broadcast(self, event: dict):
        """Fan-out an event to all connected WebSocket clients."""
        import json

        # Track triggers in bulk alert groups
        if event.get("type") == "SIGNAL":
            wid = event.get("watcher_id")
            w = self._watchers.get(wid)
            gid = (w.actions.get("group_id") if w and w.actions else None) or event.get("group_id")
            if gid and gid in self._groups:
                trigger_entry = {
                    "symbol": event.get("symbol"),
                    "price": event.get("price"),
                    "reason": event.get("reason"),
                    "timestamp": event.get("timestamp") or datetime.utcnow().isoformat(),
                }
                self._groups[gid]["triggers"].insert(0, trigger_entry)
                self._groups[gid]["triggers"] = self._groups[gid]["triggers"][:30]

        dead = set()
        for ws in self._ws_clients:
            try:
                await ws.send_json(event)
            except Exception:
                dead.add(ws)
        for ws in dead:
            self._ws_clients.discard(ws)

    # ── Tick routing ──────────────────────────────────────────────────────────

    async def _on_tick(self, symbol: str, ltp: float, volume: float, ts: float):
        """
        Called by TickSubscriber for every live tick.
        Routes it to ALL watchers watching this symbol.
        """
        # Multiple watchers can watch the same symbol with different strategies
        tasks = [
            w.on_tick(symbol, ltp, volume, ts)
            for w in self._watchers.values()
            if w.symbol == symbol
        ]
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)

    # ── CRUD ──────────────────────────────────────────────────────────────────

    async def add_watcher(
        self,
        symbol:        str,
        strategy:      dict,
        actions:       dict  | None = None,
        watcher_name:  str   | None = None,
        interval_sec:  int          = 60,
        cooldown_sec:  int          = 300,
        warmup_candles: int         = 200,
        initial_price: float | None = None,
    ) -> str:
        """
        Create and register a new Watcher.
        Deduplicates identical active watchers for the same (user_id, symbol, strategy)
        so retries/fallbacks never create multiple alerts for one setting.
        Returns the watcher_id string.
        """
        import json as _json

        clean_sym = symbol.upper().replace(".NS", "").replace(".BO", "").strip()
        req_uid = (actions or {}).get("user_id")
        try:
            req_strat_key = _json.dumps(strategy or {}, sort_keys=True)
        except Exception:
            req_strat_key = str(strategy)

        for existing_id, w in self._watchers.items():
            if w.symbol != clean_sym:
                continue
            existing_uid = (w.actions or {}).get("user_id")
            if req_uid and existing_uid and req_uid != existing_uid:
                continue
            try:
                existing_strat_key = _json.dumps(w.strategy or {}, sort_keys=True)
            except Exception:
                existing_strat_key = str(w.strategy)
            if existing_strat_key == req_strat_key:
                log.info(f"[WatcherManager] Reusing existing watcher {existing_id} for {clean_sym} (deduplicated)")
                return existing_id

        # Build a stable, human-readable ID
        name_slug   = (watcher_name or "watch").lower().replace(" ", "_")
        watcher_id  = f"{clean_sym}_{name_slug}_{int(time.time())}"

        watcher = Watcher(
            watcher_id    = watcher_id,
            symbol        = clean_sym,
            strategy      = strategy,
            actions       = actions,
            interval_sec  = interval_sec,
            cooldown_sec  = cooldown_sec,
            warmup_candles= warmup_candles,
            watcher_name  = watcher_name,
        )

        if initial_price and initial_price > 0:
            watcher._last_tick_price = initial_price

        # Wire callbacks
        watcher.on_broadcast    = self._broadcast
        watcher.on_notification = None   # Phase 4: wire notifier here

        # Store before warm-up so ticks aren't missed
        self._watchers[watcher_id] = watcher

        # Ensure TickSubscriber is listening for this symbol
        await self._ticker.add_symbol(clean_sym)

        # Warm-up: load history and calibrate to live/initial price
        async def _warmup_and_calibrate():
            await watcher.warm_up()
            eff_price = initial_price
            if not eff_price or eff_price <= 0:
                try:
                    import urllib.request
                    url_sim = f"http://localhost:4141/api/snapshot/{clean_sym}"
                    req = urllib.request.Request(url_sim, headers={"User-Agent": "PaperBull-Monitor"})
                    with urllib.request.urlopen(req, timeout=1.5) as resp:
                        if resp.status == 200:
                            snap = json.loads(resp.read().decode())
                            eff_price = float(snap.get("ltp") or snap.get("price") or 0)
                except Exception:
                    pass

            if eff_price and eff_price > 0:
                watcher._last_tick_price = eff_price
                watcher.buffer.append_tick(eff_price, ts=time.time())
                await watcher._handle_candle_close(is_candle_closed=True)

        asyncio.create_task(_warmup_and_calibrate())

        log.info(f"[WatcherManager] Added watcher: {watcher_id}")
        return watcher_id

    async def remove_watcher(self, watcher_id: str) -> bool:
        """Remove a watcher. If no other watcher needs the same symbol, unsubscribe it."""
        if watcher_id not in self._watchers:
            return False

        watcher = self._watchers.pop(watcher_id)
        symbol  = watcher.symbol

        # Check if any other watcher still needs this symbol
        still_needed = any(w.symbol == symbol for w in self._watchers.values())
        if not still_needed:
            await self._ticker.remove_symbol(symbol)

        log.info(f"[WatcherManager] Removed watcher: {watcher_id}")
        return True

    def get_watcher(self, watcher_id: str) -> Watcher | None:
        return self._watchers.get(watcher_id)

    def list_watchers(self) -> list[dict]:
        return [w.to_dict() for w in self._watchers.values()]

    @property
    def watched_symbols(self) -> list[str]:
        return list({w.symbol for w in self._watchers.values()})

    # ── Bulk Alert Groups ─────────────────────────────────────────────────────

    async def create_group(
        self,
        name: str,
        basket_id: str,
        symbols: list[str],
        strategy: dict,
        actions: dict,
        condition_type: str = "custom",
        threshold_pct: float | None = None,
        user_id: str | None = None,
        cooldown_sec: int = 300,
    ) -> dict:
        """Create a bulk monitoring group covering a list or basket of stocks."""
        clean_symbols = [s.upper().replace(".NS", "").replace(".BO", "").strip() for s in symbols if s]
        clean_symbols = list(dict.fromkeys(clean_symbols))

        ts = int(time.time())
        slug = basket_id.lower().replace(" ", "_")
        group_id = f"grp_{slug}_{ts}"

        # Create all watchers concurrently in parallel to avoid HTTP read timeouts
        async def _add_single_group_watcher(sym: str) -> str | None:
            try:
                w_actions = dict(actions)
                w_actions["group_id"] = group_id
                w_actions["group_name"] = name
                w_actions["user_id"] = user_id
                w_actions["stock_name"] = sym

                return await self.add_watcher(
                    symbol         = sym,
                    strategy       = strategy,
                    actions        = w_actions,
                    watcher_name   = f"{sym} ({name})",
                    interval_sec   = 60,
                    cooldown_sec   = cooldown_sec,
                    warmup_candles = 60,
                )
            except Exception as e:
                log.warning(f"[WatcherManager] Failed to add watcher for {sym} in group {group_id}: {e}")
                return None

        tasks = [_add_single_group_watcher(sym) for sym in clean_symbols]
        results = await asyncio.gather(*tasks, return_exceptions=True)
        created_watcher_ids = [r for r in results if isinstance(r, str)]

        group_record = {
            "group_id": group_id,
            "name": name,
            "basket_id": basket_id,
            "symbols": clean_symbols,
            "excluded_symbols": [],
            "condition_type": condition_type,
            "threshold_pct": threshold_pct,
            "strategy": strategy,
            "actions": actions,
            "user_id": user_id,
            "cooldown_sec": cooldown_sec,
            "active": True,
            "watcher_ids": created_watcher_ids,
            "triggers": [],
            "created_at": datetime.utcnow().isoformat(),
        }

        self._groups[group_id] = group_record
        log.info(f"[WatcherManager] Created bulk group {group_id} covering {len(clean_symbols)} stocks.")
        return group_record

    def list_groups(self, user_id: str | None = None) -> list[dict]:
        """List all bulk groups with summary counts and recent triggers."""
        results = []
        for g in self._groups.values():
            if user_id and g.get("user_id") and str(g.get("user_id")) != str(user_id):
                continue
            item = dict(g)
            item["total_count"] = len(g.get("symbols", [])) + len(g.get("excluded_symbols", []))
            item["active_count"] = len(g.get("symbols", []))
            results.append(item)
        return results

    def get_group(self, group_id: str) -> dict | None:
        return self._groups.get(group_id)

    async def toggle_group(self, group_id: str, active: bool | None = None) -> dict | None:
        """Pause or resume the entire group with 1 action."""
        if group_id not in self._groups:
            return None

        group = self._groups[group_id]
        new_state = (not group["active"]) if active is None else bool(active)
        group["active"] = new_state

        if not new_state:
            for wid in list(group.get("watcher_ids", [])):
                await self.remove_watcher(wid)
            group["watcher_ids"] = []
            log.info(f"[WatcherManager] Paused bulk group {group_id}.")
        else:
            async def _resume_single_watcher(sym: str) -> str | None:
                try:
                    w_actions = dict(group.get("actions", {}))
                    w_actions["group_id"] = group_id
                    w_actions["group_name"] = group["name"]
                    w_actions["user_id"] = group.get("user_id")
                    w_actions["stock_name"] = sym

                    return await self.add_watcher(
                        symbol         = sym,
                        strategy       = group["strategy"],
                        actions        = w_actions,
                        watcher_name   = f"{sym} ({group['name']})",
                        interval_sec   = 60,
                        cooldown_sec   = group.get("cooldown_sec", 300),
                        warmup_candles = 60,
                    )
                except Exception as e:
                    log.warning(f"[WatcherManager] Error resuming watcher for {sym}: {e}")
                    return None

            resume_tasks = [_resume_single_watcher(sym) for sym in group.get("symbols", [])]
            resume_results = await asyncio.gather(*resume_tasks, return_exceptions=True)
            created = [r for r in resume_results if isinstance(r, str)]
            group["watcher_ids"] = created
            log.info(f"[WatcherManager] Resumed bulk group {group_id} ({len(created)} watchers).")

        return group

    async def exclude_group_symbol(self, group_id: str, symbol: str, exclude: bool = True) -> dict | None:
        """Exclude or re-include a specific stock in a bulk group."""
        if group_id not in self._groups:
            return None

        group = self._groups[group_id]
        clean_sym = symbol.upper().replace(".NS", "").replace(".BO", "").strip()

        if exclude:
            if clean_sym in group["symbols"]:
                group["symbols"].remove(clean_sym)
            if clean_sym not in group["excluded_symbols"]:
                group["excluded_symbols"].append(clean_sym)

            to_remove = []
            for wid in group.get("watcher_ids", []):
                w = self._watchers.get(wid)
                if w and w.symbol == clean_sym:
                    await self.remove_watcher(wid)
                    to_remove.append(wid)
            group["watcher_ids"] = [wid for wid in group["watcher_ids"] if wid not in to_remove]
        else:
            if clean_sym in group["excluded_symbols"]:
                group["excluded_symbols"].remove(clean_sym)
            if clean_sym not in group["symbols"]:
                group["symbols"].append(clean_sym)

            if group["active"]:
                w_actions = dict(group.get("actions", {}))
                w_actions["group_id"] = group_id
                w_actions["group_name"] = group["name"]
                w_actions["user_id"] = group.get("user_id")
                w_actions["stock_name"] = clean_sym

                wid = await self.add_watcher(
                    symbol         = clean_sym,
                    strategy       = group["strategy"],
                    actions        = w_actions,
                    watcher_name   = f"{clean_sym} ({group['name']})",
                    interval_sec   = 60,
                    cooldown_sec   = group.get("cooldown_sec", 300),
                    warmup_candles = 60,
                )
                group["watcher_ids"].append(wid)

        return group

    async def add_group_symbols(self, group_id: str, new_symbols: list[str]) -> dict | None:
        """Add new stocks to an existing group (e.g. when watchlist grows)."""
        if group_id not in self._groups:
            return None

        group = self._groups[group_id]
        for s in new_symbols:
            clean = s.upper().replace(".NS", "").replace(".BO", "").strip()
            if clean and clean not in group["symbols"] and clean not in group["excluded_symbols"]:
                group["symbols"].append(clean)
                if group["active"]:
                    w_actions = dict(group.get("actions", {}))
                    w_actions["group_id"] = group_id
                    w_actions["group_name"] = group["name"]
                    w_actions["user_id"] = group.get("user_id")
                    w_actions["stock_name"] = clean

                    wid = await self.add_watcher(
                        symbol         = clean,
                        strategy       = group["strategy"],
                        actions        = w_actions,
                        watcher_name   = f"{clean} ({group['name']})",
                        interval_sec   = 60,
                        cooldown_sec   = group.get("cooldown_sec", 300),
                        warmup_candles = 60,
                    )
                    group["watcher_ids"].append(wid)

        return group

    async def remove_group(self, group_id: str) -> bool:
        """Completely delete a bulk group and remove all of its active watchers."""
        if group_id not in self._groups:
            return False

        group = self._groups.pop(group_id)
        for wid in group.get("watcher_ids", []):
            await self.remove_watcher(wid)

        log.info(f"[WatcherManager] Deleted bulk group {group_id}.")
        return True


# ── Global singleton instance ─────────────────────────────────────────────────
manager = WatcherManager()
