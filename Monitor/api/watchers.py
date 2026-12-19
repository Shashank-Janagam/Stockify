"""
api/watchers.py
────────────────
REST API routes for creating/listing/removing watchers.
Plugged into the FastAPI app in main.py.
"""

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
from typing import Any, Optional
import re

from watchers.watcher_manager import manager
from core.baskets import (
    BASKETS,
    get_all_baskets,
    resolve_basket_symbols,
    match_natural_basket,
)

router = APIRouter(prefix="/api/watchers", tags=["Watchers"])

COMMON_NAMES = {
    "INFOSYS": "INFY", "INFY": "INFY",
    "TATA CONSULTANCY SERVICES": "TCS", "TCS": "TCS",
    "RELIANCE": "RELIANCE", "RIL": "RELIANCE",
    "HDFC": "HDFCBANK", "HDFC BANK": "HDFCBANK", "HDFCBANK": "HDFCBANK",
    "ICICI": "ICICIBANK", "ICICI BANK": "ICICIBANK",
    "STATE BANK OF INDIA": "SBIN", "SBI": "SBIN", "SBIN": "SBIN",
    "BHARTI AIRTEL": "BHARTIARTL", "AIRTEL": "BHARTIARTL",
    "TATA MOTORS": "TATAMOTORS", "TATAMOTORS": "TATAMOTORS",
    "TATA STEEL": "TATASTEEL", "TATASTEEL": "TATASTEEL",
    "WIPRO": "WIPRO",
    "L&T": "LT", "LARSEN": "LT", "LT": "LT",
    "ITC": "ITC",
    "TECH MAHINDRA": "TECHM", "TECHM": "TECHM",
    "ZOMATO": "ZOMATO",
    "TITAN": "TITAN",
    "ASIAN PAINTS": "ASIANPAINT", "ASIANPAINT": "ASIANPAINT",
}


import os
import json
import logging
import urllib.request
import urllib.parse

log = logging.getLogger(__name__)

GROQ_API_KEY = os.getenv("GROQ_API_KEY", "")


def groq_parse_prompt(prompt: str, symbol: str, current_price: float) -> Optional[dict]:
    """Uses Groq LLM (llama-3.1-8b-instant) to parse natural language conditions into strategy JSON."""
    api_key = os.getenv("GROQ_API_KEY") or GROQ_API_KEY
    if not api_key:
        return None

    clean_sym = symbol.upper().replace(".NS", "").replace(".BO", "")
    price = current_price or 1000.0

    system_instruction = (
        "You are an expert financial market rule parser. Given a user's alert prompt for a stock, "
        "extract the technical conditions into a clean JSON monitoring rule.\n"
        "Supported indicators:\n"
        "- 'CLOSE' (or 'PRICE', 'LTP')\n"
        "- 'RSI' (params: {'period': 14})\n"
        "- 'SMA' (params: {'period': <int, default 20>})\n"
        "- 'EMA' (params: {'period': <int, default 20>})\n"
        "- 'BOLLINGER' (params: {'period': 20, 'band': 'upper'|'lower'|'middle'})\n"
        "- 'MACD' (params: {'line': 'macd'|'signal'|'hist'})\n"
        "Supported comparisons: '<=', '>=', '<', '>', '=='\n"
        "Supported logical operators: 'AND', 'OR'\n\n"
        "Respond ONLY with raw JSON, no explanation, no markdown backticks:\n"
        "{\n"
        f'  "symbol": "{clean_sym}",\n'
        '  "name": "<Short 2-4 word rule name>",\n'
        '  "summary": "<Clear 1-sentence description>",\n'
        '  "operator": "AND" | "OR",\n'
        '  "target_price": <number or null>,\n'
        '  "strategy": {\n'
        '    "operator": "AND" | "OR",\n'
        '    "conditions": [\n'
        '      { "indicator": "...", "params": {...}, "comparison": "...", "value": <number> }\n'
        '    ]\n'
        '  }\n'
        "}"
    )

    user_content = f"Stock: {clean_sym}, Current Price: ₹{price:,.2f}\nUser prompt: \"{prompt}\""

    url = "https://api.groq.com/openai/v1/chat/completions"
    payload = json.dumps({
        "model": "llama-3.1-8b-instant",
        "temperature": 0.1,
        "max_tokens": 400,
        "messages": [
            {"role": "system", "content": system_instruction},
            {"role": "user", "content": user_content}
        ]
    }).encode("utf-8")

    req = urllib.request.Request(
        url,
        data=payload,
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json"
        },
        method="POST"
    )

    try:
        with urllib.request.urlopen(req, timeout=4) as resp:
            if resp.status == 200:
                body = json.loads(resp.read().decode("utf-8"))
                content = body["choices"][0]["message"]["content"].strip()
                if content.startswith("```"):
                    content = content.strip("`")
                    if content.startswith("json"):
                        content = content[4:].strip()
                parsed = json.loads(content)
                if "strategy" in parsed and "conditions" in parsed["strategy"] and len(parsed["strategy"]["conditions"]) > 0:
                    parsed["symbol"] = clean_sym
                    return parsed
    except Exception as e:
        log.warning(f"[Groq AI Parser] Failed to parse with LLM ({e}), falling back to regex")
        return None

    return None


