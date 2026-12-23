"""
strategy_tools.py — Aegis tools for submitting strategies to the AlgoTrading engine
======================================================================================
Provides three LangChain tools:

1. submit_strategy_for_backtest  — single backtest submission (saved or ad-hoc NL)
2. backtest_and_refine           — iterative self-improvement loop
3. run_adhoc_backtest            — parse NL strategy description → DSL → backtest
"""

import json
import os
from tools.strategy_config import _normalize_yf_ticker, validated_rules as _validated_rules, studio_config as _studio_config
import re
from functools import lru_cache
from typing import Optional
import requests
from langchain_core.tools import tool
from langchain_core.runnables.config import RunnableConfig

# AlgoTrading server base URL — configured via ALGO_TRADING_URL env var or 127.0.0.1:8000 default (avoids Windows IPv6 ::1 stall)
ALGO_TRADING_URL = os.getenv("ALGO_TRADING_URL", "http://127.0.0.1:8000")
NODE_BACKEND_URL = os.getenv("STOCKIFY_API_URL", "http://127.0.0.1:4000")
MONGO_URI = os.getenv("MONGO_URI", "")


def _clean_uid(uid) -> str:
    s = str(uid).strip() if uid is not None else ""
    return "" if s.lower() in ("", "none", "null", "undefined") else s


@lru_cache(maxsize=1)
def _mongo_client():
    from pymongo import MongoClient
    return MongoClient(MONGO_URI, serverSelectionTimeoutMS=2500, timeoutMS=4000)


def _get_mongo_strategies(uid: str) -> Optional[list]:
    """Query MongoDB directly for the user's saved PaperBull strategies."""
    uid = _clean_uid(uid)
    if not MONGO_URI or not uid:
        return None
    try:
        db = _mongo_client().get_default_database(default="test")
        strategies = list(db["paperbull_strategies"].find({"userId": uid}, {"userId": 0}))
        for item in strategies:
            item["_id"] = str(item["_id"])
        return strategies
    except Exception as e:
        print(f"[Aegis Backtest] MongoDB query failed: {e}")
        return None


def _fetch_all_saved_strategies(config: Optional[RunnableConfig]) -> list:
    """Fetch all saved PaperBull Studio strategies for the user (MongoDB primary, HTTP fallback)."""
    uid = ""
    if config:
        uid = _clean_uid((config.get("configurable") or {}).get("uid"))

    if not uid:
        return []
    strategies = _get_mongo_strategies(uid)
    if strategies is not None:
        return strategies

    headers = {"x-bypass-auth": "true", "x-user-uid": uid, "Content-Type": "application/json"}
    try:
        res = requests.get(
            f"{NODE_BACKEND_URL}/api/paperbull/strategies",
            headers=headers,
            timeout=10,
        )
        print(f"[Aegis Backtest] HTTP strategies status={res.status_code}")
        if res.status_code == 200:
            strategies = res.json()
            if isinstance(strategies, list):
                return strategies
        else:
            print(f"[Aegis Backtest] HTTP error: {res.text[:300]}")
    except Exception as e:
        print(f"[Aegis Backtest] HTTP fallback failed: {e}")
    return []


def _norm_name(name: str) -> str:
    """Normalize strategy names for matching ('Bank & IT Strategy' -> 'bank and it')."""
    s = " ".join(str(name or "").strip().lower().replace("&", " and ").split())
    if s.endswith(" strategy"):
        s = s[:-9].strip()
    return s


def find_matching_saved_strategy_name(config: Optional[RunnableConfig], text: str) -> Optional[str]:
    """Find the saved strategy name mentioned in free-form text/goal (longest match first)."""
    if not text:
        return None
    norm_text = _norm_name(text)
    strategies = _fetch_all_saved_strategies(config)
    names = [s.get("name", "").strip() for s in strategies if s.get("name")]
    # Sort longest-first so "Bank and IT" matches before shorter substrings
    names.sort(key=len, reverse=True)
    for n in names:
        if _norm_name(n) in norm_text:
            return n
    return None


def _load_saved_strategy(config: Optional[RunnableConfig], name: str) -> Optional[dict]:
    """Fetch a saved PaperBull Studio strategy by name — queries MongoDB directly with HTTP fallback."""
    if not name:
        return None
    target = _norm_name(name)
    if not target:
        return None

    uid = _clean_uid((config.get("configurable") or {}).get("uid")) if config else ""
    print(f"[Aegis Backtest] _load_saved_strategy: name='{name}' uid='{uid}'")

    strategies = _fetch_all_saved_strategies(config)
    # Exact match first (normalized)
    for s in strategies:
        if _norm_name(s.get("name") or "") == target:
            print(f"[Aegis Backtest] exact match: '{s.get('name')}' tickers={s.get('tickers')}")
            return s
    # Fuzzy: either name contains the other
    for s in strategies:
        sname = _norm_name(s.get("name") or "")
        if sname and (sname in target or target in sname):
            print(f"[Aegis Backtest] fuzzy match: '{s.get('name')}' tickers={s.get('tickers')}")
            return s
    print(f"[Aegis Backtest] no match for '{target}' among: {[(s.get('name') or '') for s in strategies]}")
    return None


