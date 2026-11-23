import os
import json
import logging
import requests
from typing import Optional, List, Dict, Any
from langchain_core.tools import tool
from langchain_core.runnables.config import RunnableConfig

log = logging.getLogger("aegis.monitor_tools")

MONITOR_URL = os.getenv("MONITOR_URL", "http://localhost:8001")
NODE_BACKEND_URL = os.getenv("STOCKIFY_API_URL", "http://localhost:4000")
FEED_SIMULATOR_URL = os.getenv("FEED_API_URL", "http://localhost:4141")


def _get_live_feed_price(symbol: str) -> Optional[float]:
    """Fetch current live tick price directly from Simulator/Upstox-Backend/Monitor."""
    clean = symbol.upper().replace(".NS", "").replace(".BO", "").strip()
    
    # 1. Try Feed Simulator REST API (port 4141)
    for url in [
        f"{FEED_SIMULATOR_URL}/api/snapshot/{clean}",
        f"{FEED_SIMULATOR_URL}/api/stocks",
        f"{MONITOR_URL}/api/watchers/for-symbol/{clean}",
    ]:
        try:
            res = requests.get(url, timeout=1.5)
            if res.status_code == 200:
                data = res.json()
                if isinstance(data, dict):
                    # Check direct snapshot {ltp: ...} or {price: ...}
                    if data.get("ltp"):
                        return float(data["ltp"])
                    if data.get("price"):
                        return float(data["price"])
                    # Check /for-symbol/{symbol} watchers
                    watchers = data.get("watchers", [])
                    if watchers and watchers[0].get("last_price"):
                        return float(watchers[0]["last_price"])
                    # Check /api/stocks list or map
                    if clean in data:
                        return float(data[clean].get("price") or data[clean].get("ltp") or 0)
        except Exception:
            pass

    # 2. Try Node.js Backend API
    try:
        res = requests.get(f"{NODE_BACKEND_URL}/api/stocks/{clean}/quote", timeout=1.5)
        if res.status_code == 200:
            q = res.json()
            p = q.get("regularMarketPrice") or q.get("current_price") or q.get("price")
            if p:
                return float(p)
    except Exception:
        pass

    return None


def _uid_from_config(config: RunnableConfig) -> Optional[str]:
    if not config:
        return None
    return config.get("configurable", {}).get("uid")