def regex_parse_prompt(prompt: str, resolved_sym: str, current_price: float) -> dict:
    """Enhanced regex fallback that extracts RSI, EMA, SMA, percentage moves, and target prices."""
    text = prompt.strip()
    price = current_price or 1000.0
    conditions = []
    summaries = []
    target_price = None

    # 1. Check for RSI indicator values
    rsi_match = re.search(r'\brsi\b\s*(?:of\s*\(?(\d+)\)?)?\s*(?:is\s*)?(<=|>=|<|>|below|under|above|over|exceeds?|hits?|less than|greater than)?\s*(\d+(?:\.\d+)?)', text, re.IGNORECASE)
    if rsi_match:
        period = int(rsi_match.group(1)) if rsi_match.group(1) else 14
        op_str = (rsi_match.group(2) or "<=").lower()
        val = float(rsi_match.group(3))
        comp = "<=" if any(w in op_str for w in ("<", "below", "under", "less")) else ">="
        conditions.append({
            "indicator": "RSI",
            "params": {"period": period},
            "comparison": comp,
            "value": val
        })
        summaries.append(f"RSI({period}) {comp} {val}")
    elif re.search(r'\boversold\b', text, re.IGNORECASE):
        conditions.append({
            "indicator": "RSI",
            "params": {"period": 14},
            "comparison": "<=",
            "value": 30.0
        })
        summaries.append("RSI(14) <= 30 (Oversold)")
    elif re.search(r'\boverbought\b', text, re.IGNORECASE):
        conditions.append({
            "indicator": "RSI",
            "params": {"period": 14},
            "comparison": ">=",
            "value": 70.0
        })
        summaries.append("RSI(14) >= 70 (Overbought)")

    # 2. Check for EMA / SMA values
    ma_match = re.search(r'\b(\d+)\s*(ema|sma)\b', text, re.IGNORECASE)
    if ma_match:
        period = int(ma_match.group(1))
        ind_type = ma_match.group(2).upper()
        comp = "<=" if re.search(r'(below|under|less|<)', text, re.IGNORECASE) else ">="
        conditions.append({
            "indicator": ind_type,
            "params": {"period": period},
            "comparison": comp,
            "value": price
        })
        summaries.append(f"Price {comp} {period} {ind_type}")

    # 3. Check for percentage drop
    pct_drop = re.search(r'(?:drop|fall|down|dip|decrease|loss)s?\s*(?:by\s*)?(\d+(?:\.\d+)?)\s*%', text, re.IGNORECASE)
    if pct_drop and price > 0:
        pct = float(pct_drop.group(1))
        target = round(price * (1.0 - pct / 100.0), 2)
        target_price = target
        conditions.append({
            "indicator": "PRICE",
            "params": {},
            "comparison": "<=",
            "value": target
        })
        summaries.append(f"Price <= ₹{target:,.2f} (-{pct}%)")

    # 4. Check for percentage rise
    pct_rise = re.search(r'(?:rise|gain|up|climb|jump|increase|surge)s?\s*(?:by\s*)?(\d+(?:\.\d+)?)\s*%', text, re.IGNORECASE)
    if pct_rise and price > 0 and not pct_drop:
        pct = float(pct_rise.group(1))
        target = round(price * (1.0 + pct / 100.0), 2)
        target_price = target
        conditions.append({
            "indicator": "PRICE",
            "params": {},
            "comparison": ">=",
            "value": target
        })
        summaries.append(f"Price >= ₹{target:,.2f} (+{pct}%)")

    # 5. Check for target price numbers (₹1,500, 2500, etc.)
    num_match = re.search(r'(?:₹|rs\.?|inr|price)?\s*(\d+(?:,\d+)*(?:\.\d+)?)', text, re.IGNORECASE)
    if num_match and not pct_drop and not pct_rise:
        raw_val = float(num_match.group(1).replace(",", ""))
        # Only treat as price if not the same as an RSI period/value
        is_rsi_val = rsi_match and raw_val in (float(rsi_match.group(3) or 0), float(rsi_match.group(1) or 0))
        if not is_rsi_val and raw_val > 5:
            is_below = bool(re.search(r'(below|under|less|drops? to|falls? to|<=|<|dips? below)', text, re.IGNORECASE))
            is_above = bool(re.search(r'(above|over|greater|crosses?|reaches?|rises? to|hits?|>=|>)', text, re.IGNORECASE))
            comp = "<=" if (is_below or (not is_above and raw_val < price)) else ">="
            target_price = raw_val
            conditions.append({
                "indicator": "PRICE",
                "params": {},
                "comparison": comp,
                "value": raw_val
            })
            summaries.append(f"Price {comp} ₹{raw_val:,.2f}")

    # If conditions found, return combined rule
    if conditions:
        op = "AND" if " and " in text.lower() or len(conditions) > 1 else "OR"
        return {
            "symbol": resolved_sym,
            "name": f"{resolved_sym} Smart Alert",
            "summary": f"Alert when {resolved_sym}: " + " and ".join(summaries),
            "operator": op,
            "target_price": target_price or price,
            "strategy": {
                "operator": op,
                "conditions": conditions
            }
        }

    # 6. Fallback default ±3% volatility band
    lower = round(price * 0.97, 2)
    upper = round(price * 1.03, 2)
    return {
        "symbol": resolved_sym,
        "name": f"{resolved_sym} ±3% Move",
        "summary": f"Alert if {resolved_sym} moves ±3% (below ₹{lower:,.2f} or above ₹{upper:,.2f})",
        "operator": "OR",
        "target_price": upper,
        "strategy": {
            "operator": "OR",
            "conditions": [
                {"indicator": "CLOSE", "params": {}, "comparison": "<=", "value": lower},
                {"indicator": "CLOSE", "params": {}, "comparison": ">=", "value": upper}
            ]
        }
    }