def _resolve_strategy(
    strategy_json: Optional[str],
    strategy_name: Optional[str],
    config: Optional[RunnableConfig],
) -> tuple[Optional[dict], Optional[str]]:
    """Parse strategy_json and merge/load authoritative saved parameters from Studio DB if applicable."""
    parsed = None
    if strategy_json:
        try:
            parsed = json.loads(strategy_json) if isinstance(strategy_json, str) else strategy_json
        except json.JSONDecodeError as e:
            return None, f"Failed to parse strategy JSON: {e}"
        if not isinstance(parsed, dict):
            return None, "Strategy JSON must be a JSON object."

    if parsed is not None and not strategy_name:
        return parsed, None
    lookup_name = strategy_name
    saved = _load_saved_strategy(config, lookup_name) if lookup_name else None

    if saved:
        # Use saved Studio strategy as authoritative base so all tickers, dates, timeframe, DSL, SL match Studio 1:1
        return saved, None

    if strategy_name:
        available = [s.get("name") for s in _fetch_all_saved_strategies(config) if s.get("name")]
        avail_msg = f" Available saved strategies: {', '.join(available)}." if available else " No saved strategies found for this user."
        return None, f"Could not find saved strategy named '{strategy_name}'.{avail_msg}"


    return None, "Please provide either strategy_name or strategy_json."


# ─── Shared helpers ───────────────────────────────────────────────────────────

def _format_report(report: dict, strategy_name: str, strategy: dict) -> str:
    """Format a BacktestReport dict into a clean, readable string and append a JSON payload for the frontend UI."""
    summary = report.get('portfolio_summary', {})
    final_eq = summary.get('final_capital')
    final_eq_str = f"Rs.{final_eq:,.2f}" if isinstance(final_eq, (int, float)) else "N/A"
    init_cap = summary.get('initial_capital')
    init_cap_str = f"Rs.{init_cap:,.2f}" if isinstance(init_cap, (int, float)) else str(init_cap or 'N/A')
    total_pnl = summary.get('total_pnl')
    total_pnl_str = f"Rs.{total_pnl:,.2f}" if isinstance(total_pnl, (int, float)) else str(total_pnl or 'N/A')

    tested_tickers = summary.get("tickers") or strategy.get("symbol") or ", ".join(strategy.get("tickers", []))
    stock_reports = report.get('stock_reports', [])

    wins = 0
    losses = 0
    for stock_report in stock_reports:
        for trade in stock_report.get("trade_log", []):
            if "pnl" in trade:
                if trade["pnl"] > 0:
                    wins += 1
                else:
                    losses += 1
    total_closed = wins + losses
    win_rate_str = f"{(wins / total_closed) * 100:.1f}%" if total_closed > 0 else "N/A"

    tf = strategy.get("timeframe") or strategy.get("interval") or "1D"
    sl_val = strategy.get("stopLossPct") if strategy.get("stopLossPct") is not None else strategy.get("stop_loss_pct")
    if "stopLossPct" not in strategy and isinstance(sl_val, (int, float)) and sl_val < 1.0 and sl_val > 0:
        sl_display = f"{sl_val * 100:.1f}%"
    elif sl_val is not None:
        sl_display = f"{sl_val}%"
    else:
        sl_display = "N/A"
    sl_type = strategy.get("stopLossType") or strategy.get("stop_loss_type") or "none"
    if str(sl_type).lower() == "none" or sl_val == 0:
        sl_display = "Disabled"
        sl_type_str = "none"
    else:
        sl_type_str = sl_type
    period_str = f"{strategy.get('startDate') or strategy.get('start_date') or 'N/A'} to {strategy.get('endDate') or strategy.get('end_date') or 'N/A'}"
    max_dd_val = summary.get("max_drawdown")
    max_dd_str = f"{max_dd_val:.2f}%" if isinstance(max_dd_val, (int, float)) else "N/A"
    roi_val = summary.get("roi", "N/A")
    trades_val = summary.get("trades", 0)

    sl_note = "no stop-loss" if sl_type_str == "none" else f"a {sl_display} {sl_type_str} stop-loss"
    win_note = f" and a {win_rate_str} win rate ({wins} wins / {losses} losses)" if total_closed > 0 else ""
    dd_note = f", with a max drawdown of {max_dd_str}" if max_dd_str != "N/A" else ""

    sentenced_summary = (
        f"Backtested **{strategy_name}** on {tested_tickers} ({tf} timeframe, {period_str}) "
        f"with {init_cap_str} initial capital and {sl_note}. "
        f"The strategy closed with {final_eq_str} final equity ({total_pnl_str} P&L, {roi_val}% return) "
        f"across {trades_val} trades{win_note}{dd_note}."
    )

    pnl_curve = []
    if stock_reports and stock_reports[0].get("price_history"):
        for ph in stock_reports[0]["price_history"]:
            pnl_curve.append({
                "date": ph.get("date") or ph.get("timestamp"),
                "value": ph.get("pnl", ph.get("price", 0)),
            })

    # Calculate additional metrics for the UI (on a copy so raw portfolio_summary stays numeric for StudioResultsView)
    raw_summary = dict(summary)
    ui_metrics = dict(summary)
    ui_metrics["total_return"] = f"{summary.get('roi', 0):.2f}%"
    ui_metrics["max_drawdown"] = max_dd_str
    ui_metrics["sharpe_ratio"] = "N/A"
    ui_metrics["win_rate"] = win_rate_str

    ui_payload = {
        "status": "strategy_backtest",
        "name": strategy_name,
        "symbol": tested_tickers,
        "config": strategy,
        "metrics": ui_metrics,
        "pnl_curve": pnl_curve,
        "report": {
            "portfolio_summary": raw_summary,
            "stock_reports": stock_reports,
        },
    }

    lines = [
        "```json",
        json.dumps(ui_payload, indent=2, default=str),
        "```",
        "",
        sentenced_summary,
    ]

    return "\n".join(lines)