@tool
def create_stock_alert(
    symbol: str,
    rule_type: str = "drop_pct",
    threshold_pct: Optional[float] = 5.0,
    target_price: Optional[float] = None,
    prompt: Optional[str] = None,
    name: Optional[str] = None,
    notify_inapp: bool = True,
    notify_telegram: bool = True,
    notify_whatsapp: bool = True,
    notify_email: bool = True,
    config: RunnableConfig = None,
) -> str:
    """
    Create a live real-time price or indicator alert for a single Indian stock.
    Use this when the user asks Aegis to monitor or alert them on a specific stock.

    Args:
        symbol: Clean stock ticker (e.g. 'TCS', 'RELIANCE', 'INFY', 'HDFCBANK').
        rule_type: One of 'drop_pct', 'rise_pct', 'target_price', 'prompt', 'rsi_oversold'.
        threshold_pct: Percentage movement threshold (e.g. 5.0 for a 5% drop or rise).
        target_price: Absolute price target in INR if rule_type is 'target_price' (e.g. 3500.0).
        prompt: Plain-English condition if rule_type is 'prompt' (e.g. 'Alert when RSI drops below 30').
        name: Optional custom rule name (e.g. 'TCS 5% Drop Alert').
        notify_inapp: Notify inside PaperBull web app dashboard (default True).
        notify_telegram: Send alert to user's Telegram (default True).
        notify_whatsapp: Send alert via WhatsApp (default False).
        notify_email: Send alert via email (default True).
    """
    clean_sym = symbol.upper().replace(".NS", "").replace(".BO", "").strip()
    uid = _uid_from_config(config)

    # Resolve live price from active simulator/feed first to prevent price desync
    live_price = _get_live_feed_price(clean_sym)

    # Determine comparison operator if target_price is specified
    comp = None
    norm_rule_type = rule_type
    if target_price is not None:
        norm_rule_type = "target"
        # Determine whether user wants alert below or above target_price
        if prompt:
            p_lower = prompt.lower()
            if any(w in p_lower for w in ["below", "under", "less", "drop", "fall", "dip", "<="]):
                comp = "<="
            elif any(w in p_lower for w in ["above", "over", "greater", "cross", "reach", "rise", "hit", ">="]):
                comp = ">="
        elif live_price and live_price > 0:
            comp = "<=" if target_price <= live_price else ">="

    payload = {
        "symbol": clean_sym,
        "rule_type": norm_rule_type,
        "current_price": live_price,
        "threshold_pct": threshold_pct,
        "target_price": target_price,
        "comparison": comp,
        "prompt": prompt,
        "name": name or f"{clean_sym} Alert",
        "user_id": uid,
        "whatsapp_number": os.getenv("DEFAULT_WHATSAPP_NUMBER", "+919573986621"),
        "notify_inapp": notify_inapp,
        "notify_telegram": notify_telegram,
        "notify_whatsapp": notify_whatsapp,
        "notify_email": notify_email,
    }

    try:
        res = requests.post(
            f"{MONITOR_URL}/api/watchers/quick-rule",
            json=payload,
            headers={"Content-Type": "application/json"},
            timeout=25,
        )
        if res.status_code in (200, 201):
            data = res.json()
            rule_summary = data.get("summary") or f"Alert activated for {clean_sym}"
            return json.dumps({
                "status": "monitor_created",
                "type": "single",
                "symbol": clean_sym,
                "rule_type": rule_type,
                "threshold_pct": threshold_pct,
                "target_price": target_price,
                "watcher_id": data.get("watcher_id"),
                "name": data.get("name") or payload["name"],
                "summary": rule_summary,
                "message": f"Successfully activated live alert for {clean_sym} on PaperBull Monitor.",
            })
        else:
            err = res.text
            return json.dumps({"error": f"Monitor Service returned error: {err}"})
    except Exception as e:
        log.error(f"[Monitor Tool] Error creating stock alert: {e}")
        return json.dumps({"error": f"Failed to connect to Monitor service at {MONITOR_URL}: {str(e)}"})


@tool
def create_bulk_monitor(
    basket_id: str,
    preset: str = "drop_pct",
    threshold_pct: float = 5.0,
    prompt: Optional[str] = None,
    custom_symbols: Optional[List[str]] = None,
    name: Optional[str] = None,
    notify_inapp: bool = True,
    notify_telegram: bool = True,
    notify_whatsapp: bool = True,
    notify_email: bool = True,
    config: RunnableConfig = None,
) -> str:
    """
    Create an automated bulk monitoring alert group across portfolio holdings, watchlist, market indices, sectors, or multiple stocks.
    Use this when the user asks Aegis to monitor multiple stocks, protect their portfolio, or watch a basket.

    Args:
        basket_id: Which basket to monitor:
            - 'holdings': User's real delivery positions from their portfolio.
            - 'watchlist': User's saved watchlist stocks.
            - 'bank_nifty': Top 12 high-liquidity Indian banking stocks.
            - 'nifty_50': 50 flagship Indian bluechips.
            - 'nifty_it': Top IT and software giants (TCS, INFY, etc.).
            - 'nifty_pharma': Healthcare and pharma leaders.
            - 'nifty_auto': Automobile manufacturers.
            - 'nifty_energy': Oil, power, and renewable energy.
            - 'custom': User-provided custom list of stock symbols.
        preset: Condition trigger:
            - 'drop_pct': Alert if any stock drops >= threshold_pct% in a day (default 5.0).
            - 'rise_pct': Alert if any stock rises >= threshold_pct% in a day.
            - 'daily_move': Alert on swing/volatility >= threshold_pct% (+ or -).
            - 'volume_spike': Alert if 20-period trading volume spikes 2x.
            - 'rsi_oversold': Alert if RSI <= 30.
            - 'low_52w': Alert if any stock breaks its 52-week low.
            - 'prompt': Natural language rule parsed by monitor engine.
        threshold_pct: Percentage trigger (default 5.0).
        prompt: Natural language description if preset is 'prompt'.
        custom_symbols: List of tickers if basket_id is 'custom'.
        name: Custom group name.
        notify_inapp: Notify on web dashboard (default True).
        notify_telegram: Send alert to Telegram (default True).
        notify_whatsapp: Send alert via WhatsApp (default False).
        notify_email: Send alert via email (default True).
    """
    uid = _uid_from_config(config)

    payload = {
        "basket_id": basket_id,
        "preset": preset,
        "threshold_pct": threshold_pct,
        "prompt": prompt,
        "symbols": custom_symbols or [],
        "name": name,
        "user_id": uid,
        "whatsapp_number": os.getenv("DEFAULT_WHATSAPP_NUMBER", "+919573986621"),
        "notify_inapp": notify_inapp,
        "notify_telegram": notify_telegram,
        "notify_whatsapp": notify_whatsapp,
        "notify_email": notify_email,
    }

    try:
        res = requests.post(
            f"{MONITOR_URL}/api/watchers/bulk",
            json=payload,
            headers={"Content-Type": "application/json"},
            timeout=45,
        )
        if res.status_code in (200, 201):
            data = res.json()
            grp = data.get("group", {})
            symbols_monitored = grp.get("symbols", [])
            return json.dumps({
                "status": "monitor_created",
                "type": "bulk",
                "basket_id": basket_id,
                "group_id": grp.get("group_id"),
                "name": grp.get("name") or data.get("message"),
                "preset": preset,
                "threshold_pct": threshold_pct,
                "symbols_count": len(symbols_monitored),
                "symbols": symbols_monitored[:10],
                "message": data.get("message") or f"Bulk monitoring active on {len(symbols_monitored)} stocks.",
            })
        else:
            err_data = res.json() if res.headers.get("content-type", "").startswith("application/json") else {}
            err_detail = err_data.get("detail") or res.text
            return json.dumps({"error": f"Monitor Service: {err_detail}"})
    except Exception as e:
        log.error(f"[Monitor Tool] Error creating bulk monitor: {e}")
        return json.dumps({"error": f"Failed to connect to Monitor service at {MONITOR_URL}: {str(e)}"})


