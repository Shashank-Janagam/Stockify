"""
core/baskets.py
───────────────
Pre-defined and dynamic stock baskets for bulk monitoring in PaperBull.
Covers major Indian market indices, sectoral baskets, and dynamic user groups.
"""

import os
import json
import logging
import urllib.request
from typing import Dict, List, Optional

log = logging.getLogger(__name__)

BACKEND_URL = os.getenv("BACKEND_URL", os.getenv("STOCKIFY_API_URL", "http://localhost:4000"))


def fetch_user_holdings_from_backend(user_id: Optional[str] = None) -> List[str]:
    """Fetch user's REAL open delivery holdings from Stockify-Backend PostgreSQL database."""
    params = f"?user_id={user_id}" if user_id else ""
    url = f"{BACKEND_URL}/api/holdings/symbols{params}"
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "PaperBull-Monitor/1.0"})
        with urllib.request.urlopen(req, timeout=5) as resp:
            if resp.status == 200:
                data = json.loads(resp.read().decode("utf-8"))
                syms = data.get("symbols", [])
                log.info(f"[Baskets] Fetched {len(syms)} real holdings from backend: {syms}")
                return [s.upper().replace(".NS", "").replace(".BO", "").strip() for s in syms if s]
    except Exception as e:
        log.warning(f"[Baskets] Could not fetch holdings from backend ({url}): {e}")

    return []


def fetch_user_watchlist_from_backend(user_id: Optional[str] = None) -> List[str]:
    """Fetch user's REAL followed stocks (watchlist) from Stockify-Backend Mongo database."""
    params = f"?user_id={user_id}" if user_id else ""
    url = f"{BACKEND_URL}/api/user/followed{params}"
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "PaperBull-Monitor/1.0"})
        with urllib.request.urlopen(req, timeout=5) as resp:
            if resp.status == 200:
                data = json.loads(resp.read().decode("utf-8"))
                syms = data.get("symbols", [])
                if not syms and "followedStocks" in data:
                    syms = [s.get("symbol") for s in data["followedStocks"] if isinstance(s, dict)]
                log.info(f"[Baskets] Fetched {len(syms)} real watchlist stocks from backend: {syms}")
                return [s.upper().replace(".NS", "").replace(".BO", "").strip() for s in syms if s]
    except Exception as e:
        log.warning(f"[Baskets] Could not fetch watchlist from backend ({url}): {e}")

    return []


# ── Market Baskets ────────────────────────────────────────────────────────────

BASKETS: Dict[str, Dict] = {
    "bank_nifty": {
        "id": "bank_nifty",
        "name": "Bank Nifty",
        "category": "Sectoral",
        "icon": "🏦",
        "description": "Top 12 high-liquidity Indian banking giants",
        "symbols": [
            "HDFCBANK", "ICICIBANK", "SBIN", "AXISBANK", "KOTAKBANK",
            "PNB", "BANKBARODA", "INDUSINDBK", "AUBANK", "FEDERALBNK",
            "IDFCFIRSTB", "BANDHANBNK"
        ]
    },
    "nifty_50": {
        "id": "nifty_50",
        "name": "Nifty 50",
        "category": "Index",
        "icon": "🇮🇳",
        "description": "50 flagship Indian bluechips",
        "symbols": [
            "RELIANCE", "TCS", "HDFCBANK", "INFY", "ICICIBANK",
            "BHARTIARTL", "ITC", "SBIN", "LT", "HINDUNILVR",
            "BAJFINANCE", "TATAMOTORS", "MARUTI", "SUNPHARMA", "AXISBANK",
            "KOTAKBANK", "NTPC", "ONGC", "TITAN", "POWERGRID",
            "TATASTEEL", "ADANIENT", "ADANIPORTS", "COALINDIA", "BAJAJFINSV",
            "ASIANPAINT", "M&M", "JSWSTEEL", "HCLTECH", "WIPRO",
            "ULTRACEMCO", "TECHM", "GRASIM", "NESTLEIND", "BPCL",
            "CIPLA", "DRREDDY", "HEROMOTOCO", "EICHERMOT", "DIVISLAB",
            "BRITANNIA", "APOLLOHOSP", "TATACONSUM", "HINDALCO", "SHRIRAMFIN",
            "BAJAJ-AUTO", "LTIM", "SBILIFE", "HDFCLIFE", "INDUSINDBK"
        ]
    },
    "nifty_it": {
        "id": "nifty_it",
        "name": "Nifty IT",
        "category": "Sectoral",
        "icon": "💻",
        "description": "Leading Indian technology & software leaders",
        "symbols": [
            "TCS", "INFY", "HCLTECH", "WIPRO", "TECHM",
            "LTIM", "PERSISTENT", "COFORGE", "MPHASIS", "LTTS"
        ]
    },
    "nifty_pharma": {
        "id": "nifty_pharma",
        "name": "Nifty Pharma",
        "category": "Sectoral",
        "icon": "💊",
        "description": "Top healthcare, diagnostics & drug manufacturers",
        "symbols": [
            "SUNPHARMA", "CIPLA", "DRREDDY", "DIVISLAB", "APOLLOHOSP",
            "ZYDUSLIFE", "TORNTPHARM", "LUPIN", "MANKIND", "AUROPHARMA"
        ]
    },
    "nifty_auto": {
        "id": "nifty_auto",
        "name": "Nifty Auto",
        "category": "Sectoral",
        "icon": "🚗",
        "description": "Major automobile manufacturers and EV pioneers",
        "symbols": [
            "TATAMOTORS", "MARUTI", "M&M", "BAJAJ-AUTO", "EICHERMOT",
            "HEROMOTOCO", "TVSMOTOR", "BHARATFORG", "ASHOKLEY", "BOSCHLTD"
        ]
    },
    "nifty_energy": {
        "id": "nifty_energy",
        "name": "Nifty Energy",
        "category": "Sectoral",
        "icon": "⚡",
        "description": "Oil, gas, renewable energy and power utilities",
        "symbols": [
            "RELIANCE", "NTPC", "ONGC", "POWERGRID", "COALINDIA",
            "BPCL", "IOC", "GAIL", "TATAPOWER", "ADANIGREEN"
        ]
    },
    "watchlist": {
        "id": "watchlist",
        "name": "My Watchlist",
        "category": "Personal",
        "icon": "⭐",
        "description": "All stocks in your saved watchlist",
        "symbols": []
    },
    "holdings": {
        "id": "holdings",
        "name": "My Holdings",
        "category": "Personal",
        "icon": "💼",
        "description": "All stocks currently held in your portfolio",
        "symbols": []
    }
}


