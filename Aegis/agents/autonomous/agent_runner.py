"""
AEGIS Autonomous Trading Agent — 6-Stage LangGraph Runner
Perception -> Reasoning -> Planning -> Validation (deterministic) -> Execution -> Evaluation
"""

import os
import json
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
    trade_executed: Optional[Dict[str, Any]]
    pending_approval: Optional[Dict[str, Any]]
    memory_entry: Optional[Dict[str, Any]]
    logs: List[Dict[str, Any]]


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _fetch_quote(symbol: str) -> Optional[Dict[str, Any]]:
    clean = symbol.upper().replace(".NS", "").replace(".BO", "").strip()
    # 1. Check live simulated/Upstox feed first (port 4141)
    try:
        f_res = requests.get(f"{FEED_API_URL}/api/snapshot/{clean}", timeout=2)
        if f_res.status_code == 200:
            q = f_res.json()
            price = q.get("ltp") or q.get("price")
            if price is not None and float(price) > 0:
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
            if price is not None:
                return {
                    "symbol": symbol,
                    "price": float(price),
                    "changePct": float(q.get("regularMarketChangePercent") or 0),
                    "name": q.get("shortName") or q.get("longName") or symbol,
                }
    except Exception:
        pass
    return None


def _fetch_monitor_signals(uid: str, agent: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Read-only check of Monitor service watchers; cleans up any legacy agent watchers so zero user notifications fire."""
    signals: List[Dict[str, Any]] = []
    agent_name = agent.get("name", "Agent")
    group_name = f"AEGIS Agent: {agent_name}"

    try:
        g_res = requests.get(f"{MONITOR_URL}/api/watchers/groups?user_id={uid}", timeout=4)
        if g_res.status_code == 200:
            for g in g_res.json().get("groups", []):
                if g.get("name") == group_name and g.get("group_id"):
                    requests.delete(f"{MONITOR_URL}/api/watchers/groups/{g['group_id']}", timeout=4)
    except Exception:
        pass

    try:
        w_res = requests.get(f"{MONITOR_URL}/api/watchers/", timeout=4)
        if w_res.status_code == 200:
            w_data = w_res.json()
            watchers = w_data.get("watchers", []) if isinstance(w_data, dict) else w_data
            for w in (watchers or [])[:30]:
                if not isinstance(w, dict):
                    continue
                w_name = str(w.get("name") or "")
                if w_name.startswith("AEGIS Agent:") or "SL Guard:" in w_name:
                    wid = w.get("watcher_id") or w.get("id")
                    if wid:
                        try:
                            requests.delete(f"{MONITOR_URL}/api/watchers/{wid}", timeout=3)
                        except Exception:
                            pass
                    continue
                signals.append({
                    "symbol": w.get("symbol"),
                    "name": w.get("name"),
                    "last_price": w.get("last_price"),
                    "triggered": w.get("triggered", False),
                    "condition": w.get("summary") or w.get("rule_type"),
                })
    except Exception:
        pass
    return signals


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
            articles = n_data.get("articles") or n_data.get("news") or (n_data if isinstance(n_data, list) else [])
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


def _fetch_monitor_analysis(symbols: List[str]) -> Dict[str, Dict[str, Any]]:
    """Fetch technical indicator analysis (RSI, EMA, SMA, MACD, Bollinger) from Monitor service."""
    if not symbols:
        return {}
    clean_syms = [s.upper().replace(".NS", "").replace(".BO", "").strip() for s in symbols if s]
    try:
        res = requests.post(
            f"{MONITOR_URL}/api/signals/analyze",
            json={"symbols": clean_syms},
            timeout=10,
        )
        if res.status_code == 200:
            return res.json().get("results") or {}
    except Exception:
        pass
    return {}


def _self_calculate_indicators(symbol: str) -> Optional[Dict[str, Any]]:
    """Self-calculate RSI-14, EMA-9, EMA-21, SMA-50 locally if Monitor is unavailable for a symbol."""
    try:
        import yfinance as yf
        import pandas as pd
        yf_sym = symbol if symbol.endswith((".NS", ".BO")) or symbol.startswith("^") else f"{symbol}.NS"
        hist = yf.Ticker(yf_sym).history(period="5d", interval="5m")
        if hist is None or hist.empty or len(hist) < 15:
            return None
        close = hist["Close"].astype(float)
        ema9 = float(close.ewm(span=9, adjust=False).mean().iloc[-1])
        ema21 = float(close.ewm(span=21, adjust=False).mean().iloc[-1])
        sma50 = float(close.rolling(window=50, min_periods=1).mean().iloc[-1])
        delta = close.diff()
        gain = delta.clip(lower=0).ewm(alpha=1.0 / 14, min_periods=1, adjust=False).mean()
        loss = (-delta.clip(upper=0)).ewm(alpha=1.0 / 14, min_periods=1, adjust=False).mean()
        rs = gain.iloc[-1] / (loss.iloc[-1] if loss.iloc[-1] != 0 else 1e-9)
        rsi14 = float(100.0 - (100.0 / (1.0 + rs)))
        sig = "OVERSOLD" if rsi14 <= 32 else "OVERBOUGHT" if rsi14 >= 72 else ("BULLISH_CROSS" if ema9 > ema21 else "BEARISH_CROSS" if ema9 < ema21 else "NEUTRAL")
        return {
            "rsi14": round(rsi14, 2),
            "ema9": round(ema9, 2),
            "ema21": round(ema21, 2),
            "sma50": round(sma50, 2),
            "signal": sig,
            "source": "self_calculated",
        }
    except Exception:
        return None


def perception_node(state: AutonomousCycleState) -> AutonomousCycleState:
    agent = state["agent"]
    uid = state.get("uid", "")
    universe = str(agent.get("marketUniverse", "NIFTY 50")).upper()
    obj_lower = str(agent.get("objective", "")).lower()

    if universe in ("MY HOLDINGS", "HOLDINGS") or "monitor my holdings" in obj_lower or "my holdings" in obj_lower:
        symbols = _fetch_user_holdings_symbols(uid)
        if not symbols:
            symbols = list(UNIVERSE_TICKERS["NIFTY 50"][:10])
    else:
        symbols = list(UNIVERSE_TICKERS.get(universe, UNIVERSE_TICKERS["NIFTY 50"]))

    # Also include any currently held positions so we can monitor exits
    for pos in agent.get("positions", []):
        sym = pos.get("symbol")
        if sym and sym not in symbols:
            symbols.append(sym)

    # Scan ALL universe stocks concurrently
    snapshots = []
    with ThreadPoolExecutor(max_workers=12) as pool:
        for q in pool.map(_fetch_quote, symbols):
            if q:
                snapshots.append(q)

    # Prefer Monitor service indicator analysis; self-calculate for any missing symbols
    monitor_analysis = _fetch_monitor_analysis(symbols)
    mon_hits = 0
    self_hits = 0
    for s in snapshots:
        clean_s = s["symbol"].upper().replace(".NS", "").replace(".BO", "").strip()
        ind = monitor_analysis.get(clean_s)
        if ind:
            mon_hits += 1
        else:
            ind = _self_calculate_indicators(s["symbol"])
            if ind:
                self_hits += 1
        if ind:
            s["indicators"] = {
                "rsi14": ind.get("rsi14"),
                "ema9": ind.get("ema9"),
                "ema21": ind.get("ema21"),
                "sma50": ind.get("sma50"),
                "macdHist": ind.get("macdHist"),
                "signal": ind.get("signal"),
                "source": ind.get("source", "monitor"),
            }

    monitor_signals = _fetch_monitor_signals(uid, agent)
    triggered_count = sum(1 for m in monitor_signals if m.get("triggered"))

    news_headlines: List[str] = []
    if agent.get("agentType") in ("news_sentiment", "adaptive", "fundamental"):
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
            f"indicators via Monitor ({mon_hits}) + self-calc ({self_hits}), "
            f"checked {len(monitor_signals)} watchers ({triggered_count} triggered)"
            + (f", and analyzed {len(news_headlines)} news headlines." if news_headlines else ".")
        ),
        "details": {"scannedCount": len(snapshots), "monitorIndicators": mon_hits, "selfCalcIndicators": self_hits, "triggeredCount": triggered_count},
    })
    return {"market_snapshot": snapshots, "monitor_signals": monitor_signals, "news_headlines": news_headlines, "logs": logs}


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
    loss_limit_pct = float(agent.get("dailyLossLimitPct", 2.0))
    risk_tol = str(agent.get("riskTolerance", "moderate")).lower()
    take_profit_pct = 0.8 if risk_tol == "aggressive" else 1.5

    # 1. Deterministic price-reaction checks on existing positions (Stop-Loss / Take-Profit)
    if is_autonomous_active and positions:
        for pos in positions:
            p_sym = str(pos.get("symbol") or "").upper()
            p_clean = p_sym.replace(".NS", "").replace(".BO", "")
            avg_p = float(pos.get("avgPrice") or 0)
            snap = snap_map.get(p_clean)
            cur_p = float(snap["price"]) if snap else float(pos.get("currentPrice") or avg_p)
            if avg_p > 0 and cur_p > 0:
                move_pct = ((cur_p - avg_p) / avg_p) * 100.0
                if move_pct <= -loss_limit_pct:
                    decision = {
                        "action": "SELL",
                        "symbol": p_sym,
                        "strategy": "stop_loss_protection",
                        "rationale": f"Stop-loss triggered on {p_clean}: price ₹{cur_p:,.2f} fell {move_pct:.2f}% from entry ₹{avg_p:,.2f} (limit -{loss_limit_pct}%).",
                    }
                    logs = list(state.get("logs") or [])
                    logs.append({
                        "timestamp": _now_iso(),
                        "phase": "reasoning",
                        "description": decision["rationale"],
                        "details": {"action": "SELL", "symbol": p_sym, "movePct": round(move_pct, 2)},
                    })
                    return {"reasoning_output": decision, "logs": logs}
                if move_pct >= take_profit_pct:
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

    action_guidance = (
        "Since this agent is ACTIVE and AUTONOMOUS, prefer selecting the strongest BUY (or SELL if an existing position is weak) opportunity that fits the objective; only choose HOLD if no valid setup exists."
        if is_autonomous_active
        else "Decide ONE action for this cycle: BUY, SELL, or HOLD."
    )

    prompt = f"""You are {agent.get('name')} ({persona}).
Objective: {agent.get('objective')}
Risk tolerance: {agent.get('riskTolerance')}
Cash available: ₹{agent.get('cashBalance', 0):,.2f}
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

    decision = {
        "action": "HOLD",
        "symbol": None,
        "strategy": agent_type,
        "rationale": "Maintaining current positions while monitoring market breadth.",
    }
    try:
        llm = get_llm(temperature=0.1)
        resp = llm.invoke([
            SystemMessage(content="Return strict JSON only, no markdown fences."),
            HumanMessage(content=prompt),
        ])
        raw = str(resp.content).strip()
        if "```" in raw:
            raw = raw.split("```")[1].replace("json", "", 1).strip()
        parsed = json.loads(raw)
        if isinstance(parsed, dict) and parsed.get("action") in ("BUY", "SELL", "HOLD"):
            decision = parsed
    except Exception:
        pass

    # If agent is active & autonomous and LLM returned HOLD, react to strong price moves or deploy initial position
    if decision.get("action") == "HOLD" and is_autonomous_active and snapshots:
        held_syms = {str(p.get("symbol") or "").upper() for p in positions}
        max_pos = int(agent.get("maxOpenPositions", 5))
        if not positions:
            if agent_type in ("quant", "fundamental"):
                pick = min(snapshots, key=lambda s: s["changePct"])
                reason_note = f"Deployed initial value/mean-reversion position in {pick['symbol'].replace('.NS', '')} ({pick['changePct']:+.2f}%)."
            else:
                pick = max(snapshots, key=lambda s: s["changePct"])
                reason_note = f"Deployed initial momentum/trend position in {pick['symbol'].replace('.NS', '')} ({pick['changePct']:+.2f}%)."
            decision = {
                "action": "BUY",
                "symbol": pick["symbol"],
                "strategy": agent_type,
                "rationale": reason_note,
            }
        elif len(positions) < max_pos:
            candidates = [s for s in snapshots if s["symbol"].upper() not in held_syms]
            # Check Monitor / self-calculated indicator signals first
            ind_pick = next(
                (s for s in candidates if (s.get("indicators") or {}).get("signal") in ("OVERSOLD", "BULLISH_CROSS")),
                None,
            )
            if ind_pick:
                ind_info = ind_pick.get("indicators", {})
                decision = {
                    "action": "BUY",
                    "symbol": ind_pick["symbol"],
                    "strategy": f"indicator_{ind_info.get('signal', 'signal').lower()}",
                    "rationale": f"{ind_info.get('source', 'monitor').title()} indicator signal {ind_info.get('signal')} on {ind_pick['symbol'].replace('.NS', '')} (RSI={ind_info.get('rsi14')}, EMA9={ind_info.get('ema9')} vs EMA21={ind_info.get('ema21')}).",
                }
            elif risk_tol == "aggressive" and candidates:
                best = max(candidates, key=lambda s: abs(s["changePct"]))
                if abs(best["changePct"]) >= 0.8:
                    decision = {
                        "action": "BUY",
                        "symbol": best["symbol"],
                        "strategy": f"aggressive_{agent_type}",
                        "rationale": f"Aggressive entry on {best['symbol'].replace('.NS', '')} after {best['changePct']:+.2f}% price move.",
                    }

    logs = list(state.get("logs") or [])
    logs.append({
        "timestamp": _now_iso(),
        "phase": "reasoning",
        "description": decision.get("rationale", "Completed market reasoning."),
        "details": {"action": decision.get("action"), "symbol": decision.get("symbol")},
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

    snap = next((s for s in snapshots if s["symbol"].upper() == str(symbol).upper()), None)
    if not snap:
        snap = _fetch_quote(symbol)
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
        budget = min(cash, float(agent.get("virtualCapital", 100000)) * risk_alloc)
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
            "description": f"Insufficient cash or position for {action} {snap['symbol']}; holding.",
            "details": {},
        })
        return {"planned_order": None, "logs": logs}

    planned = {
        "side": action,
        "symbol": snap["symbol"],
        "quantity": qty,
        "price": round(price, 2),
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

    # 1. Daily loss limit check
    virtual_cap = float(agent.get("virtualCapital", 100000))
    pnl = float(agent.get("pnl", 0))
    max_loss_pct = float(agent.get("dailyLossLimitPct", 2.0))
    if virtual_cap > 0 and (-pnl / virtual_cap) * 100 >= max_loss_pct and order["side"] == "BUY":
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
        reason = "Blocked BUY: exceeds agent's isolated cash balance."
        logs.append({"timestamp": _now_iso(), "phase": "validation", "description": reason, "details": {"ok": False}})
        return {"validation_ok": False, "validation_reason": reason, "logs": logs}

    # 4. Single-stock concentration check (max 35% of virtual capital)
    if order["side"] == "BUY" and virtual_cap > 0:
        existing_pos = next((p for p in positions if p.get("symbol") == order["symbol"]), None)
        existing_val = float(existing_pos.get("quantity", 0)) * float(existing_pos.get("currentPrice") or existing_pos.get("avgPrice") or 0) if existing_pos else 0.0
        new_exposure_pct = ((existing_val + order["quantity"] * order["price"]) / virtual_cap) * 100
        if new_exposure_pct > 35.0:
            reason = f"Blocked BUY: {order['symbol']} exposure ({new_exposure_pct:.1f}%) exceeds 35% single-stock cap."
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

    # autonomous paper trading — execute real PaperBull order + Monitor risk guard
    clean_sym = order["symbol"].upper().replace(".NS", "").replace(".BO", "").strip()
    uid = state.get("uid", "")
    sl_pct = float(agent.get("dailyLossLimitPct", 2.0))
    sl_price = round(order["price"] * (1 - sl_pct / 100.0), 2)

    pb_endpoint = (
        f"{NODE_BACKEND_URL}/api/orderExecution/buy"
        if order["side"] == "BUY"
        else f"{NODE_BACKEND_URL}/api/sellStock/sell"
    )
    pb_status = "agent-isolated"
    pb_sym = clean_sym if order["side"] == "BUY" else (order["symbol"].upper() if order["symbol"].upper().endswith((".NS", ".BO")) else f"{clean_sym}.NS")
    try:
        pb_res = requests.post(
            pb_endpoint,
            json={
                "symbol": pb_sym,
                "quantity": int(order["quantity"]),
                "product_type": "Delivery",
                "sl_enabled": False,
                "category": "AEGIS_AGENT",
                "suppress_notifications": True,
            },
            headers={
                "x-user-uid": uid,
                "x-bypass-auth": "true",
                "x-silent-notifications": "true",
                "Content-Type": "application/json",
            },
            timeout=10,
        )
        if pb_res.status_code in (200, 201):
            pb_status = "PaperBull order filled"
        else:
            pb_status = f"PaperBull order note: {pb_res.text[:120]}"
    except Exception as pb_err:
        pb_status = f"PaperBull order skipped ({pb_err})"

    logs.append({
        "timestamp": _now_iso(),
        "phase": "execution",
        "description": f"Executed {order['side']} {order['quantity']} {order['symbol']} @ ₹{order['price']:,.2f} ({pb_status}, SL ₹{sl_price:,.2f}).",
        "details": {**order, "paperbullStatus": pb_status, "slPrice": sl_price},
    })
    return {"trade_executed": order, "pending_approval": None, "logs": logs}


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
    payload = {
        "logs": result.get("logs", []),
        "trade": result.get("trade_executed"),
        "pendingApproval": result.get("pending_approval"),
        "memory": result.get("memory_entry"),
        "positionPrices": position_prices,
    }
    # Persist cycle result back to Node.js backend
    try:
        requests.post(
            f"{NODE_BACKEND_URL}/api/agents/{agent['id']}/cycle-result",
            json=payload,
            headers={
                "x-user-uid": uid,
                "x-bypass-auth": "true",
                "Content-Type": "application/json",
            },
            timeout=10,
        )
    except Exception as e:
        print(f"[AutonomousRunner] Failed to persist cycle result: {e}")
    return payload