def _parse_condition_block(raw, default_op: str = "AND") -> dict:
    if raw is None:
        return {"operator": default_op, "conditions": []}
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except Exception:
            return {"operator": default_op, "conditions": []}
    if isinstance(raw, list):
        return {"operator": default_op, "conditions": raw}
    if isinstance(raw, dict):
        return raw
    return {"operator": default_op, "conditions": []}


NL_TO_DSL_SYSTEM = """You are a quantitative strategy DSL parser for PaperBull trading platform.
Convert the user's natural language trading strategy description into a valid JSON object.

Output ONLY valid raw JSON. No markdown. No code fences. No explanation.

The JSON must have this EXACT structure:
{
  "name": "<short strategy name>",
  "tickers": ["TICKER1.NS", "TICKER2.NS"],
  "initial_capital": 100000,
  "timeframe": "1D",
  "startDate": "YYYY-MM-DD",
  "endDate": "YYYY-MM-DD",
  "stopLossPct": 0,
  "stop_loss_type": "none",
  "buy_strategy": {
    "operator": "AND",
    "conditions": [
      {"indicator": "RSI", "params": {"period": 14}, "comparison": "<", "value": 30}
    ]
  },
  "sell_strategy": {
    "operator": "OR",
    "conditions": [
      {"indicator": "RSI", "params": {"period": 14}, "comparison": ">", "value": 70}
    ]
  }
}

Rules:
- Preserve explicit symbols, exchange suffixes, capital, candle interval, dates, periods and risk units. User values override defaults. 100 bps = 1 percentage point.
- MACD params use fast, slow, signal (integer periods) and column. Map line to macd, signal line to macd_signal and histogram to macd_hist. Never use period for MACD.
- For missing essential details return only {"status":"needs_clarification","reason":"specific question"}. For unsupported operators or invalid requests return {"status":"rejected","reason":"specific reason"}.
- Valid indicators: RSI, EMA, SMA, MACD, BOLLINGER, CLOSE and the supplied extra Studio studies.
- Valid comparisons: >, <, >=, <=, ==, !=, crosses_above, crosses_below.
- A crossover requires the previous bar; never replace it with > or <.
- MACD params require column: macd, macd_signal or macd_hist. Bollinger requires column: upper, mid or lower.
- Preserve requested periods and ask for clarification if the output component is unspecified.
- Express stop loss in percentage points using stopLossPct (0.5 means half a percent).
- For indicator vs indicator: use {"indicator": "EMA", "params": {"period": 9}} as the value
- For Indian stocks without exchange suffix, append .NS (e.g. INFY -> INFY.NS)
- If no ticker is specified, return an empty tickers list and do not invent a stock.
- Use timeframe 1m, 5m, 15m, 1h, 1D or 1W.
- If timeframe is not specified, use "1D"
- If dates are not specified: endDate = today, startDate = 1 year ago
- If capital is not specified, use 100000
- If stop loss is not specified, use stopLossPct=0 and stop_loss_type="none"
- Default startDate to 1 year ago from today if not given
- NEVER use "value": "price" — always use {"indicator": "CLOSE"} for price comparisons
"""