def parse_natural_prompt(prompt: str, default_sym: Optional[str] = None, current_price: Optional[float] = None) -> dict:
    """Parse a plain-English prompt with indicators or prices using AI (Groq LLM) with regex fallback."""
    text = prompt.strip()
    upper = text.upper()

    # 1. Resolve Symbol
    resolved_sym = default_sym or "TCS"
    for name, sym in sorted(COMMON_NAMES.items(), key=lambda x: -len(x[0])):
        if name in upper:
            resolved_sym = sym
            break
    resolved_sym = resolved_sym.upper().replace(".NS", "").replace(".BO", "")
    price = current_price or 1000.0

    # 2. Try Groq AI Parser
    ai_result = groq_parse_prompt(text, resolved_sym, price)
    if ai_result:
        return ai_result

    # 3. Fallback to enhanced regex parser
    return regex_parse_prompt(text, resolved_sym, price)



# ── Request / Response schemas ────────────────────────────────────────────────

class AddWatcherRequest(BaseModel):
    symbol:         str
    strategy:       dict[str, Any]
    name:           str             = "my_watcher"
    actions:        dict[str, Any]  = Field(default_factory=lambda: {"dashboard": True})
    interval_sec:   int             = 60
    cooldown_sec:   int             = 300
    warmup_candles: int             = 200


class QuickRuleRequest(BaseModel):
    symbol:           str
    rule_type:        str             = "default"  # default, drop_pct, rise_pct, target, daily_move, prompt
    current_price:    Optional[float] = None
    threshold_pct:    Optional[float] = 3.0
    target_price:     Optional[float] = None
    comparison:       Optional[str]   = None
    prompt:           Optional[str]   = None
    name:             Optional[str]   = None
    strategy:         Optional[dict[str, Any]] = None
    notify_telegram:  bool            = True
    notify_whatsapp:  bool            = True
    notify_email:     bool            = True
    email:            Optional[str]   = None
    whatsapp_number:  Optional[str]   = None
    telegram_chat_id: Optional[str]   = None
    notify_dashboard: bool            = True
    user_id:          Optional[Any]   = None
    cooldown_sec:     int             = 300