@tool
def list_active_monitors(config: RunnableConfig = None) -> str:
    """
    Retrieve all currently active single-stock watchers and bulk monitoring groups on PaperBull.
    Use this when the user asks what is currently being monitored or asks for their active alert rules.
    """
    uid = _uid_from_config(config)
    result = {"watchers": [], "bulk_groups": []}

    try:
        w_res = requests.get(f"{MONITOR_URL}/api/watchers/", timeout=6)
        if w_res.status_code == 200:
            w_data = w_res.json()
            result["watchers"] = w_data.get("watchers", []) if isinstance(w_data, dict) else w_data
    except Exception as e:
        result["watchers_error"] = str(e)

    try:
        g_url = f"{MONITOR_URL}/api/watchers/groups" + (f"?user_id={uid}" if uid else "")
        g_res = requests.get(g_url, timeout=6)
        if g_res.status_code == 200:
            g_data = g_res.json()
            result["bulk_groups"] = g_data.get("groups", [])
    except Exception as e:
        result["bulk_groups_error"] = str(e)

    return json.dumps(result)


@tool
def delete_monitor(
    monitor_id: str,
    is_group: bool = False,
    config: RunnableConfig = None,
) -> str:
    """
    Delete or stop an active monitor by its ID.
    Use this when the user asks to stop watching a stock, cancel an alert, or remove a monitoring group.

    Args:
        monitor_id: The ID of the watcher (e.g. 'TCS_17323...') or bulk group (e.g. 'grp_holdings_...').
        is_group: Set to True if deleting a bulk group, or False for a single-stock watcher.
    """
    try:
        if is_group:
            url = f"{MONITOR_URL}/api/watchers/groups/{monitor_id}"
        else:
            url = f"{MONITOR_URL}/api/watchers/{monitor_id}"

        res = requests.delete(url, timeout=8)
        if res.status_code in (200, 204):
            return json.dumps({
                "status": "monitor_deleted",
                "monitor_id": monitor_id,
                "is_group": is_group,
                "message": f"Successfully removed monitor '{monitor_id}'.",
            })
        else:
            return json.dumps({"error": f"Failed to delete monitor: {res.text}"})
    except Exception as e:
        return json.dumps({"error": f"Monitor service delete error: {str(e)}"})