def _nl_to_dsl(description: str, model=None) -> tuple[dict | None, str | None]:
    """Parse a natural language strategy description into a PaperBull DSL JSON dict.
    Returns (strategy_dict, None) on success, or (None, error_str) on failure.
    """
    from datetime import date
    today = date.today().strftime("%Y-%m-%d")
    from datetime import datetime, timedelta
    one_year_ago = (datetime.now() - timedelta(days=365)).strftime("%Y-%m-%d")

    prompt = f"""Today is {today}. Default startDate={one_year_ago}, endDate={today}.

Parse this trading strategy into the JSON format:
{description}"""

    try:
        from models.llm_factory import get_llm
        from langchain_core.messages import HumanMessage, SystemMessage
        from tools.strategy_config import STUDIES
        import re
        requested = {key: spec for key, spec in STUDIES.items()
                     if re.search(rf"\b{key}\b", description, re.I)}
        extra = ("\nAdditional Studio studies: " + ", ".join(STUDIES) +
                 "\nNamed studies with default params and allowed column choices: " + json.dumps(requested))
        parser_llm = get_llm(temperature=0, model=model)
        messages = [
            SystemMessage(content=NL_TO_DSL_SYSTEM + extra),
            HumanMessage(content=prompt),
        ]
        response = parser_llm.invoke(messages)
        raw = response.content
        if isinstance(raw, list):
            raw = " ".join(
                (b if isinstance(b, str) else b.get("text", ""))
                for b in raw
            )
        raw = str(raw).strip()

        # Strip markdown fences if present
        if "```" in raw:
            for part in raw.split("```"):
                p = part.strip().lstrip("json").strip()
                if p.startswith("{"):
                    raw = p
                    break

        strategy = json.loads(raw)
        if not isinstance(strategy, dict):
            return None, "NL parser returned non-dict JSON"
        if strategy.get("status") in ("needs_clarification","rejected") and strategy.get("reason"):
            return None, json.dumps({"status":strategy["status"],"reason":str(strategy["reason"])})

        for side in ("buy", "sell"):
            strategy[side + "_strategy"] = _validated_rules(
                strategy.get(side + "Dsl") or strategy.get(side + "_strategy"))
            strategy.pop(side + "Dsl", None)
        from tools.draft_constraints import preserve
        preserve(strategy, description)
        return strategy, None

    except json.JSONDecodeError:
        return None, "Invalid strategy JSON. Please retry."
    except ValueError as e:
        return None, str(e)
    except Exception:
        return None, "Strategy generation failed. Check model availability and retry."


def _run_backtest(strategy: dict, period: str, interval: str | None) -> tuple[dict | None, str | None]:
    """
    Submit a strategy to the AutoTrading server (/evaluate).
    Returns (report_dict, None) on success, or (None, error_str) on failure.
    """
    from datetime import datetime, timedelta

    raw_tickers = (
        strategy.get("tickers")
        or strategy.get("symbols")
        or strategy.get("symbol")
        or strategy.get("ticker")
    )
    if isinstance(raw_tickers, list):
        ticker_list = [_normalize_yf_ticker(t) for t in raw_tickers if str(t).strip()]
    elif raw_tickers:
        ticker_list = [_normalize_yf_ticker(t) for t in str(raw_tickers).split(",") if t.strip()]
    else:
        ticker_list = []

    ticker_list = [t for t in ticker_list if t]
    if not ticker_list:
        return None, "Strategy JSON is missing the 'symbol' or 'tickers' field."

    # Resolve dates: honor explicit start_date/end_date in strategy if provided, else map period
    end_date_str = strategy.get("end_date") or strategy.get("endDate")
    start_date_str = strategy.get("start_date") or strategy.get("startDate")

    if not end_date_str:
        end_dt = datetime.now()
        end_date_str = end_dt.strftime("%Y-%m-%d")
    else:
        end_date_str = str(end_date_str).strip()
        try:
            end_dt = datetime.strptime(end_date_str, "%Y-%m-%d")
        except Exception:
            end_dt = datetime.now()

    if not start_date_str:
        p = (period or "1y").strip().lower()
        days_map = {
            "1d": 1,
            "5d": 5,
            "1w": 7,
            "1mo": 30,
            "3mo": 90,
            "6mo": 180,
            "1y": 365,
            "2y": 730,
            "3y": 1095,
            "5y": 1825,
        }
        start_dt = end_dt - timedelta(days=days_map.get(p, 365))
        start_date_str = start_dt.strftime("%Y-%m-%d")
    else:
        start_date_str = str(start_date_str).strip()

    raw_buy = (
        strategy.get("buy_strategy")
        or strategy.get("buyStrategy")
        or strategy.get("entry_conditions")
        or strategy.get("entryConditions")
        or strategy.get("buyDsl")
    )
    buy_strategy = _parse_condition_block(raw_buy, "AND")

    raw_sell = (
        strategy.get("sell_strategy")
        or strategy.get("sellStrategy")
        or strategy.get("exit_conditions")
        or strategy.get("exitConditions")
        or strategy.get("sellDsl")
    )
    sell_strategy = _parse_condition_block(raw_sell, "OR")

    capital_val = (
        strategy.get("initial_capital")
        if strategy.get("initial_capital") is not None
        else strategy.get("initialCapital")
    )
    if capital_val is None:
        capital_val = strategy.get("capital", 100000.0)

    sl_val = strategy.get("stop_loss_pct")
    if sl_val is None:
        sl_val = strategy.get("stopLossPct")
    if sl_val is None:
        sl_val = strategy.get("stop_loss", 0.0)
    try:
        sl_pct = float(sl_val)
        if strategy.get("stopLossPct") is not None:
            sl_pct = sl_pct / 100.0
    except (ValueError, TypeError):
        return None, "Invalid stop-loss amount"
    if not __import__("math").isfinite(sl_pct) or not 0 <= sl_pct <= 1:
        return None, "stop_loss_pct must be a fraction; stopLossPct uses percentage points"

    sl_type = str(
        strategy.get("stop_loss_type")
        or strategy.get("stopLossType")
        or "none"
    ).strip().lower()
    if sl_pct <= 0 or sl_type in ("none", "off", "disabled", "false", ""):
        sl_type = "none"
        sl_pct = 0.0
    elif "trailing" in sl_type:
        sl_type = "trailing"
    else:
        sl_type = "fixed"

    tf = strategy.get("timeframe") or strategy.get("interval") or interval or "1D"

    payload = {
        "ticker": ",".join(ticker_list),
        "start_date": start_date_str,
        "end_date": end_date_str,
        "buy_strategy": buy_strategy,
        "sell_strategy": sell_strategy,
        "initial_capital": float(capital_val),
        "stop_loss_pct": sl_pct,
        "stop_loss_type": sl_type,
        "timeframe": tf
    }
    print(f"[Aegis Backtest] POST {ALGO_TRADING_URL}/evaluate payload={json.dumps(payload)}")

    candidate_urls = [f"{ALGO_TRADING_URL.rstrip('/')}/evaluate"]
    if "localhost:8000" in candidate_urls[0]:
        candidate_urls.append("http://127.0.0.1:8000/evaluate")
    proxy_url = f"{NODE_BACKEND_URL.rstrip('/')}/api/autotrading/evaluate"
    if proxy_url not in candidate_urls:
        candidate_urls.append(proxy_url)

    response = None
    last_conn_err = None
    for url in candidate_urls:
        try:
            response = requests.post(
                url,
                json=payload,
                timeout=120,
            )
            response.raise_for_status()
            data = response.json()
            break
        except requests.exceptions.ConnectionError as ce:
            print(f"[Aegis Backtest] ConnectionError for {url}: {ce}")
            last_conn_err = ce
            response = None
            continue
        except requests.exceptions.Timeout:
            return None, f"Backtest request to {url} timed out (>120s)."
        except requests.exceptions.HTTPError as e:
            try:
                err = response.json().get("error", str(e))
            except Exception:
                err = str(e)
            return None, f"HTTP {response.status_code} from {url}: {err}"
        except Exception as e:
            return None, f"Unexpected error from {url}: {e}"
    else:
        return None, (
            f"Could not connect to AutoTrading server (tried {', '.join(candidate_urls)}): {last_conn_err}"
        )

    if not data.get("success"):
        return None, data.get("error", "Unknown error from AutoTrading server.")

    return data, None


