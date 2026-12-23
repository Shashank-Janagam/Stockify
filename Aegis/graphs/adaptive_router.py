"""Conservative production fast path; ambiguous and stateful requests use the original graph."""
import json
import math
import re
from functools import lru_cache
from pathlib import Path

from langchain_core.messages import AIMessage, HumanMessage
from langchain_core.runnables import RunnableConfig
from models.agent_state import new_turn_reset

LEAD = r"(?:(?:please )?(?:show me|show|fetch|get|what is|what's|give me|tell me) )?(?:the )?"
TICKER = r"([a-z0-9][a-z0-9&-]{0,19})(?:\.(ns))?"
QUOTE = re.compile(LEAD + r"(?:(?:live|current|share|stock) )*(?:price|quote|ltp)(?: and (?:daily )?(?:percentage |percent |% )?change)? (?:for |of )?" + TICKER, re.I)
REVERSE_QUOTE = re.compile(LEAD + TICKER + r" (?:stock |share )?(?:price|quote|ltp)", re.I)
TECH = re.compile(LEAD + r"(rsi|ema|sma)(?:\((\d{1,3})\)| (\d{1,3})) (?:for |of )?" + TICKER + r"(?: (?:on |for )?(1d|1w)(?: timeframe)?)?", re.I)

@lru_cache(maxsize=1)
def allowed_symbols():
    try:
        data = json.loads((Path(__file__).resolve().parents[1] / "top_stocks.json").read_text(encoding="utf-8"))
        return frozenset(s.upper() for s in data if isinstance(s, str) and s.lower() != "nan" and re.fullmatch(r"[A-Z0-9][A-Z0-9&-]{0,19}", s))
    except (OSError, ValueError, TypeError):
        return frozenset()

def choose_read(state):
    """Fail closed: no history, pending confirmation, composite or write requests."""
    if state.get("pending_action"):
        return None
    messages = state.get("messages") or []
    if len(messages) != 1 or not isinstance(messages[0], HumanMessage) or not isinstance(messages[0].content, str):
        return None
    text = " ".join(messages[0].content.strip().split()).rstrip("?!")
    if len(text) > 150:
        return None
    if re.search(r"\b(buy|sell|cancel|execute|trade|order|confirm|transfer|deposit|withdraw|backtest|strategy|rebalance|compare|then|deploy|alert|monitor|stop|start)\b", text, re.I):
        return None
    for pattern in (QUOTE, REVERSE_QUOTE):
        match = pattern.fullmatch(text)
        if match and match[1].upper() in allowed_symbols():
            return {"kind": "quote", "symbol": match[1].upper(), "nse_only": bool(match[2])}
    match = TECH.fullmatch(text)
    if match and match[4].upper() in allowed_symbols():
        period = int(match[2] or match[3])
        if 2 <= period <= 200:
            return {"kind": "indicator", "indicator": match[1].upper(), "period": period,
                    "symbol": match[4].upper(), "nse_only": bool(match[5]),
                    "timeframe": (match[6] or "1d").upper()}
    return None

# Exact, standalone conversational messages only: never consume mixed trading requests
# or treat a greeting/thanks as approval of a pending proposal.
def casual_response(state):
    messages = state.get("messages") or []
    if not messages or not isinstance(messages[-1], HumanMessage) or not isinstance(messages[-1].content, str):
        return None
    text = " ".join(messages[-1].content.lower().strip().split()).rstrip(".?!")
    if re.fullmatch(r"(?:what can you do|(?:show |list )?(?:your |aegis )?capabilities|what are your capabilities)", text):
        return ("I can check your holdings, wallet, market data and news, help with paper orders, "
                "and manage autonomous agents. I can also propose a trailing sell stop on existing NSE shares. "
                "For example, try “Set a 2% trailing stop on 5 INFY shares.” I’ll ask you to confirm first. "
                "Studio supports 100+ stock indicators for strategy backtests and live paper trading.")
    if re.fullmatch(r"(?:hi+|hey+|hello+|hiya|good (?:morning|afternoon|evening))(?:[, ]+aegis)?", text):
        return "Hi! How can I help you?"
    if re.fullmatch(r"(?:i (?:just|only) said (?:hi+|hey+|hello+)|it was just a greeting)", text):
        return "Sorry about that! Hi! How can I help?"
    if re.fullmatch(r"(?:how are you(?: doing)?|how's it going|what's up)", text):
        return "I'm here and ready to help! How are you?"
    if re.fullmatch(r"(?:thanks|thank you|thanks a lot|thank you so much)(?:[, ]+aegis)?", text):
        return "You're welcome!"
    return None


