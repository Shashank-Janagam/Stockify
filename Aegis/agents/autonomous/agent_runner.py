"""
AEGIS Autonomous Trading Agent — 6-Stage LangGraph Runner
Perception -> Reasoning -> Planning -> Validation (deterministic) -> Execution -> Evaluation
"""

import os
import json
import math
import time
import requests
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from typing import TypedDict, Optional, List, Dict, Any

from langgraph.graph import StateGraph, START, END
from langchain_core.messages import SystemMessage, HumanMessage
from models.llm_factory import get_llm

NODE_BACKEND_URL = os.getenv("STOCKIFY_API_URL", "http://127.0.0.1:4000")
MONITOR_URL = os.getenv("MONITOR_URL", "http://127.0.0.1:8001")
FEED_API_URL = os.getenv("FEED_API_URL", "http://127.0.0.1:4141")

UNIVERSE_TO_BASKET = {
    "NIFTY 50": "nifty_50",
    "BANK NIFTY": "bank_nifty",
    "NIFTY IT": "nifty_it",
}

TYPE_MONITOR_PRESET = {
    "momentum": "volume_spike",
    "fundamental": "low_52w",
    "news_sentiment": "daily_move",
    "quant": "rsi_oversold",
    "portfolio": "daily_move",
    "risk": "drop_pct",
    "adaptive": "daily_move",
}

UNIVERSE_TICKERS = {
    "NIFTY 50": [
        "RELIANCE.NS", "TCS.NS", "HDFCBANK.NS", "ICICIBANK.NS", "INFY.NS",
        "BHARTIARTL.NS", "SBIN.NS", "LICI.NS", "ITC.NS", "LT.NS",
        "HINDUNILVR.NS", "BAJFINANCE.NS", "HCLTECH.NS", "MARUTI.NS", "SUNPHARMA.NS",
        "AXISBANK.NS", "KOTAKBANK.NS", "TITAN.NS", "ONGC.NS", "TMPV.NS",
        "ADANIENT.NS", "NTPC.NS", "ULTRACEMCO.NS", "ASIANPAINT.NS", "POWERGRID.NS",
        "WIPRO.NS", "COALINDIA.NS", "M&M.NS", "BAJAJFINSV.NS", "NESTLEIND.NS",
        "JSWSTEEL.NS", "TATASTEEL.NS", "ADANIPORTS.NS", "TECHM.NS", "HINDALCO.NS",
        "GRASIM.NS", "INDUSINDBK.NS", "CIPLA.NS", "DRREDDY.NS", "SBILIFE.NS",
        "HDFCLIFE.NS", "EICHERMOT.NS", "BRITANNIA.NS", "APOLLOHOSP.NS", "DIVISLAB.NS",
        "BPCL.NS", "HEROMOTOCO.NS", "TATACONSUM.NS", "BAJAJ-AUTO.NS", "SHRIRAMFIN.NS",
    ],
    "BANK NIFTY": [
        "HDFCBANK.NS", "ICICIBANK.NS", "SBIN.NS", "KOTAKBANK.NS", "AXISBANK.NS",
        "INDUSINDBK.NS", "BANKBARODA.NS", "PNB.NS", "FEDERALBNK.NS", "IDFCFIRSTB.NS",
        "AUBANK.NS", "BANDHANBNK.NS",
    ],
    "NIFTY IT": [
        "TCS.NS", "INFY.NS", "HCLTECH.NS", "WIPRO.NS", "TECHM.NS",
        "LTIM.NS", "PERSISTENT.NS", "COFORGE.NS", "MPHASIS.NS", "LTTS.NS",
    ],
    "NIFTY PHARMA": [
        "SUNPHARMA.NS", "CIPLA.NS", "DRREDDY.NS", "DIVISLAB.NS", "APOLLOHOSP.NS",
        "LUPIN.NS", "AUROPHARMA.NS", "TORNTPHARM.NS", "ALKEM.NS", "BIOCON.NS",
    ],
    "NIFTY AUTO": [
        "MARUTI.NS", "TMPV.NS", "M&M.NS", "BAJAJ-AUTO.NS", "EICHERMOT.NS",
        "HEROMOTOCO.NS", "TVSMOTOR.NS", "ASHOKLEY.NS", "BHARATFORG.NS", "MOTHERSON.NS",
    ],
    "NIFTY ENERGY": [
        "RELIANCE.NS", "ONGC.NS", "NTPC.NS", "POWERGRID.NS", "COALINDIA.NS",
        "BPCL.NS", "IOC.NS", "GAIL.NS", "TATAPOWER.NS", "ADANIGREEN.NS",
    ],
    "NIFTY FMCG": [
        "ITC.NS", "HINDUNILVR.NS", "NESTLEIND.NS", "BRITANNIA.NS", "TATACONSUM.NS",
        "GODREJCP.NS", "DABUR.NS", "MARICO.NS", "COLPAL.NS", "VBL.NS",
    ],
    "NIFTY METAL": [
        "TATASTEEL.NS", "JSWSTEEL.NS", "HINDALCO.NS", "VEDL.NS", "COALINDIA.NS",
        "NMDC.NS", "JINDALSTEL.NS", "SAIL.NS", "NATIONALUM.NS", "APLAPOLLO.NS",
    ],
}