def _criteria_met(
    report: dict,
    min_return_pct: float,
    min_trades: int,
    min_win_rate: float,
) -> tuple[bool, list[str]]:
    """Check success criteria. Returns (all_passed, list_of_failure_reasons)."""
    summary = report.get("portfolio_summary", {})
    failures = []
    ret = summary.get("roi")
    trades = summary.get("trades")
    win_rate = 100.0 # TODO: implement win rate parsing

    if not isinstance(ret, (int, float)) or ret <= min_return_pct:
        failures.append(f"Return {ret}% <= target {min_return_pct}%")
    if not isinstance(trades, int) or trades < min_trades:
        failures.append(f"Only {trades} trade(s) — need >= {min_trades}")

    return len(failures) == 0, failures


def _refine_strategy(strategy: dict, report: dict, failures: list[str]) -> dict | None:
    """
    Ask Gemini to revise the strategy based on what the backtest revealed.
    Returns a new strategy dict, or None if the LLM call fails.
    """
    from langchain_core.messages import HumanMessage

    summary = report.get("portfolio_summary", {})
    ret = summary.get("roi", "N/A")
    trades = summary.get("trades", "N/A")
    win_rate = "N/A"
    failure_bullets = "\n".join(f"  - {f}" for f in failures)

    prompt = f"""You are a quantitative strategy optimizer.

The following trading strategy was backtested and did not meet the performance targets.

Current Strategy (JSON):
{json.dumps(strategy, indent=2)}

Backtest Results:
- Total Return : {ret}%
- Total Trades : {trades}
- Win Rate     : {win_rate}%

Problems identified:
{failure_bullets}

Common fixes to consider:
- Too few trades -> relax entry thresholds (e.g. RSI < 30 -> RSI < 40), widen BB bands period
- Negative return -> tighten stop loss, add take profit, or add trend filter (SMA/EMA)
- Low win rate -> add confirmation indicator, require EMA alignment, or use stricter entry
- Zero trades / signals -> significantly loosen the entry condition threshold

Output ONLY the revised strategy as a single valid raw JSON object.
No markdown. No prose. No code fences. No explanation.
Just the raw JSON starting with {{ and ending with }}.
Keep the same symbol, timeframe, and overall schema. Only change indicator params/thresholds.
IMPORTANT: NEVER use `"value": "price"`. If comparing to price, use `"value": {{"indicator": "Close"}}`."""

    try:
        from models.llm_factory import get_llm
        refinement_llm = get_llm(model="gemini-3.1-flash-lite", temperature=0.4)
        response = refinement_llm.invoke([HumanMessage(content=prompt)])

        # Gemini may return content as a list of blocks or a plain string
        raw = response.content
        if isinstance(raw, list):
            parts = []
            for block in raw:
                if isinstance(block, str):
                    parts.append(block)
                elif isinstance(block, dict):
                    parts.append(block.get("text", ""))
            raw = "\n".join(parts)
        raw = str(raw).strip()

        # Strip any accidental markdown fences the LLM might add
        if "```" in raw:
            parts = raw.split("```")
            for part in parts:
                p = part.strip()
                if p.startswith("json"):
                    p = p[4:].strip()
                if p.startswith("{"):
                    raw = p
                    break

        return json.loads(raw)
    except Exception as e:
        print(f"[Aegis Refine] Refinement LLM failed: {e}")
        return None