class ParsePromptRequest(BaseModel):
    prompt:        str
    symbol:        Optional[str]   = None
    current_price: Optional[float] = None


class RemoveWatcherRequest(BaseModel):
    watcher_id: str


class BulkWatcherRequest(BaseModel):
    basket_id:         Optional[str]        = "custom"  # bank_nifty, nifty_50, nifty_it, holdings, watchlist, custom
    symbols:           Optional[list[str]]  = None
    preset:            str                  = "drop_pct" # drop_pct, rise_pct, daily_move, rsi_oversold, volume_spike, prompt
    threshold_pct:     Optional[float]      = 5.0
    prompt:            Optional[str]        = None
    name:              Optional[str]        = None
    strategy:          Optional[dict[str, Any]] = None
    notify_inapp:      bool                 = True
    notify_telegram:   bool                 = True
    notify_whatsapp:   bool                 = True
    notify_email:      bool                 = True
    email:             Optional[str]        = None
    whatsapp_number:   Optional[str]        = None
    telegram_chat_id:  Optional[str]        = None
    user_id:           Optional[Any]        = None
    cooldown_sec:      int                  = 300


class ToggleGroupRequest(BaseModel):
    active: Optional[bool] = None


class ExcludeSymbolRequest(BaseModel):
    symbol: str
    exclude: bool = True


class AddGroupSymbolsRequest(BaseModel):
    symbols: list[str]


class BulkParsePromptRequest(BaseModel):
    prompt: str
    user_id: Optional[Any] = None


# ── Routes ────────────────────────────────────────────────────────────────────

@router.post("/")
async def add_watcher(req: AddWatcherRequest):
    """
    Add a new symbol watcher with an indicator strategy.

    Example body:
    {
        "symbol": "TCS",
        "name": "TCS RSI Oversold",
        "strategy": {
            "operator": "AND",
            "conditions": [
                { "indicator": "RSI", "params": { "period": 14 }, "comparison": "<", "value": 30 },
                { "indicator": "EMA", "params": { "period": 20 }, "comparison": ">",
                  "value": { "indicator": "EMA", "params": { "period": 50 } } }
            ]
        },
        "actions": { "dashboard": true, "notify": ["telegram"] },
        "cooldown_sec": 300
    }
    """
    try:
        watcher_id = await manager.add_watcher(
            symbol         = req.symbol,
            strategy       = req.strategy,
            actions        = req.actions,
            watcher_name   = req.name,
            interval_sec   = req.interval_sec,
            cooldown_sec   = req.cooldown_sec,
            warmup_candles = req.warmup_candles,
        )
        return {"success": True, "watcher_id": watcher_id}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/parse-prompt")
def parse_prompt_endpoint(req: ParsePromptRequest):
    """Parse a plain-English prompt into a rule definition."""
    parsed = parse_natural_prompt(req.prompt, req.symbol, req.current_price)
    return {"success": True, "parsed": parsed, **parsed}