TYPE_PERSONAS = {
    "intraday": "Intraday analyst — look for short-term setups within the trading day. Orders are delivery paper trades.",
    "swing": "Swing analyst — seek multi-session setups and avoid reacting to minute noise.",
    "momentum": "Momentum Agent — focus on strong trends, breakouts, and relative price strength.",
    "fundamental": "Fundamental Agent — focus on quality large-caps, earnings resilience, and fair value.",
    "news_sentiment": "News & Sentiment Agent — focus on market sentiment shifts and sector rotation.",
    "quant": "Quant Agent — focus on systematic mean-reversion, momentum factors, and risk-adjusted setups.",
    "portfolio": "Portfolio Management Agent — focus on diversification, rebalancing, and capital allocation.",
    "risk": "Risk Management Agent — prioritize capital preservation, trimming overexposed or weak positions.",
    "adaptive": "Adaptive Trading Agent — dynamically choose between momentum or defensive strategies based on market regime.",
}


class AutonomousCycleState(TypedDict, total=False):
    agent: Dict[str, Any]
    memories: List[Dict[str, Any]]
    uid: str
    market_snapshot: List[Dict[str, Any]]
    monitor_signals: List[Dict[str, Any]]
    news_headlines: List[str]
    reasoning_output: Dict[str, Any]
    planned_order: Optional[Dict[str, Any]]
    validation_ok: bool
    validation_reason: str
    order_request: Optional[Dict[str, Any]]
    trade_executed: Optional[Dict[str, Any]]
    pending_approval: Optional[Dict[str, Any]]
    memory_entry: Optional[Dict[str, Any]]
    logs: List[Dict[str, Any]]


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def fresh_quote(price, stamp, at=None):
    try:
        if isinstance(stamp, (int, float)):
            ts = stamp / 1000 if stamp > 1e12 else stamp
        else:
            dt = datetime.fromisoformat(stamp.replace("Z", "+00:00"))
            if not dt.tzinfo:
                return False
            ts = dt.timestamp()
        age = (time.time() if at is None else at) - ts
        valid = 0 <= age < 60 if at is None else 0 < age <= 60
        return math.isfinite(float(price)) and float(price) > 0 and valid
    except (ValueError, TypeError, AttributeError, OverflowError):
        return False


def _fetch_quote(symbol: str) -> Optional[Dict[str, Any]]:
    clean = symbol.upper().replace(".NS", "").replace(".BO", "").strip()
    # 1. Check live simulated/Upstox feed first (port 4141)
    try:
        f_res = requests.get(f"{FEED_API_URL}/api/snapshot/{clean}", timeout=2)
        if f_res.status_code == 200:
            q = f_res.json()
            price = q.get("ltp") or q.get("price")
            if fresh_quote(price, q.get("timestamp")):
                return {
                    "symbol": symbol,
                    "price": float(price),
                    "changePct": float(q.get("percent") or 0),
                    "name": q.get("name") or clean,
                }
    except Exception:
        pass

    # 2. Fallback to Node.js backend Yahoo quote
    try:
        res = requests.get(
            f"{NODE_BACKEND_URL}/api/stocks/{symbol}/quote",
            timeout=6,
        )
        if res.status_code == 200:
            q = res.json()
            price = q.get("regularMarketPrice")
            if fresh_quote(price, q.get("regularMarketTime")):
                return {
                    "symbol": symbol,
                    "price": float(price),
                    "changePct": float(q.get("regularMarketChangePercent") or 0),
                    "name": q.get("shortName") or q.get("longName") or symbol,
                }
    except Exception:
        pass
    return None


def _fetch_monitor_signals(uid, symbols):
    if not uid:
        return []
    try:
        response = requests.get(f"{MONITOR_URL}/api/watchers/", timeout=2)
        response.raise_for_status()
        return [{key: w.get(key) for key in ("symbol", "name", "last_price", "triggered", "condition")}
                for w in response.json().get("watchers", [])
                if str((w.get("actions") or {}).get("user_id") or "") == str(uid)
                and str(w.get("symbol", "")).upper().removesuffix(".NS") in symbols][:12]
    except (requests.RequestException, ValueError, AttributeError):
        return []


def _fetch_user_holdings_symbols(uid: str) -> List[str]:
    if not uid:
        return []
    try:
        res = requests.get(
            f"{NODE_BACKEND_URL}/api/portfolio/summary",
            headers={"x-user-uid": uid, "x-bypass-auth": "true"},
            timeout=5,
        )
        if res.status_code == 200:
            holdings = res.json().get("holdings") or []
            out = []
            for h in holdings:
                sym = str(h.get("symbol") or "").strip().upper()
                if sym:
                    out.append(sym if sym.endswith((".NS", ".BO")) else f"{sym}.NS")
            return out
    except Exception:
        pass
    return []