def casual_reply(state):
    response = casual_response(state)
    if response is None:
        raise ValueError("Not a standalone conversational message")
    # new_turn_reset clears only working state; the pending proposal remains intact.
    return {**new_turn_reset(), "intent": {"agent": "general"},
            "messages": [AIMessage(content=response)]}


def route_entry(state):
    from execution.queued_orders import request
    if request(state) is not None:
        return "queued_order"
    from graphs.strategy_read import strategy_request
    if strategy_request(state):
        return "studio_read"
    if casual_response(state) is not None:
        return "casual_reply"
    if choose_read(state) is not None:
        return "direct_read"
    from graphs.analytics import selection
    return "account_read" if selection(state) else "parse_intent"

def finite(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value) if math.isfinite(value) else None

def _matches(data, selection):
    symbol = selection["symbol"]
    ticker = data.get("yf_symbol")
    if data.get("symbol") not in (symbol, symbol + ".NS", symbol + ".BO"):
        return False
    return ticker == symbol + ".NS" or (not selection["nse_only"] and ticker == symbol + ".BO")

def format_quote(raw, selection):
    data = json.loads(raw) if isinstance(raw, str) else raw
    if not isinstance(data, dict) or data.get("error") or not _matches(data, selection) or data.get("currency") != "INR":
        raise ValueError("Invalid quote")
    price = finite(data.get("current_price"))
    if price is None or price <= 0:
        raise ValueError("Invalid price")
    ticker = data["yf_symbol"]
    text = f"**{ticker}** latest available quote: Rs.{price:,.2f}."
    prev = finite(data.get("regularMarketPreviousClose"))
    # Derive change only from verified previous closing price; never treat missing as zero.
    if prev is not None and prev > 0 and data.get("source") != "simulator_feed":
        change, pct = price - prev, (price - prev) / prev * 100
        text += f" Change vs reported previous close: {change:+.2f} ({pct:+.2f}%)."
        payload = {"status": "live_stock_chart", "symbol": ticker,
                   "quote": {"symbol": selection["symbol"], "regularMarketPrice": price,
                             "regularMarketPreviousClose": prev, "regularMarketChange": round(change, 2),
                             "regularMarketChangePercent": round(pct, 2), "marketState": "UNKNOWN"}}
        text = "```json\n" + json.dumps(payload, allow_nan=False) + "\n```\n\n" + text
    else:
        text += " Previous close/day change unavailable or unverified."
    if data.get("source") == "simulator_feed":
        text += " Source: local market/simulator feed."
    text += " Market-open status and quote freshness are not verified."
    return text

def format_indicator(raw, selection):
    data = json.loads(raw) if isinstance(raw, str) else raw
    if not isinstance(data, dict) or data.get("success") is not True or data.get("error") or not _matches(data, selection):
        raise ValueError("Invalid indicator response")
    if data.get("indicator") != selection["indicator"] or data.get("period") != selection["period"] or data.get("timeframe") != selection["timeframe"]:
        raise ValueError("Indicator parameters differ")
    value = finite(data.get("value"))
    if value is None or (selection["indicator"] == "RSI" and not 0 <= value <= 100) or (selection["indicator"] in ("EMA", "SMA") and value <= 0):
        raise ValueError("Invalid indicator value")
    return f"**{data['yf_symbol']}** {selection['indicator']}({selection['period']}) on the {selection['timeframe']} timeframe: **{value:.2f}**. Calculated from the latest available historical candles by the AutoTrading indicator engine; candle freshness is not verified."

def direct_read(state, config: RunnableConfig):
    selection = choose_read(state)
    # This node cannot execute any transaction, even if invoked outside its router.
    if selection is None:
        raise ValueError("Unsafe or unsupported direct read")
    try:
        from tools.market_tools import get_stock_quote, get_technicals
        if selection["kind"] == "quote":
            raw = get_stock_quote.invoke({"symbol": selection["symbol"]}, config=config)
            response = format_quote(raw, selection)
        else:
            raw = get_technicals.invoke({"symbol": selection["symbol"], "indicator_type": selection["indicator"],
                                         "period": selection["period"], "timeframe": selection["timeframe"]}, config=config)
            response = format_indicator(raw, selection)
    except Exception:
        # Fail closed; don't invent a value or call a write-capable agent on read errors.
        response = f"I couldn't verify the requested market data for {selection['symbol']}. Please try again later."
    return {**new_turn_reset(), "intent": {"agent": "market", "symbols": [selection["symbol"]]},
            "messages": [AIMessage(content=response)]}