@router.post("/quick-rule")
async def create_quick_rule(req: QuickRuleRequest):
    """
    Create a watcher via smart preset or natural-language prompt without complex RSI/EMA configuration.
    """
    clean_sym = req.symbol.upper().replace(".NS", "").replace(".BO", "")
    
    # ── Fetch real current price from active watchers / yfinance if not provided ──
    price = req.current_price
    if not price or price <= 0:
        price = manager.get_latest_price(clean_sym)
    if not price or price <= 0:
        try:
            import yfinance as yf
            t = yf.Ticker(f"{clean_sym}.NS")
            info = t.fast_info
            price = getattr(info, "last_price", None) or getattr(info, "previous_close", None)
        except Exception:
            price = None
    if not price or price <= 0:
        price = 1000.0

    strategy = {}
    rule_name = req.name
    summary = ""

    # Normalize rule_type
    rtype = (req.rule_type or "default").lower().strip()

    if req.strategy and isinstance(req.strategy, dict) and "conditions" in req.strategy:
        strategy = req.strategy
        rule_name = req.name or f"{clean_sym} Smart Alert"
        summary = f"Alert rule for {clean_sym} activated"
    elif rtype == "prompt" and req.prompt:
        parsed = parse_natural_prompt(req.prompt, clean_sym, price)
        strategy = parsed["strategy"]
        rule_name = req.name or parsed["name"]
        summary = parsed["summary"]
    elif rtype in ("drop_pct", "drop"):
        pct = req.threshold_pct or 5.0
        target = round(price * (1.0 - pct / 100.0), 2)
        rule_name = rule_name or f"{clean_sym} Drops {pct}%"
        summary = f"Alert when {clean_sym} drops below ₹{target:,.2f} (-{pct}%)"
        strategy = {
            "operator": "AND",
            "conditions": [
                {"indicator": "PRICE", "params": {}, "comparison": "<=", "value": target}
            ]
        }
    elif rtype in ("rise_pct", "rise"):
        pct = req.threshold_pct or 5.0
        target = round(price * (1.0 + pct / 100.0), 2)
        rule_name = rule_name or f"{clean_sym} Rises {pct}%"
        summary = f"Alert when {clean_sym} rises above ₹{target:,.2f} (+{pct}%)"
        strategy = {
            "operator": "AND",
            "conditions": [
                {"indicator": "PRICE", "params": {}, "comparison": ">=", "value": target}
            ]
        }
    elif rtype in ("target", "target_price"):
        target = req.target_price if req.target_price is not None else price
        comp = req.comparison or ("<=" if target <= price else ">=")
        dir_text = "drops below" if "<" in comp else "rises above"
        rule_name = rule_name or f"{clean_sym} Target ₹{target:,.2f}"
        summary = f"Alert when {clean_sym} {dir_text} ₹{target:,.2f}"
        strategy = {
            "operator": "AND",
            "conditions": [
                {"indicator": "PRICE", "params": {}, "comparison": comp, "value": target}
            ]
        }
    else:  # default or daily_move: ±threshold% move
        pct = req.threshold_pct or 3.0
        lower = round(price * (1.0 - pct / 100.0), 2)
        upper = round(price * (1.0 + pct / 100.0), 2)
        rule_name = rule_name or f"{clean_sym} ±{pct}% Volatility"
        summary = f"Alert when {clean_sym} moves ±{pct}% (below ₹{lower:,.2f} or above ₹{upper:,.2f})"
        strategy = {
            "operator": "OR",
            "conditions": [
                {"indicator": "PRICE", "params": {}, "comparison": "<=", "value": lower},
                {"indicator": "PRICE", "params": {}, "comparison": ">=", "value": upper}
            ]
        }

    notify_list = []
    if req.notify_telegram:
        notify_list.append("telegram")
    if req.notify_whatsapp:
        notify_list.append("whatsapp")
    if req.notify_email:
        notify_list.append("email")

    default_wa = os.getenv("DEFAULT_WHATSAPP_NUMBER", "+919573986621")
    default_em = os.getenv("DEFAULT_ALERT_EMAIL", "")

    actions = {
        "dashboard": req.notify_dashboard,
        "notify": notify_list,
        "email": req.email or default_em or None,
        "whatsapp_number": req.whatsapp_number or default_wa,
        "telegram_chat_id": req.telegram_chat_id,
        "user_id": str(req.user_id) if req.user_id else None,
        "stock_name": clean_sym,
    }

    try:
        watcher_id = await manager.add_watcher(
            symbol         = clean_sym,
            strategy       = strategy,
            actions        = actions,
            watcher_name   = rule_name,
            interval_sec   = 60,
            cooldown_sec   = req.cooldown_sec,
            warmup_candles = 60,
            initial_price  = price,
        )
        return {
            "success": True,
            "watcher_id": watcher_id,
            "symbol": clean_sym,
            "name": rule_name,
            "summary": summary,
            "strategy": strategy,
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/for-symbol/{symbol}")
def get_watchers_for_symbol(symbol: str):
    """List all active watchers registered for a specific stock symbol."""
    clean = symbol.upper().replace(".NS", "").replace(".BO", "")
    all_watchers = manager.list_watchers()
    matched = [w for w in all_watchers if w.get("symbol") == clean]
    return {
        "symbol": clean,
        "count": len(matched),
        "is_watching": len(matched) > 0,
        "watchers": matched,
    }


@router.get("/")
def list_watchers():
    """List all currently active watchers."""
    return {"watchers": manager.list_watchers()}


@router.delete("/{watcher_id}")
async def remove_watcher(watcher_id: str):
    """Remove a watcher by its ID."""
    removed = await manager.remove_watcher(watcher_id)
    if not removed:
        raise HTTPException(status_code=404, detail="Watcher not found")
    return {"success": True, "watcher_id": watcher_id}


@router.get("/symbols")
def list_symbols():
    """List all symbols currently being watched."""
    return {"symbols": manager.watched_symbols}


# ── Bulk Monitoring Endpoints ─────────────────────────────────────────────────

@router.get("/baskets")
def list_baskets():
    """Get list of predefined market baskets (Bank Nifty, Nifty 50, IT, Pharma, etc.)."""
    return {"success": True, "baskets": get_all_baskets()}


@router.post("/bulk")
async def create_bulk_alert(req: BulkWatcherRequest):
    """
    Create a bulk monitoring alert group for a basket, watchlist, holdings, or multi-selected stocks.
    """
    user_id_str = str(req.user_id) if req.user_id else None
    resolved_symbols = resolve_basket_symbols(req.basket_id or "custom", req.symbols, user_id=user_id_str)
    if not resolved_symbols:
        if (req.basket_id or "").lower() in ("holdings", "my_holdings", "portfolio"):
            raise HTTPException(
                status_code=400,
                detail="No open holdings found in your portfolio. Buy delivery stocks first or choose a ready-made market basket."
            )
        elif (req.basket_id or "").lower() in ("watchlist", "my_watchlist", "favorites"):
            raise HTTPException(
                status_code=400,
                detail="Your watchlist is empty. Star stocks in PaperBull to monitor your watchlist."
            )
        else:
            raise HTTPException(
                status_code=400,
                detail=f"No symbols found or resolved for basket '{req.basket_id}'. Please select or provide stock symbols."
            )

    strategy = {}
    rule_name = req.name
    threshold = req.threshold_pct or 5.0

    # Build or parse strategy based on preset
    if req.strategy and isinstance(req.strategy, dict) and "conditions" in req.strategy:
        strategy = req.strategy
        rule_name = req.name or f"{req.basket_id.replace('_', ' ').title()} Custom Rule"
    elif req.preset == "drop_pct":
        strategy = {
            "operator": "AND",
            "conditions": [
                {"indicator": "CHANGE_PCT", "params": {}, "comparison": "<=", "value": -abs(threshold)}
            ]
        }
        rule_name = rule_name or f"{req.basket_id.replace('_', ' ').title()} · Drop ≥ {threshold}%"
    elif req.preset == "rise_pct":
        strategy = {
            "operator": "AND",
            "conditions": [
                {"indicator": "CHANGE_PCT", "params": {}, "comparison": ">=", "value": abs(threshold)}
            ]
        }
        rule_name = rule_name or f"{req.basket_id.replace('_', ' ').title()} · Rise ≥ {threshold}%"
    elif req.preset == "daily_move":
        strategy = {
            "operator": "OR",
            "conditions": [
                {"indicator": "CHANGE_PCT", "params": {}, "comparison": "<=", "value": -abs(threshold)},
                {"indicator": "CHANGE_PCT", "params": {}, "comparison": ">=", "value": abs(threshold)}
            ]
        }
        rule_name = rule_name or f"{req.basket_id.replace('_', ' ').title()} · Move ±{threshold}%"
    elif req.preset == "rsi_oversold":
        strategy = {
            "operator": "AND",
            "conditions": [
                {"indicator": "RSI", "params": {"period": 14}, "comparison": "<=", "value": 30.0}
            ]
        }
        rule_name = rule_name or f"{req.basket_id.replace('_', ' ').title()} · RSI Oversold (≤30)"
    elif req.preset == "volume_spike":
        strategy = {
            "operator": "AND",
            "conditions": [
                {"indicator": "VOLUME_SPIKE", "params": {"period": 20}, "comparison": ">=", "value": 2.0}
            ]
        }
        rule_name = rule_name or f"{req.basket_id.replace('_', ' ').title()} · Volume Spike (2x)"
    elif req.preset == "low_52w":
        strategy = {
            "operator": "AND",
            "conditions": [
                {"indicator": "CLOSE", "params": {}, "comparison": "<=", "value": {"indicator": "LOW_52W", "params": {}}}
            ]
        }
        rule_name = rule_name or f"{req.basket_id.replace('_', ' ').title()} · 52-Week Low"
    elif req.preset == "prompt" and req.prompt:
        parsed = parse_natural_prompt(req.prompt, "BASKET", 1000.0)
        strategy = parsed.get("strategy", {})
        rule_name = rule_name or f"{req.basket_id.replace('_', ' ').title()} · {parsed.get('name', 'Custom Alert')}"
    else:
        # Default: ±3% move
        strategy = {
            "operator": "OR",
            "conditions": [
                {"indicator": "CHANGE_PCT", "params": {}, "comparison": "<=", "value": -3.0},
                {"indicator": "CHANGE_PCT", "params": {}, "comparison": ">=", "value": 3.0}
            ]
        }
        rule_name = rule_name or f"{req.basket_id.replace('_', ' ').title()} · Move ±3%"

    notify_list = []
    if req.notify_telegram:
        notify_list.append("telegram")
    if req.notify_whatsapp:
        notify_list.append("whatsapp")
    if req.notify_email:
        notify_list.append("email")

    default_wa = os.getenv("DEFAULT_WHATSAPP_NUMBER", "+919573986621")
    default_em = os.getenv("DEFAULT_ALERT_EMAIL", "")

    actions = {
        "dashboard": req.notify_inapp,
        "notify": notify_list,
        "email": req.email or default_em or None,
        "whatsapp_number": req.whatsapp_number or default_wa,
        "telegram_chat_id": req.telegram_chat_id,
        "user_id": str(req.user_id) if req.user_id else None,
    }

    try:
        group = await manager.create_group(
            name           = rule_name,
            basket_id      = req.basket_id or "custom",
            symbols        = resolved_symbols,
            strategy       = strategy,
            actions        = actions,
            condition_type = req.preset,
            threshold_pct  = threshold,
            user_id        = str(req.user_id) if req.user_id else None,
            cooldown_sec   = req.cooldown_sec,
        )
        return {
            "success": True,
            "group": group,
            "message": f"Bulk monitoring active on {len(resolved_symbols)} stocks ({rule_name})",
        }
    except Exception as e:
        log.error(f"[Bulk API] Error creating bulk alert group: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/groups")
def get_bulk_groups(user_id: Optional[str] = None):
    """List all active bulk alert groups."""
    groups = manager.list_groups(user_id)
    return {
        "success": True,
        "count": len(groups),
        "groups": groups,
    }


@router.get("/groups/{group_id}")
def get_group_details(group_id: str):
    """Get single bulk alert group details."""
    group = manager.get_group(group_id)
    if not group:
        raise HTTPException(status_code=404, detail="Bulk alert group not found")
    return {"success": True, "group": group}


@router.patch("/groups/{group_id}/toggle")
async def toggle_group(group_id: str, req: ToggleGroupRequest = ToggleGroupRequest()):
    """Pause or resume the entire group in one action."""
    group = await manager.toggle_group(group_id, req.active)
    if not group:
        raise HTTPException(status_code=404, detail="Bulk alert group not found")
    state_str = "Active" if group.get("active") else "Paused"
    return {"success": True, "group": group, "message": f"Group is now {state_str}"}


@router.patch("/groups/{group_id}/exclude")
async def exclude_symbol_from_group(group_id: str, req: ExcludeSymbolRequest):
    """Exclude or re-include a specific stock in a bulk group ('Don't alert me for ITC')."""
    group = await manager.exclude_group_symbol(group_id, req.symbol, req.exclude)
    if not group:
        raise HTTPException(status_code=404, detail="Bulk alert group not found")
    action_str = "excluded from" if req.exclude else "re-included in"
    return {
        "success": True,
        "group": group,
        "message": f"{req.symbol.upper()} {action_str} {group['name']}",
    }


@router.patch("/groups/{group_id}/symbols")
async def add_symbols_to_group(group_id: str, req: AddGroupSymbolsRequest):
    """Append new stocks to an existing group (e.g. when watchlist grows)."""
    group = await manager.add_group_symbols(group_id, req.symbols)
    if not group:
        raise HTTPException(status_code=404, detail="Bulk alert group not found")
    return {
        "success": True,
        "group": group,
        "message": f"Added {len(req.symbols)} stocks to {group['name']}",
    }


@router.delete("/groups/{group_id}")
async def delete_group(group_id: str):
    """Delete a bulk monitoring group and remove all of its active watchers."""
    deleted = await manager.remove_group(group_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Bulk alert group not found")
    return {"success": True, "group_id": group_id, "message": "Bulk alert group deleted"}


@router.post("/bulk/parse-prompt")
def parse_bulk_prompt(req: BulkParsePromptRequest):
    """
    Parse a plain-English prompt for bulk alerts:
    e.g. "Alert me if any of my holdings drop more than 4%"
    e.g. "Tell me when any bank stock hits volume spike"
    """
    text = req.prompt.strip()
    basket_id = match_natural_basket(text) or "holdings"
    basket_info = BASKETS.get(basket_id, {"name": basket_id.title(), "symbols": []})

    user_id_str = str(req.user_id) if req.user_id else None
    resolved_symbols = resolve_basket_symbols(basket_id, None, user_id=user_id_str)
    symbols_count = len(resolved_symbols)

    # Detect condition
    preset = "drop_pct"
    threshold = 5.0

    drop_m = re.search(r'(?:drop|fall|down|dip|decrease|loss)s?\s*(?:by|more than|over)?\s*(\d+(?:\.\d+)?)\s*%', text, re.IGNORECASE)
    rise_m = re.search(r'(?:rise|gain|up|climb|jump|increase)s?\s*(?:by|more than|over)?\s*(\d+(?:\.\d+)?)\s*%', text, re.IGNORECASE)
    move_m = re.search(r'(?:move|swings?|volatilit)s?\s*(?:by|more than|±)?\s*(\d+(?:\.\d+)?)\s*%', text, re.IGNORECASE)
    rsi_m = re.search(r'\brsi\b', text, re.IGNORECASE)
    vol_m = re.search(r'\bvolume\b|\bspike\b', text, re.IGNORECASE)
    low_m = re.search(r'52[-\s]?week\s*low|year\s*low', text, re.IGNORECASE)

    if drop_m:
        preset = "drop_pct"
        threshold = float(drop_m.group(1))
    elif rise_m:
        preset = "rise_pct"
        threshold = float(rise_m.group(1))
    elif move_m:
        preset = "daily_move"
        threshold = float(move_m.group(1))
    elif rsi_m:
        preset = "rsi_oversold"
    elif vol_m:
        preset = "volume_spike"
    elif low_m:
        preset = "low_52w"

    preset_labels = {
        "drop_pct": f"drop ≥ {threshold}%",
        "rise_pct": f"rise ≥ {threshold}%",
        "daily_move": f"move ±{threshold}%",
        "rsi_oversold": "RSI ≤ 30 (Oversold)",
        "volume_spike": "volume spike (2x)",
        "low_52w": "52-week low",
    }

    cond_label = preset_labels.get(preset, f"move ±{threshold}%")
    summary = f"Group alert: all {basket_info['name']} stocks, {cond_label}."
    rule_name = f"{basket_info['name']} · {cond_label.capitalize()}"

    if symbols_count == 0 and basket_id in ("holdings", "my_holdings", "portfolio"):
        confirmation_text = f"Group alert: My Holdings (0 open holdings found in portfolio). Buy delivery stocks first or choose a market basket."
    elif symbols_count == 0 and basket_id in ("watchlist", "my_watchlist"):
        confirmation_text = f"Group alert: My Watchlist (0 stocks saved). Star stocks in PaperBull to monitor your watchlist."
    else:
        sample_str = ", ".join(resolved_symbols[:4])
        if symbols_count > 4:
            sample_str += "..."
        sample_display = f": {sample_str}" if sample_str else ""
        confirmation_text = f"Group alert: {basket_info['name']} ({symbols_count} stocks{sample_display}), {cond_label}. Confirm?"

    return {
        "success": True,
        "basket_id": basket_id,
        "basket_name": basket_info["name"],
        "symbols": resolved_symbols,
        "symbols_count": symbols_count,
        "preset": preset,
        "threshold_pct": threshold,
        "name": rule_name,
        "summary": summary,
        "confirmation_text": confirmation_text,
    }