_NEWS_CACHE: Dict[str, Any] = {"ts": 0.0, "headlines": []}


def _get_cached_news_headlines() -> List[str]:
    now = time.time()
    if now - _NEWS_CACHE["ts"] < 60.0:
        return _NEWS_CACHE["headlines"]
    headlines: List[str] = []
    try:
        n_res = requests.get(f"{NODE_BACKEND_URL}/api/news", timeout=3)
        if n_res.status_code == 200:
            n_data = n_res.json()
            articles = n_data if isinstance(n_data, list) else n_data.get("articles") or n_data.get("news") or []
            headlines = [
                str(a.get("title") or a.get("headline") or "")
                for a in articles[:5]
                if isinstance(a, dict) and (a.get("title") or a.get("headline"))
            ]
    except Exception:
        pass
    _NEWS_CACHE["ts"] = now
    _NEWS_CACHE["headlines"] = headlines
    return headlines


def _fetch_monitor_analysis(symbols, agent):
    if not symbols:
        return {}, "No eligible quotes."
    try:
        res = requests.post(f"{MONITOR_URL}/api/signals/analyze", json={
            "symbols": symbols, "candles": agent.get("candles", {}), "cutoff": agent.get("cutoff"),
        }, timeout=8)
        res.raise_for_status()
        data = res.json().get("results")
        if not isinstance(data, dict):
            return {}, "Unexpected Monitor response."
        return data, "" if data else "Waiting for completed 1m history."
    except (requests.RequestException, ValueError, AttributeError) as exc:
        return {}, f"Monitor unavailable ({type(exc).__name__})."


def perception_node(state: AutonomousCycleState) -> AutonomousCycleState:
    agent = state["agent"]
    uid = state.get("uid", "")
    universe = str(agent.get("marketUniverse", "NIFTY 50")).upper()
    obj_lower = str(agent.get("objective", "")).lower()

    if "quotes" in agent:
        # A closed candle is historical. Validate it against the requested bucket.
        # The backend separately verifies the current execution quote.
        cutoff = agent.get("cutoff") if agent.get("closedOnly") else None
        snapshots = [dict(q) for q in agent["quotes"] if fresh_quote(q.get("price"), q.get("timestamp"), cutoff)]
    else:
        if universe in ("MY HOLDINGS", "HOLDINGS") or "my holdings" in obj_lower:
            symbols = _fetch_user_holdings_symbols(uid)
        else:
            symbols = list(UNIVERSE_TICKERS.get(universe, []))
        symbols.extend(p["symbol"] for p in agent.get("positions", []) if p.get("symbol"))
        with ThreadPoolExecutor(max_workers=12) as pool:
            snapshots = [q for q in pool.map(_fetch_quote, dict.fromkeys(symbols)) if q]

    clean = lambda sym: sym.upper().removesuffix(".NS")
    held = {clean(p["symbol"]) for p in agent.get("positions", [])}
    allocation = {"conservative": .10, "moderate": .18, "aggressive": .25}.get(
        str(agent.get("riskTolerance", "moderate")).lower(), .15)
    capital = float(agent.get("virtualCapital", 0))
    budget = min(float(agent.get("cashBalance", 0)), max(0, float(agent.get("walletAvailable", 0))), capital * allocation)
    budget = min(budget, agent.get("maxOrderAmount") or budget)
    if agent.get("entryBlocked"):
        budget = 0
    pnl = agent.get("dailyPnl")
    if not isinstance(pnl, (int, float)) or not math.isfinite(pnl) or pnl <= -capital * float(agent.get("dailyLossLimitPct", 2)) / 100:
        budget = 0
    eligible = [q for q in snapshots if clean(q["symbol"]) in held or
                (q["price"] <= budget and len(held) < int(agent.get("maxOpenPositions", 5)))]
    keys = [clean(q["symbol"]) for q in eligible]
    analysis, issue = ({}, "") if agent.get("strategySignals") is not None else _fetch_monitor_analysis(keys, agent)
    for q in eligible:
        ind = analysis.get(clean(q["symbol"]))
        if ind and all(isinstance(ind.get(k), (float, int)) and math.isfinite(ind[k])
                       for k in ("rsi14", "ema9", "ema21", "sma50", "macdHist")):
            q["indicators"] = {k: ind.get(k) for k in ("rsi14", "ema9", "ema21", "sma50", "macdHist", "signal")}
            if agent.get("entryFilter", "any") != "any":
                n = int(agent.get("confirmationBars", 1))
                q["evidence"] = [{k: row.get(k) for k in ("rsi14", "ema9", "ema21")}
                                 for row in ind.get("series", [])[-n:]]
    if not eligible:
        issue = "No fresh quotes." if not snapshots else "No eligible positions or affordable entries within risk limits."
        if snapshots and budget == 0:
            issue = "Buy blocked by wallet funds, agent budget or daily risk limits." if pnl is not None else "Daily P&L unavailable."
    mon_hits = sum("indicators" in q for q in eligible)
    # Keep held symbols for deterministic protection, even during a Monitor outage.
    candidates = [q for q in eligible if agent.get("strategySignals") is not None or clean(q["symbol"]) in held or "indicators" in q]
    monitor_signals = _fetch_monitor_signals(uid, set(keys)) if mon_hits else []
    triggered_count = sum(1 for m in monitor_signals if m.get("triggered"))

    news_headlines: List[str] = []
    if mon_hits and (agent.get("newsMode") == "on" or (agent.get("newsMode") != "off" and
            agent.get("agentType") in ("news_sentiment", "adaptive", "fundamental"))):
        news_headlines = _get_cached_news_headlines()

    top_summary = ", ".join(
        f"{s['symbol'].replace('.NS', '')} ({s['changePct']:+.2f}%)" for s in snapshots[:4]
    ) or "Live quotes unavailable; using portfolio state"

    logs = list(state.get("logs") or [])
    logs.append({
        "timestamp": _now_iso(),
        "phase": "perception",
        "description": (
            f"Scanned {len(snapshots)} stocks in {universe} ({top_summary}), "
            f"closed 1m indicators {mon_hits}/{len(eligible)}. {issue} "
            f"checked {len(monitor_signals)} watchers ({triggered_count} triggered)"
            + (f", and analyzed {len(news_headlines)} news headlines." if news_headlines else ".")
        ),
        "details": {"scannedCount": len(snapshots), "monitorIndicators": mon_hits, "issue": issue, "triggeredCount": triggered_count},
    })
    return {"market_snapshot": candidates, "monitor_signals": monitor_signals, "news_headlines": news_headlines, "logs": logs}