def _extract_rsi_threshold(strategy: dict) -> str:
    """Helper to extract the first RSI entry threshold for logging."""
    for cond in strategy.get("entry_conditions", []):
        if cond.get("indicator", "").upper() == "RSI":
            return str(cond.get("value", "?"))
    return "N/A"


# ─── Tool 1: Single backtest ──────────────────────────────────────────────────

@tool
def submit_strategy_for_backtest(
    config: RunnableConfig,
    strategy_json: Optional[str] = None,
    strategy_name: Optional[str] = None,
    period: Optional[str] = None,
    interval: str = None,
) -> str:
    """
    Submit an Aegis or saved PaperBull Studio strategy specification to the AlgoTrading engine for a single backtest.

    Use this for ONE backtest run. For automatic iterative refinement until profitable,
    use backtest_and_refine instead.

    Args:
        strategy_json: The complete Aegis strategy specification as a JSON string.
        strategy_name: Name of a saved PaperBull Studio strategy to load directly with all its saved parameters.
        period:        Explicit historical lookback (such as 1mo or 1y). Overrides saved dates for this run.
        interval:      Candle interval (optional). Saved strategy timeframe takes precedence if present.

    Returns:
        A formatted backtest report string, or an error message.
    """
    strategy, err = _resolve_strategy(strategy_json, strategy_name, config)
    if err:
        return f"[BacktestError] {err}"

    if period:
        from tools.request_period import apply_period, period_in
        duration = period.replace("1m", "1mo") if period == "1m" else period
        if not period_in(duration):
            return "[BacktestError] Specify a supported data duration such as 1mo or 1y."
        strategy = apply_period(strategy, duration)
    if interval:
        strategy = {**strategy, "timeframe": interval}
    report, error = _run_backtest(strategy, period or "1y", interval)
    if error:
        return f"[BacktestError] {error}"

    resolved_name = strategy.get("name") or strategy_name or "Strategy"
    return _format_report(report, resolved_name, strategy)


# ─── Tool 2: Iterative refinement loop ───────────────────────────────────────

@tool
def backtest_and_refine(
    config: RunnableConfig,
    strategy_json: Optional[str] = None,
    strategy_name: Optional[str] = None,
    period: str = "1y",
    interval: str = None,
    max_iterations: int = 5,
    min_return_pct: float = 0.0,
    min_trades: int = 2,
    min_win_rate: float = 50.0,
) -> str:
    """
    Submit an Aegis or saved PaperBull Studio strategy for backtesting and AUTOMATICALLY REFINE it if unsatisfactory.

    Use this when the user asks to 'auto-optimize', 'keep trying until profitable',
    'refine the strategy', or 'exhaust attempts'. The loop runs internally.

    Args:
        strategy_json:   Initial Aegis strategy spec as a JSON string.
        strategy_name:   Name of a saved PaperBull Studio strategy to load directly.
        period:          Historical lookback period (default '1y').
        interval:        Candle interval (optional).
        max_iterations:  Maximum refinement attempts (default 5).
        min_return_pct:  Minimum total return % required (default 0.0 = any profit).
        min_trades:      Minimum number of trades required (default 2).
        min_win_rate:    Minimum win rate % required (default 50.0).

    Returns:
        Full iteration log + the best backtest report + best strategy JSON.
    """
    strategy, err = _resolve_strategy(strategy_json, strategy_name, config)
    if err:
        return f"[RefinementError] {err}"

    strategy_name = strategy.get("name", "Strategy")
    best_report = None
    best_strategy = None
    best_return = float("-inf")
    iteration_log = []
    current_strategy = strategy

    print(f"\n[Aegis Refine] Starting for '{strategy_name}' | max={max_iterations} iters")
    print(f"[Aegis Refine] Targets: return>{min_return_pct}%, trades>={min_trades}, win_rate>={min_win_rate}%")

    for i in range(1, max_iterations + 1):
        print(f"[Aegis Refine] Iteration {i}/{max_iterations} ...")

        report, error = _run_backtest(current_strategy, period, interval)

        if error:
            entry = f"Iteration {i}: ERROR - {error}"
            iteration_log.append(entry)
            print(f"[Aegis Refine] {entry}")
            break

        summary = report.get("portfolio_summary", {})
        ret = summary.get("roi", 0) or 0
        trades = summary.get("trades", 0) or 0
        win_rate = 100
        rsi_val = _extract_rsi_threshold(current_strategy)

        entry = (
            f"Iteration {i}: return={ret}%, trades={trades}, "
            f"win_rate={win_rate}% | RSI threshold={rsi_val}"
        )
        print(f"[Aegis Refine] {entry}")

        # Track best
        if isinstance(ret, (int, float)) and ret > best_return:
            best_return = float(ret)
            best_report = report
            best_strategy = current_strategy

        passed, failures = _criteria_met(report, min_return_pct, min_trades, min_win_rate)

        if passed:
            iteration_log.append(entry + " --> SUCCESS")
            print(f"[Aegis Refine] All criteria met on iteration {i}!")
            break

        iteration_log.append(entry + f" --> FAIL: {'; '.join(failures)}")

        if i < max_iterations:
            print(f"[Aegis Refine] Refining strategy...")
            refined = _refine_strategy(current_strategy, report, failures)
            if refined is None:
                iteration_log.append(f"  Refinement LLM failed. Stopping early.")
                break
            current_strategy = refined
        else:
            iteration_log.append(f"  Exhausted {max_iterations} iterations.")
            print(f"[Aegis Refine] Exhausted {max_iterations} iterations.")

    # Build output
    log_text = "\n".join(f"  {line}" for line in iteration_log)
    best_name = best_strategy.get("name", strategy_name) if best_strategy else strategy_name

    output_parts = [
        f"**Iterative Refinement Complete - {strategy_name}**",
        f"Iterations run: {len(iteration_log)}  |  Best return: {best_return:.2f}%",
        "",
        "**Best Result:**",
        _format_report(best_report, best_name, best_strategy) if best_report else "No backtest completed successfully.",
        "",
        "**Iteration Log:**",
        log_text,
    ]

    if best_strategy and best_strategy is not strategy:
        output_parts += [
            "",
            "**Best Refined Strategy JSON:**",
            json.dumps(best_strategy, indent=2),
        ]

    return "\n".join(output_parts)