def get_all_baskets() -> List[Dict]:
    """Returns list of all available baskets with metadata."""
    res = []
    for k, v in BASKETS.items():
        res.append({
            "id": v["id"],
            "name": v["name"],
            "category": v["category"],
            "icon": v["icon"],
            "description": v["description"],
            "count": len(v["symbols"]),
            "symbols": v["symbols"][:10], # sample
        })
    return res


def resolve_basket_symbols(
    basket_id: str,
    custom_symbols: Optional[List[str]] = None,
    user_id: Optional[str] = None
) -> List[str]:
    """Resolves a basket ID to real stock symbols, querying backend for user's actual holdings/watchlist."""
    if custom_symbols and len(custom_symbols) > 0:
        return [s.upper().replace(".NS", "").replace(".BO", "").strip() for s in custom_symbols if s]

    key = (basket_id or "").lower().replace(" ", "_").replace("-", "_")

    # 1. Real Holdings from Backend DB (never demo/mock)
    if key in ("holdings", "my_holdings", "portfolio"):
        real_holdings = fetch_user_holdings_from_backend(user_id)
        return real_holdings

    # 2. Real Watchlist from Backend DB
    if key in ("watchlist", "my_watchlist", "favorites"):
        real_watchlist = fetch_user_watchlist_from_backend(user_id)
        return real_watchlist

    # 3. Predefined Market Baskets (Bank Nifty, Nifty 50, IT, Pharma, Auto, Energy)
    if key in BASKETS:
        return list(BASKETS[key]["symbols"])

    # Fuzzy keyword matching
    for b_key, b_val in BASKETS.items():
        if b_key in key or key in b_key:
            return list(b_val["symbols"])

    return []


def match_natural_basket(text: str) -> Optional[str]:
    """Extracts a basket keyword from plain text (e.g. 'any bank stock' -> 'bank_nifty')."""
    t = text.lower()
    if any(w in t for w in ["holding", "holdings", "portfolio", "my stock", "owned"]):
        return "holdings"
    if any(w in t for w in ["watchlist", "watch list", "starred", "favorites", "following"]):
        return "watchlist"
    if any(w in t for w in ["bank", "banking", "lender"]):
        return "bank_nifty"
    if any(w in t for w in ["it", "tech", "technology", "software", "infy", "tcs"]):
        return "nifty_it"
    if any(w in t for w in ["pharma", "pharmaceutical", "health", "hospital", "drug"]):
        return "nifty_pharma"
    if any(w in t for w in ["auto", "car", "vehicle", "motor"]):
        return "nifty_auto"
    if any(w in t for w in ["energy", "power", "oil", "gas", "utility"]):
        return "nifty_energy"
    if any(w in t for w in ["nifty", "nifty 50", "bluechip", "top 50"]):
        return "nifty_50"

    return None