def reasoning_node(state: AutonomousCycleState) -> AutonomousCycleState:
    agent = state["agent"]
    snapshots = state.get("market_snapshot") or []
    monitor_signals = state.get("monitor_signals") or []
    news_headlines = state.get("news_headlines") or []
    memories = state.get("memories") or []
    agent_type = agent.get("agentType", "adaptive")
    persona = TYPE_PERSONAS.get(agent_type, TYPE_PERSONAS["adaptive"])

    is_autonomous_active = agent.get("status") == "running" and agent.get("autonomyLevel") == "autonomous"
    snap_map = {
        s["symbol"].upper().replace(".NS", "").replace(".BO", ""): s
        for s in snapshots if s.get("symbol")
    }
    positions = agent.get("positions") or []
    loss_limit_pct = float(agent.get("stopLossPct", agent.get("dailyLossLimitPct", 2.0)))
    risk_tol = str(agent.get("riskTolerance", "moderate")).lower()
    take_profit_pct = 0.8 if risk_tol == "aggressive" else 1.5

    # 1. Deterministic price-reaction checks on existing positions (Stop-Loss / Take-Profit)
    if agent.get("status") == "running" and positions:
        for pos in positions:
            p_sym = str(pos.get("symbol") or "").upper()
            p_clean = p_sym.replace(".NS", "").replace(".BO", "")
            avg_p = float(pos.get("avgPrice") or 0)
            snap = snap_map.get(p_clean)
            cur_p = float(snap["price"]) if snap else 0
            if avg_p > 0 and cur_p > 0:
                move_pct = ((cur_p - avg_p) / avg_p) * 100.0
                policy = pos.get("exitPolicy") or agent
                stop = float(policy.get("stopLossPct", loss_limit_pct))
                target = float(policy.get("takeProfitPct", take_profit_pct))
                trail = policy.get("trailingPct", 0)
                if trail and cur_p <= (pos.get("highWater") or avg_p) * (1 - trail / 100) + 1e-10:
                    return {"reasoning_output": {"action": "SELL", "symbol": p_sym, "strategy": "trailing_stop",
                            "rationale": f"{p_clean} reached the {trail}% trailing stop."}, "logs": state.get("logs", [])}
                if move_pct <= -stop + 1e-10:
                    decision = {
                        "action": "SELL",
                        "symbol": p_sym,
                        "strategy": "stop_loss_protection",
                        "rationale": f"Stop-loss triggered on {p_clean}: price ₹{cur_p:,.2f} fell {move_pct:.2f}% from entry ₹{avg_p:,.2f} (limit -{stop}%).",
                    }
                    logs = list(state.get("logs") or [])
                    logs.append({
                        "timestamp": _now_iso(),
                        "phase": "reasoning",
                        "description": decision["rationale"],
                        "details": {"action": "SELL", "symbol": p_sym, "movePct": round(move_pct, 2)},
                    })
                    return {"reasoning_output": decision, "logs": logs}
                if move_pct >= target - 1e-10:
                    decision = {
                        "action": "SELL",
                        "symbol": p_sym,
                        "strategy": "take_profit_exit",
                        "rationale": f"Take-profit triggered on {p_clean}: price ₹{cur_p:,.2f} gained +{move_pct:.2f}% from entry ₹{avg_p:,.2f}.",
                    }
                    logs = list(state.get("logs") or [])
                    logs.append({
                        "timestamp": _now_iso(),
                        "phase": "reasoning",
                        "description": decision["rationale"],
                        "details": {"action": "SELL", "symbol": p_sym, "movePct": round(move_pct, 2)},
                    })
                    return {"reasoning_output": decision, "logs": logs}

    if agent.get("strategySignals") is not None:
        eligible = agent["strategySignals"]
        held = {str(p.get("symbol", "")).upper().removesuffix(".NS") for p in positions}
        for symbol, signal in eligible.items():
            key = symbol.upper().removesuffix(".NS")
            if not signal.get("ready"):
                continue
            action = "SELL" if key in held and signal.get("sell") else "BUY" if key not in held and signal.get("buy") else None
            if action:
                decision = {"action": action, "symbol": key + ".NS", "strategy": agent.get("strategyName", "saved strategy"),
                            "rationale": "Saved Studio strategy produced a " + action + " signal on the closed candle."}
                return {"reasoning_output": decision, "logs": state.get("logs", [])}
        return {"reasoning_output": {"action": "HOLD", "rationale": "Linked Studio strategy has no eligible signal."}, "logs": state.get("logs", [])}

    if "quotes" in agent:
        snapshots = [s for s in snapshots if s.get("indicators")]
        if not snapshots:
            logs = list(state.get("logs") or [])
            reason = (logs[-1].get("details", {}).get("issue") if logs else "") or "No valid closed indicators."
            logs.append({"timestamp": _now_iso(), "phase": "reasoning", "description": reason,
                         "details": {"action": "HOLD"}})
            return {"reasoning_output": {"action": "HOLD", "rationale": reason}, "logs": logs}

    action_guidance = (
        "Since this agent is ACTIVE and AUTONOMOUS, prefer selecting the strongest BUY (or SELL if an existing position is weak) opportunity that fits the objective; only choose HOLD if no valid setup exists."
        if is_autonomous_active
        else "Decide ONE action for this cycle: BUY, SELL, or HOLD."
    )

    prompt = f"""You are {agent.get('name')} ({persona}).
Objective: {agent.get('objective')}
Risk tolerance: {agent.get('riskTolerance')}
Entry restriction: {agent.get('entryBlocked') or agent.get('entryFilter', 'any')}. Only propose SELL or HOLD when entries are blocked.
Maximum per buy: {agent.get("maxOrderAmount") or "risk allocation"}. Use only the supplied evidence.
Agent cash budget: ₹{agent.get('cashBalance', 0):,.2f}
Wallet available after pending buys: ₹{agent.get('walletAvailable', 0):,.2f}
Current open positions: {json.dumps(agent.get('positions', []))}
Recent memories: {json.dumps(memories[:4], default=str)}
Live market snapshot: {json.dumps(snapshots)}
Monitor service signals across universe: {json.dumps(monitor_signals[:12], default=str)}
Recent news headlines: {json.dumps(news_headlines)}

{action_guidance}
Respond ONLY with valid JSON:
{{
  "action": "BUY" | "SELL" | "HOLD",
  "symbol": "TICKER.NS or null",
  "strategy": "short strategy name",
  "rationale": "1-2 concise sentences explaining why"
}}"""

    attempts = 0
    used_model = os.getenv("AEGIS_MODEL") or "gemini-3.5-flash-lite"
    used_fallback = False
    fallback_model = "gemini-3.1-flash-lite"

    def _invoke_with_retry(target_llm):
        nonlocal attempts
        for local_attempt in (1, 2):
            attempts += 1
            try:
                return target_llm.invoke([
                    SystemMessage(content="Return strict JSON only, no markdown fences."),
                    HumanMessage(content=prompt),
                ])
            except Exception as exc:
                status = getattr(exc, "status_code", None) or getattr(exc, "code", None)
                transient = (isinstance(exc, (TimeoutError, ConnectionError, requests.Timeout, requests.ConnectionError))
                             or "timeout" in type(exc).__name__.lower()
                             or status in (408, 429, 500, 502, 503, 504))
                if local_attempt == 2 or not transient:
                    raise
                delay = getattr(getattr(exc, "response", None), "headers", {}).get("Retry-After", "1")
                if not str(delay).isdigit() or int(delay) > 3:
                    raise
                time.sleep(max(1, int(delay)))

    try:
        llm = get_llm(temperature=0.1, agent_cycle=True)
        try:
            resp = _invoke_with_retry(llm)
        except Exception:
            if used_model == fallback_model:
                raise
            used_fallback = True
            used_model = fallback_model
            fallback_llm = get_llm(temperature=0.1, model=fallback_model, agent_cycle=True)
            resp = fallback_llm.invoke([
                SystemMessage(content="Return strict JSON only, no markdown fences."),
                HumanMessage(content=prompt),
            ])
            attempts += 1
        raw = resp.content
        if isinstance(raw, list):
            raw = "".join(part.get("text", "") if isinstance(part, dict) else str(part) for part in raw)
        raw = str(raw).strip()
        if "```" in raw:
            raw = raw.split("```")[1].removeprefix("json").strip()
        decision = json.loads(raw)
        if not isinstance(decision, dict) or decision.get("action") not in ("BUY", "SELL", "HOLD"):
            raise ValueError("Invalid decision")
        if decision["action"] != "HOLD":
            ticker = str(decision.get("symbol")).upper().strip().removesuffix(".NS")
            match = next((q for q in snapshots if q["symbol"].upper().removesuffix(".NS") == ticker), None)
            if not match:
                raise ValueError("Unavailable symbol")
            decision["symbol"] = match["symbol"]
        for key in ("strategy", "rationale"):
            if key in decision and not isinstance(decision[key], str):
                raise ValueError("Invalid decision field")
    except Exception as exc:
        code = getattr(exc, "status_code", None) or getattr(exc, "code", None)
        error = type(exc).__name__ + (f" HTTP {code}" if isinstance(code, int) else "")
        decision = {"action": "HOLD", "error": error,
                    "rationale": f"Model unavailable or invalid response ({error}, {attempts} attempts). No order."}

    logs = list(state.get("logs") or [])
    logs.append({
        "timestamp": _now_iso(),
        "phase": "reasoning",
        "description": decision.get("rationale", "Completed market reasoning."),
        "details": {
            "action": decision.get("action"),
            "symbol": decision.get("symbol"),
            "attempts": attempts,
            "model": used_model,
            "fallback": used_fallback,
        },
    })
    return {"reasoning_output": decision, "logs": logs}