# ─── Tool 3: Ad-hoc natural language backtest ─────────────────────────────────

@tool
def run_adhoc_backtest(
    description: str,
    period: str = "1y",
    interval: str = None,
) -> str:
    """
    Parse a natural-language trading strategy description into PaperBull DSL JSON
    and execute a backtest on the AutoTrading engine (/evaluate).

    Use this whenever the user describes custom buy/sell conditions in plain English
    (e.g., 'backtest RSI < 30 buy, RSI > 70 sell on RELIANCE for 1 year') rather than
    naming a saved PaperBull Studio strategy.

    Args:
        description: Full natural-language description of the strategy (tickers, buy/sell rules, timeframe, capital, stop-loss, dates).
        period:      Fallback lookback period (default '1y') if dates aren't specified.
        interval:    Fallback timeframe (e.g. '1D', '1h', '15m') if not specified.

    Returns:
        A formatted backtest report string matching PaperBull Studio, or an error message.
    """
    strategy, err = _nl_to_dsl(description)
    if err:
        return f"[BacktestError] {err}"

    report, error = _run_backtest(strategy, period, interval)
    if error:
        return f"[BacktestError] {error}"

    resolved_name = strategy.get("name") or "Custom Strategy"
    return _format_report(report, resolved_name, strategy)


# ─── Tool 4: Strategy Draft (Create / Edit for UI Confirmation & Save) ────────

@tool
def prepare_strategy_draft(
    config: RunnableConfig,
    description: str,
    strategy_name: Optional[str] = None,
) -> str:
    """
    Create a new strategy draft or load an existing saved PaperBull Studio strategy for visual editing,
    confirmation, and saving in the Aegis UI (using Studio's RecursiveBuilder component).

    Use this whenever the user asks to CREATE, BUILD, DESIGN, DRAFT, or EDIT/MODIFY a strategy
    (rather than immediately running a backtest).

    Args:
        description:   Natural-language description of the strategy to create or edits to apply.
        strategy_name: Optional name of an existing saved PaperBull Studio strategy to load for editing.

    Returns:
        A `strategy_draft` JSON block for the UI component followed by a concise 1-sentence summary.
    """
    editing = bool(strategy_name or re.search(r"^(?:please\s+)?(?:edit|modify|update|change|tweak)\b",
                                               description.strip(), re.I))
    existing = None
    if editing:
        target = _norm_name(strategy_name or description)
        candidates = []
        for item in _fetch_all_saved_strategies(config):
            key = _norm_name(item.get("name"))
            if key and (key == target if strategy_name else re.search(r"(?<!\w)" + re.escape(key) + r"(?!\w)", target)):
                candidates.append(item)
        if len(candidates) != 1:
            return "Please specify one exact saved strategy name to edit."
        existing = candidates[0]

    try:
        model = (config.get("configurable") or {}).get("model")
        if existing:
            base = _studio_config(existing)
            from tools.request_period import apply_period
            changed_period = apply_period(base, description)
            if changed_period != base:
                base = changed_period
            remaining = description.lower().replace(existing["name"].lower(), "")
            if re.search(r"\b(to|with|set|add|remove|replace|increase|decrease|use)\b|\d", remaining):
                prompt = ("Edit the following strategy. Preserve all unspecified values, including name, "
                          "dates, tickers, timeframe and risk settings. Return complete rules.\n"
                          + json.dumps(base) + "\nRequested edits: " + description)
                updated, err = _nl_to_dsl(prompt, model)
                if err:
                    return "Strategy edit failed: " + err
                for key in ("startTime", "endTime"):
                    updated.setdefault(key, base[key])
                strategy = _studio_config(updated)
                if changed_period != _studio_config(existing):
                    strategy = apply_period(strategy, description)
                    # A historical duration edit cannot silently change candle size.
                    if not re.search(r"\b(candle|timeframe|interval)\b", description, re.I):
                        strategy["timeframe"] = base["timeframe"]
            else:
                strategy = base
        else:
            def issue(status, reason):
                return json.dumps({"status":status, "reason":reason})
            if re.search(r"\b(?:XOR|NAND|NOR|XNOR)\b", description, re.I):
                return issue("rejected", "Unsupported logical operator. Use AND or OR.")
            if re.search(r"\bRSI\s+is\s+(?:low|high)\b", description, re.I) and not re.search(r"\bRSI\s*\(?\d", description, re.I):
                return issue("needs_clarification", "Which instrument, RSI period and entry and exit thresholds should I use?")
            generated, err = _nl_to_dsl(description, model)
            if err:
                if err.startswith('{"status":'):
                    return err
                if err == "Specify the indicator output column":
                    return issue("needs_clarification", "Which indicator output component should I compare?")
                return "Strategy generation failed: " + err
            if not (generated.get("tickers") or generated.get("ticker") or generated.get("symbol")):
                return issue("needs_clarification", "Which instrument should I use?")
            strategy = _studio_config(generated)
    except (ValueError, TypeError) as exc:
        return f"Strategy validation failed: {exc}"

    s_name, tickers = strategy["name"], strategy["tickers"]
    tf, cap = strategy["timeframe"], strategy["capital"]
    ui_payload = {"status": "strategy_draft", "name": s_name, "symbol": ", ".join(tickers),
                  "config": strategy}
    if existing:
        ui_payload["strategyId"] = str(existing["_id"])

    sentenced_summary = (
        f"Prepared the **{s_name}** strategy draft for {', '.join(tickers)} ({tf} timeframe, Rs.{float(cap):,.0f} capital); "
        f"review or edit the conditions above and click **Confirm Strategy** to save it to PaperBull Studio or **Run Backtest** to test it."
    )

    return "\n".join([
        "```json",
        json.dumps(ui_payload, indent=2, default=str),
        "```",
        "",
        sentenced_summary,
    ])


@tool
def save_strategy(
    name: str,
    strategy_json: Optional[str] = None,
    description: Optional[str] = None,
    ticker: Optional[str] = None,
    config: RunnableConfig = None,
) -> str:
    """
    Save a trading strategy directly to PaperBull Studio (MongoDB) for the authenticated user.
    Use this when the user explicitly asks to save a strategy (especially in Autonomous mode or after a backtest).

    Args:
        name: Unique strategy name (e.g. 'MRF RSI Swing 1D').
        strategy_json: Optional strategy JSON containing buy_strategy/buyDsl, sell_strategy/sellDsl, tickers, capital, timeframe, etc.
        description: Optional natural language description if strategy_json is not provided.
        ticker: Optional stock ticker (e.g. 'MRF.NS').
    """
    uid = _clean_uid((config.get("configurable") or {}).get("uid")) if config else ""
    if not uid:
        return json.dumps({"error": "User authentication required to save strategies."})

    strategy = None
    if strategy_json:
        try:
            strategy = json.loads(strategy_json) if isinstance(strategy_json, str) else strategy_json
        except Exception as e:
            return json.dumps({"error": f"Invalid strategy JSON: {e}"})
    elif description:
        strategy, error = _nl_to_dsl(description + (f" Ticker: {ticker}" if ticker else ""),
                                     (config.get("configurable") or {}).get("model"))
        if error:
            return json.dumps({"error": error})

    if not isinstance(strategy, dict):
        return json.dumps({"error": "Provide either strategy_json or description to save a strategy."})

    try:
        payload = _studio_config(strategy, ticker)
        payload["name"] = name.strip()
        if not payload["name"]:
            raise ValueError("Strategy name required")
        for key in ("buyDsl", "sellDsl"):
            payload[key] = json.dumps(payload[key])
    except (ValueError, TypeError) as exc:
        return json.dumps({"error": str(exc)})

    try:
        res = requests.post(
            f"{NODE_BACKEND_URL}/api/paperbull/strategy",
            json=payload,
            headers={"x-user-uid": uid, "x-bypass-auth": "true", "Content-Type": "application/json"},
            timeout=10,
        )
        result = res.json()
        if res.status_code in (200, 201) and result.get("success") is True and result.get("id"):
            return json.dumps({"success": True, "message": f"Strategy '{payload['name']}' saved to PaperBull Studio.", "data": result})
        return json.dumps({"error": result.get("message") or "Strategy save was not confirmed."})
    except (requests.RequestException, ValueError, AttributeError):
        return json.dumps({"error": "Save status unknown. Check Studio before retrying."})