def planning_node(state: AutonomousCycleState) -> AutonomousCycleState:
    agent = state["agent"]
    decision = state.get("reasoning_output") or {}
    snapshots = state.get("market_snapshot") or []
    action = decision.get("action", "HOLD")
    symbol = decision.get("symbol")
    logs = list(state.get("logs") or [])

    if action == "HOLD" or not symbol:
        logs.append({
            "timestamp": _now_iso(),
            "phase": "planning",
            "description": f"Selected strategy '{decision.get('strategy', 'hold')}': no new order scheduled.",
            "details": {},
        })
        return {"planned_order": None, "logs": logs}

    snap = next((s for s in snapshots if s["symbol"].upper().removesuffix(".NS") == str(symbol).upper().removesuffix(".NS")), None)

    if not snap or snap["price"] <= 0:
        logs.append({
            "timestamp": _now_iso(),
            "phase": "planning",
            "description": f"Could not price {symbol}; skipping order plan.",
            "details": {},
        })
        return {"planned_order": None, "logs": logs}

    price = snap["price"]
    risk_alloc = {"conservative": 0.10, "moderate": 0.18, "aggressive": 0.25}.get(
        str(agent.get("riskTolerance", "moderate")).lower(), 0.15
    )
    cash = float(agent.get("cashBalance", 0))
    if action == "BUY":
        held = next((p for p in agent.get("positions", []) if str(p.get("symbol", "")).upper().removesuffix(".NS") == str(snap["symbol"]).upper().removesuffix(".NS")), {})
        capital = float(agent.get("virtualCapital", 0))
        budget = max(0, min(cash, float(agent.get("walletAvailable", 0)), capital * risk_alloc,
                            float(agent.get("maxOrderAmount") or capital),
                            capital * float(agent.get("maxExposurePct", 35)) / 100 - float(held.get("quantity", 0)) * price))
        qty = max(1, int(budget // price)) if budget >= price else 0
    else:
        snap_clean = str(snap["symbol"]).upper().replace(".NS", "").replace(".BO", "")
        pos = next(
            (
                p for p in agent.get("positions", [])
                if str(p.get("symbol") or "").upper().replace(".NS", "").replace(".BO", "") == snap_clean
            ),
            None,
        )
        qty = int(pos.get("quantity", 0)) if pos else 0

    if qty <= 0:
        logs.append({
            "timestamp": _now_iso(),
            "phase": "planning",
            "description": f"Insufficient wallet funds, agent budget or position for {action} {snap['symbol']}; holding.",
            "details": {},
        })
        return {"planned_order": None, "logs": logs}

    planned = {
        "side": action,
        "symbol": snap["symbol"],
        "quantity": qty,
        "price": round(price, 2),
        "evidence": snap.get("evidence", []),
        "strategy": decision.get("strategy", agent.get("agentType")),
        "rationale": decision.get("rationale", ""),
    }
    logs.append({
        "timestamp": _now_iso(),
        "phase": "planning",
        "description": f"Planned {action} {qty} {snap['symbol']} @ ₹{price:,.2f} using '{planned['strategy']}' strategy.",
        "details": planned,
    })
    return {"planned_order": planned, "logs": logs}


def validation_node(state: AutonomousCycleState) -> AutonomousCycleState:
    """Deterministic risk & constraint checks — LLM cannot override."""
    agent = state["agent"]
    order = state.get("planned_order")
    logs = list(state.get("logs") or [])

    if not order:
        logs.append({
            "timestamp": _now_iso(),
            "phase": "validation",
            "description": "Risk checks passed (no active order).",
            "details": {"ok": True},
        })
        return {"validation_ok": True, "validation_reason": "no_order", "logs": logs}

    if order["side"] == "BUY":
        if agent.get("entryBlocked"):
            return {"validation_ok": False, "validation_reason": agent["entryBlocked"], "logs": logs}
        if agent.get("maxOrderAmount") and order["price"] * order["quantity"] > agent["maxOrderAmount"]:
            return {"validation_ok": False, "validation_reason": "Per-buy limit reached.", "logs": logs}
        check = agent.get("entryFilter", "any")
        if check != "any":
            n = agent.get("confirmationBars", 1)
            bars = order.get("evidence", [])[-n:]
            def passes(bar):
                if check in ("rsiBelow", "rsiAbove"):
                    rsi = bar.get("rsi14")
                    return rsi is not None and (rsi < agent["rsiLevel"] if check == "rsiBelow" else rsi > agent["rsiLevel"])
                fast, slow = bar.get("ema9"), bar.get("ema21")
                return fast is not None and slow is not None and (fast > slow if check == "emaBullish" else fast < slow)
            if len(bars) != n or not all(map(passes, bars)):
                return {"validation_ok": False, "validation_reason": "Entry confirmation failed: " + check, "logs": logs}

    # 1. Daily loss limit check
    virtual_cap = float(agent.get("virtualCapital", 100000))
    pnl = agent.get("dailyPnl")
    if order["side"] == "BUY" and (not isinstance(pnl, (int,float)) or not math.isfinite(pnl)):
        return {"validation_ok": False, "validation_reason": "Daily P&L unavailable", "logs": logs}
    max_loss_pct = float(agent.get("dailyLossLimitPct", 2.0))
    if order["side"] == "BUY" and virtual_cap > 0 and (-pnl / virtual_cap) * 100 >= max_loss_pct:
        reason = f"Blocked BUY: drawdown exceeds daily loss limit ({max_loss_pct}%)."
        logs.append({"timestamp": _now_iso(), "phase": "validation", "description": reason, "details": {"ok": False}})
        return {"validation_ok": False, "validation_reason": reason, "logs": logs}

    # 2. Max open positions check
    positions = agent.get("positions") or []
    max_pos = int(agent.get("maxOpenPositions", 5))
    already_held = any(p.get("symbol") == order["symbol"] for p in positions)
    if order["side"] == "BUY" and not already_held and len(positions) >= max_pos:
        reason = f"Blocked BUY: max open positions limit ({max_pos}) reached."
        logs.append({"timestamp": _now_iso(), "phase": "validation", "description": reason, "details": {"ok": False}})
        return {"validation_ok": False, "validation_reason": reason, "logs": logs}

    # 3. Capital isolation check
    if order["side"] == "BUY" and order["quantity"] * order["price"] > float(agent.get("cashBalance", 0)):
        reason = "Blocked BUY: exceeds agent's remaining trading budget."
        logs.append({"timestamp": _now_iso(), "phase": "validation", "description": reason, "details": {"ok": False}})
        return {"validation_ok": False, "validation_reason": reason, "logs": logs}

    if order["side"] == "BUY" and order["quantity"] * order["price"] > max(0, float(agent.get("walletAvailable", 0))):
        return {"validation_ok": False, "validation_reason": "Insufficient available wallet funds", "logs": logs}

    # 4. Single-stock concentration check (max 35% of trading budget)
    if order["side"] == "BUY" and virtual_cap > 0:
        existing_pos = next((p for p in positions if p.get("symbol") == order["symbol"]), None)
        existing_val = float(existing_pos.get("quantity", 0)) * float(existing_pos.get("currentPrice") or existing_pos.get("avgPrice") or 0) if existing_pos else 0.0
        new_exposure_pct = ((existing_val + order["quantity"] * order["price"]) / virtual_cap) * 100
        if new_exposure_pct > agent.get("maxExposurePct", 35):
            reason = f"Blocked BUY: {order['symbol']} exposure ({new_exposure_pct:.1f}%) exceeds the configured maximum single-stock cap."
            logs.append({"timestamp": _now_iso(), "phase": "validation", "description": reason, "details": {"ok": False}})
            return {"validation_ok": False, "validation_reason": reason, "logs": logs}

    logs.append({
        "timestamp": _now_iso(),
        "phase": "validation",
        "description": f"Risk validation passed for {order['side']} {order['quantity']} {order['symbol']} (positions {len(positions)}/{max_pos}, loss limit {max_loss_pct}%).",
        "details": {"ok": True},
    })
    return {"validation_ok": True, "validation_reason": "passed", "logs": logs}


def execution_node(state: AutonomousCycleState) -> AutonomousCycleState:
    agent = state["agent"]
    order = state.get("planned_order")
    logs = list(state.get("logs") or [])
    autonomy = agent.get("autonomyLevel", "user_approval")

    if not order or not state.get("validation_ok"):
        return {"trade_executed": None, "pending_approval": None, "logs": logs}

    if autonomy == "research_only" or agent.get("status") == "monitoring":
        logs.append({
            "timestamp": _now_iso(),
            "phase": "execution",
            "description": f"Research-only mode: recommended {order['side']} {order['quantity']} {order['symbol']} @ ₹{order['price']:,.2f} (not executed).",
            "details": order,
        })
        return {"trade_executed": None, "pending_approval": None, "logs": logs}

    if autonomy == "user_approval":
        logs.append({
            "timestamp": _now_iso(),
            "phase": "execution",
            "description": f"Queued {order['side']} {order['quantity']} {order['symbol']} @ ₹{order['price']:,.2f} for user approval.",
            "details": order,
        })
        return {"trade_executed": None, "pending_approval": order, "logs": logs}

    if autonomy != "autonomous" or agent.get("status") != "running":
        return {"order_request": None, "logs": logs}
    logs.append({"timestamp": _now_iso(), "phase": "execution",
                 "description": "Validated paper order request.", "details": order})
    return {"order_request": order, "trade_executed": None, "pending_approval": None, "logs": logs}


def evaluation_node(state: AutonomousCycleState) -> AutonomousCycleState:
    agent = state["agent"]
    decision = state.get("reasoning_output") or {}
    logs = list(state.get("logs") or [])
    summary = (
        f"Cycle completed: action={decision.get('action', 'HOLD')}, "
        f"symbol={decision.get('symbol') or 'NONE'}, "
        f"rationale={decision.get('rationale', '')}"
    )
    logs.append({
        "timestamp": _now_iso(),
        "phase": "evaluation",
        "description": "Recorded cycle outcome to persistent agent memory.",
        "details": {},
    })
    memory_entry = {
        "memoryType": "decision",
        "content": summary,
        "metadata": {
            "executed": bool(state.get("trade_executed")),
            "pendingApproval": bool(state.get("pending_approval")),
        },
    }
    return {"memory_entry": memory_entry, "logs": logs}


def _build_runner():
    g = StateGraph(AutonomousCycleState)
    g.add_node("perception", perception_node)
    g.add_node("reasoning", reasoning_node)
    g.add_node("planning", planning_node)
    g.add_node("validation", validation_node)
    g.add_node("execution", execution_node)
    g.add_node("evaluation", evaluation_node)

    g.add_edge(START, "perception")
    g.add_edge("perception", "reasoning")
    g.add_edge("reasoning", "planning")
    g.add_edge("planning", "validation")
    g.add_edge("validation", "execution")
    g.add_edge("execution", "evaluation")
    g.add_edge("evaluation", END)
    return g.compile()


autonomous_runner_graph = _build_runner()


def run_autonomous_cycle(agent: Dict[str, Any], memories: List[Dict[str, Any]], uid: str) -> Dict[str, Any]:
    result = autonomous_runner_graph.invoke({
        "agent": agent,
        "memories": memories,
        "uid": uid,
        "logs": [],
    })
    position_prices = {
        s["symbol"]: s["price"]
        for s in (result.get("market_snapshot") or [])
        if s.get("symbol") and s.get("price")
    }
    decision = result.get("reasoning_output") or {}
    snap = next((s for s in result.get("market_snapshot", []) if s["symbol"] == decision.get("symbol")), {})
    held = next((p for p in agent.get("positions", []) if p["symbol"].removesuffix(".NS") ==
                 snap.get("symbol", "").removesuffix(".NS")), {})
    capital = agent.get("virtualCapital", 0)
    allocation = {"conservative": .10, "moderate": .18, "aggressive": .25}.get(agent.get("riskTolerance", "moderate"), .15)
    payload = {
        "indicators": snap.get("indicators"),
        "sizing": {
            "allocation": capital * allocation,
            "orderLimit": agent.get("maxOrderAmount") or None,
            "exposureLeft": capital * agent.get("maxExposurePct", 35) / 100 - held.get("quantity", 0) * snap.get("price", 0),
        } if decision.get("action") == "BUY" else None,
        "logs": result.get("logs", []),
        "decision": result.get("reasoning_output"),
        "validationReason": result.get("validation_reason"),

        "trade": None,
        "orderRequest": result.get("order_request"),
        "pendingApproval": result.get("pending_approval"),
        "memory": result.get("memory_entry"),
        "positionPrices": position_prices,
    }
    # Only the requesting scheduler can persist and submit a timely result.
    return payload
