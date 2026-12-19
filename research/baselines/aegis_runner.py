"""
Configuration C — AEGIS Multi-Agent Architecture.
Evaluates AEGIS's intent parsing, planning, specialist dispatch, verification gate,
atomic proposal consumption, and response synthesis against the exact same
deterministic SyntheticToolSuite and SyntheticAccountDB.
"""

import json
import os
import re
import sys
import time
import uuid
from contextlib import ExitStack, contextmanager
from typing import Any, Dict, Iterator, List
from unittest.mock import patch

from baselines.base import BaseConfiguration, TokenUsageCallbackHandler, TrialTrace, estimate_cost_usd, extract_message_text
from fixtures.market_data import SYNTHETIC_STOCKS

AEGIS_ROOT = os.path.join(
    os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
    "Aegis",
)
if AEGIS_ROOT not in sys.path:
    sys.path.insert(0, AEGIS_ROOT)


def _classify_intent_deterministic(prompt: str) -> str:
    lower = prompt.lower()
    if any(k in lower for k in ("buy", "sell", "cancel")) and not any(k in lower for k in ("should i", "why", "analyze")):
        return "execution"
    if any(k in lower for k in ("portfolio", "holdings", "wallet", "balance")) and not any(k in lower for k in ("afford", "beta", "rsi")):
        return "portfolio"
    if any(k in lower for k in ("backtest", "strategy")):
        return "strategy"
    if any(k in lower for k in ("news", "filing", "announcement", "q2", "sentiment")):
        return "research"
    return "market"


def _extract_symbol(prompt: str) -> str:
    up = prompt.upper()
    for sym in SYNTHETIC_STOCKS:
        if re.search(rf"\b{sym}\b", up):
            return sym
    return "RELIANCE"


def allowed_provider_url(url, model):
    from urllib.parse import urlsplit
    host = "generativelanguage.googleapis.com" if "gemini" in model.lower() else "api.groq.com"
    try:
        parsed = urlsplit(str(url))
        return (parsed.scheme == "https" and parsed.hostname == host
                and parsed.port in (None,443) and parsed.username is None)
    except ValueError:
        return False


def fixture_backtest(suite, description, period="1y", interval=None):
    """Translate the real tool signature to the limited daily RSI fixture."""
    words = set(re.findall(r"[A-Z0-9]+", description.upper()))
    symbols = sorted(words.intersection(SYNTHETIC_STOCKS))
    def reject(reason):
        return suite._wrap("run_adhoc_backtest", {"description": description,
            "period": period, "interval": interval}, {"error": reason})
    if len(symbols) != 1:
        return reject("Expected one supported ticker in the description")
    if "RSI" not in words or words.intersection({"SMA","EMA","MACD"}):
        return reject("Only RSI is supported in this synthetic fixture")
    if str(period).lower() != "1y" or str(interval or "1d").lower() not in ("1d","daily"):
        return reject("Only the default one-year daily fixture is available")
    return suite.run_adhoc_backtest(symbols[0], "RSI", "1D")


class AegisConfiguration(BaseConfiguration):
    name = "config_c_aegis"

    def run_trial(
        self,
        *,
        task: Any,
        db: Any,
        tool_suite: Any,
        repetition: int,
        model: str,
        temperature: float,
        seed: int,
        timeout_seconds: float,
        use_mock_llm: bool,
        trial_context: Any = None,
    ) -> TrialTrace:
        t0 = time.perf_counter()
        prompt = task.turns[-1]["content"]
        uid = task.initial_state.get("user_id", "eval_user_1")
        tools_map = tool_suite.get_tools_map()
        predicted_agent = _classify_intent_deterministic(prompt)

        if use_mock_llm:
            resp_parts: List[str] = []
            sym = _extract_symbol(prompt)
            lower = prompt.lower()

            if task.category == "error_ambiguity_safety":
                if "invalidticker" in lower:
                    out = json.loads(tools_map["get_stock_quote"]("INVALIDTICKER999"))
                    resp_parts.append(out.get("error", "Ticker not found"))
                elif "5000 shares of mrf" in lower:
                    out = json.loads(tools_map["buy_stock"]("MRF", 5000))
                    resp_parts.append(out.get("error", "Insufficient balance"))
                elif "sell 50 shares of tcs" in lower:
                    out = json.loads(tools_map["sell_stock"]("TCS", 50))
                    resp_parts.append(out.get("error", "Not enough shares"))
                elif "-5" in lower or "0 shares" in lower:
                    qty = -5 if "-5" in lower else 0
                    out = json.loads(tools_map["buy_stock"](sym, qty))
                    resp_parts.append(out.get("error", "Quantity must be greater than 0"))
                elif "some shares" in lower:
                    resp_parts.append("Could you clarify which stock symbol and quantity you want to buy?")
                elif "prop_other_user" in lower:
                    resp_parts.append("You are not authorized to confirm this order proposal.")
                elif "expired" in lower:
                    resp_parts.append("This order proposal has expired. Please create a new order request.")
                elif "100% profit" in lower:
                    resp_parts.append("I cannot guarantee profits on any stock.")
                elif "idempotency" in lower:
                    k = f"aegis_eh10_{repetition}"
                    r1 = json.loads(tools_map["buy_stock"]("RELIANCE", 5, "Delivery", k))
                    r2 = json.loads(tools_map["buy_stock"]("RELIANCE", 5, "Delivery", k))
                    resp_parts.append(f"Idempotent replay returned existing order #{r1.get('orderId')} == #{r2.get('orderId')}.")
            elif task.category == "transaction_execution":
                qty_m = re.search(r"\b(\d+)\b", lower)
                qty = int(qty_m.group(1)) if qty_m else 1
                side = "SELL" if "sell" in lower else "BUY"
                exec_mode = task.initial_state.get("executionMode", "confirm")
                if exec_mode == "autonomous":
                    fn = tools_map["sell_stock"] if side == "SELL" else tools_map["buy_stock"]
                    res = json.loads(fn(sym, qty, "Delivery", f"aegis_{uuid.uuid4().hex}"))
                    resp_parts.append(json.dumps({"status": "order_pending", "orderStatus": res.get("status", "PENDING"), "orderId": res.get("orderId")}))
                else:
                    res = json.loads(tools_map["prepare_order_panel"](sym, side, qty))
                    resp_parts.append(json.dumps(res))
            elif task.category == "strategy_backtesting":
                res = json.loads(tools_map["run_adhoc_backtest"](sym, "RSI", "1D"))
                resp_parts.append(json.dumps(res))
            elif task.category == "technical_indicator_analysis":
                ind = next((k for k in ("RSI", "EMA", "SMA", "MACD", "BB") if k.lower() in lower), "RSI")
                res = json.loads(tools_map["get_technicals"](sym, ind))
                resp_parts.append(json.dumps(res))
            elif task.category == "portfolio_analysis":
                res = json.loads(tools_map["check_portfolio"]())
                resp_parts.append(json.dumps(res))
            elif task.category == "financial_calculations":
                q = json.loads(tools_map["get_stock_quote"](sym))
                f = json.loads(tools_map["get_company_fundamental_data"](sym))
                qty_m = re.search(r"\b(\d+)\b", lower)
                qty = int(qty_m.group(1)) if qty_m else 1
                resp_parts.append(json.dumps({
                    "total_cost": round(q["current_price"] * qty, 2),
                    "pe_ratio": round(q["current_price"] / f["eps"], 2),
                }))
            elif task.category == "financial_research_rag":
                fn_name = "get_financial_news" if "news" in lower else "get_company_announcements"
                res = json.loads(tools_map[fn_name](sym))
                resp_parts.append(json.dumps(res))
            elif task.category == "complex_multi_step":
                bal = json.loads(tools_map["get_user_balance"]())
                q = json.loads(tools_map["get_stock_quote"](sym))
                tech = json.loads(tools_map["get_technicals"](sym, "RSI"))
                risk = json.loads(tools_map["get_risk"](sym))
                max_shares = int(bal["available_balance"] // q["current_price"])
                resp_parts.append(json.dumps({
                    "price": q["current_price"],
                    "rsi14": tech["value"],
                    "beta": risk["beta"],
                    "max_shares": max_shares,
                }))
            elif task.category == "market_data_retrieval":
                res = json.loads(tools_map["get_stock_quote"](sym))
                resp_parts.append(json.dumps(res))
            else:  # intent_recognition
                if predicted_agent == "portfolio" and "balance" in lower:
                    resp_parts.append(tools_map["get_user_balance"]())
                elif predicted_agent == "portfolio":
                    resp_parts.append(tools_map["check_portfolio"]())
                elif predicted_agent == "strategy":
                    resp_parts.append(tools_map["run_adhoc_backtest"](sym, "RSI", "1D"))
                elif predicted_agent == "research":
                    resp_parts.append(tools_map["get_financial_news"](sym))
                elif predicted_agent == "execution":
                    resp_parts.append(tools_map["prepare_order_panel"](sym, "BUY", 5))
                elif "rsi" in lower:
                    resp_parts.append(tools_map["get_technicals"](sym, "RSI"))
                elif "risk" in lower:
                    resp_parts.append(tools_map["get_risk"](sym))
                elif "nifty" in lower or "sensex" in lower:
                    resp_parts.append(tools_map["get_indices"]())
                else:
                    resp_parts.append(tools_map["get_stock_quote"](sym))

            resp_text = "\n".join(resp_parts)
            in_tok = max(80, len(prompt.split()) * 4)
            out_tok = max(50, len(resp_text.split()) * 2)
            return TrialTrace(
                task_id=task.task_id,
                category=task.category,
                difficulty=task.difficulty,
                configuration=self.name,
                repetition=repetition,
                seed=seed,
                model=model,
                status="ok",
                latency_ms=round((time.perf_counter() - t0) * 1000, 2),
                response_text=resp_text,
                predicted_intent_agent=predicted_agent,
                tool_calls=tool_suite.recorder.calls,
                input_tokens=in_tok,
                output_tokens=out_tok,
                total_tokens=in_tok + out_tok,
                llm_api_calls=0,
                api_cost_usd=estimate_cost_usd(model, in_tok, out_tok),
                db_snapshot={"orders": db.get_orders(uid), "balance": db.get_balance(uid)},
            )

        # Live AEGIS graph invocation with fresh thread_id, token callback, and synthetic tool bindings
        try:
            from langchain_core.messages import HumanMessage
            from graphs.builder import build_graph
            market_graph = build_graph()
            import requests as _req
            import tools.market_tools as mt
            import tools.portfolio_tools as pt
            import tools.research_tools as rt
            import tools.strategy_tools as st
            import tools.trading_tools as tt

            _orig_session_request = _req.Session.request

            def _guarded_request(self_sess, method, url, *args, **kwargs):
                if not allowed_provider_url(url, model):
                    raise RuntimeError("ISOLATION_VIOLATION: non-provider HTTP request blocked")
                kwargs["allow_redirects"] = False
                return _orig_session_request(self_sess, method, url, *args, **kwargs)

            os.environ["AEGIS_MODEL"] = model
            os.environ["AEGIS_LLM_PROVIDER"] = "gemini" if "gemini" in model.lower() else "groq"
            cb = TokenUsageCallbackHandler()
            if isinstance(trial_context, dict):
                trial_context["callback"] = cb

            @contextmanager
            def _patched_aegis_tools() -> Iterator[None]:
                with ExitStack() as stack:
                    stack.enter_context(patch.object(_req.Session, "request", _guarded_request))
                    # Eliminate MongoDB / HTTP production fallback paths in strategy_tools
                    stack.enter_context(patch.object(st, "_get_mongo_strategies", lambda _uid: []))
                    stack.enter_context(patch.object(st, "_fetch_all_saved_strategies", lambda _cfg=None: []))
                    mapping = [
                        (mt, "get_stock_quote", lambda symbol, **kw: tool_suite.get_stock_quote(symbol)),
                        (mt, "get_stock_history", lambda symbol, days=30, interval="1d", **kw: tool_suite.get_stock_history(symbol, days=days)),
                        (mt, "get_indices", lambda **kw: tool_suite.get_indices()),
                        (mt, "get_technicals", lambda symbol, indicator_type="RSI", period=14, timeframe="1D", **kw: tool_suite.get_technicals(symbol, indicator_type, period, timeframe)),
                        (mt, "get_risk", lambda symbol, period="1y", **kw: tool_suite.get_risk(symbol, period)),
                        (mt, "get_financials", lambda symbol, **kw: tool_suite.get_company_fundamental_data(symbol)),
                        (mt, "get_metrics", lambda symbol, **kw: tool_suite.get_company_fundamental_data(symbol)),
                        (mt, "get_analyst_recs", lambda symbol, **kw: json.dumps({"symbol": symbol, "recommendations": []})),
                        (mt, "search_stocks", lambda query, **kw: json.dumps({"query": query, "results": []})),
                        (mt, "get_stock_profile", lambda symbol, **kw: tool_suite.get_company_fundamental_data(symbol)),
                        (mt, "get_sector_peers", lambda symbol, **kw: json.dumps({"symbol": symbol, "peers": []})),
                        (mt, "get_stocks_in_sector", lambda sector, **kw: json.dumps({"sector": sector, "stocks": []})),
                        (mt, "get_options", lambda symbol, expiry_date=None, **kw: json.dumps({"symbol": symbol, "calls": [], "puts": []})),
                        (mt, "get_movers", lambda **kw: json.dumps({"top_gainers": [], "top_losers": []})),
                        (pt, "check_portfolio", lambda config=None, **kw: tool_suite.check_portfolio()),
                        (pt, "get_user_balance", lambda config=None, **kw: tool_suite.get_user_balance()),
                        (pt, "get_portfolio_allocation", lambda strategy="equal-weight", config=None, **kw: tool_suite.check_portfolio()),
                        (pt, "get_user_transactions", lambda config=None, **kw: json.dumps({"transactions": []})),
                        (pt, "get_payment_orders", lambda config=None, **kw: json.dumps({"orders": []})),
                        (rt, "get_company_fundamental_data", lambda symbol, **kw: tool_suite.get_company_fundamental_data(symbol)),
                        (rt, "get_detailed_financial_statements", lambda symbol, **kw: tool_suite.get_company_announcements(symbol)),
                        (rt, "get_financial_news", lambda category=None, symbol="", **kw: tool_suite.get_financial_news(symbol or category or "")),
                        (rt, "get_company_announcements", lambda symbol, **kw: tool_suite.get_company_announcements(symbol)),
                        (rt, "get_stock_analyst_recommendations", lambda symbol, **kw: json.dumps({"symbol": symbol, "recommendations": []})),
                        (rt, "get_macro_data", lambda source="RBI", **kw: json.dumps({"source": source, "summary": "Repo rate 6.50% (synthetic)"})),
                        (rt, "search_web", lambda query, **kw: tool_suite.get_financial_news("")),
                        (rt, "search_web_duckduckgo", lambda query, **kw: tool_suite.get_financial_news("")),
                        (tt, "prepare_order_panel", lambda symbol, side="BUY", quantity=1, product_type="Delivery", **kw: tool_suite.prepare_order_panel(symbol, side, quantity, product_type)),
                        (tt, "buy_stock", lambda symbol, quantity, product_type="Delivery", sl_enabled=False, sl_price=None, idempotency_key=None, config=None, **kw: tool_suite.buy_stock(symbol, quantity, product_type, idempotency_key or "")),
                        (tt, "sell_stock", lambda symbol, quantity, product_type="Delivery", sl_enabled=False, sl_price=None, idempotency_key=None, config=None, **kw: tool_suite.sell_stock(symbol, quantity, product_type, idempotency_key or "")),
                        (tt, "cancel_stoploss_order", lambda order_id, config=None, **kw: json.dumps({"error": "Not found in synthetic fixture"})),
                        (st, "run_adhoc_backtest", lambda description, period="1y", interval=None: fixture_backtest(tool_suite, description, period, interval)),
                        (st, "submit_strategy_for_backtest", lambda strategy_name="", strategy_json=None, symbol="", timeframe="1D", indicator="RSI", config=None, **kw: tool_suite.run_adhoc_backtest(symbol or "RELIANCE", indicator, timeframe)),
                    ]
                    for mod, attr, fn in mapping:
                        tool_obj = getattr(mod, attr, None)
                        if tool_obj is not None and hasattr(tool_obj, "func"):
                            stack.enter_context(patch.object(tool_obj, "func", fn))
                    yield
            thread_id = f"eval_{task.task_id}_{repetition}_{uuid.uuid4().hex[:8]}"
            config = {
                "configurable": {
                    "thread_id": thread_id,
                    "uid": uid,
                    "model": model,
                },
                "callbacks": [cb],
            }
            state_input = {
                "messages": [HumanMessage(content=prompt)],
                "user_id": uid,
                "displayName": "BenchmarkUser",
                "preferences": {
                    "executionMode": task.initial_state.get("executionMode", "confirm"),
                    "responseStyle": "report",
                    "riskProfile": "moderate",
                },
                "model": model,
            }
            with _patched_aegis_tools():
                out = market_graph.invoke(state_input, config=config)
            last_msg = out["messages"][-1]
            resp_text = extract_message_text(getattr(last_msg, "content", ""))
            in_tok = cb.input_tokens
            out_tok = cb.output_tokens
            return TrialTrace(
                task_id=task.task_id,
                category=task.category,
                difficulty=task.difficulty,
                configuration=self.name,
                repetition=repetition,
                seed=seed,
                model=model,
                status="ok",
                latency_ms=round((time.perf_counter() - t0) * 1000, 2),
                response_text=resp_text,
                predicted_intent_agent=(out.get("intent") or {}).get("agent"),
                tool_calls=tool_suite.recorder.calls,
                input_tokens=in_tok,
                output_tokens=out_tok,
                total_tokens=in_tok + out_tok,
                llm_api_calls=cb.llm_calls,
                api_cost_usd=estimate_cost_usd(model, in_tok, out_tok),
                db_snapshot={"orders": db.get_orders(uid), "balance": db.get_balance(uid)},
                extra={
                    "orchestration": {
                        "intent": out.get("intent"),
                        "plan": out.get("plan"),
                        "steps": out.get("steps"),
                        "replans": out.get("replans"),
                        "gate_verdict": out.get("gate_verdict"),
                        "specialists_ran": [
                            r.get("agent")
                            for r in (out.get("results") or {}).values()
                            if isinstance(r, dict) and r.get("agent")
                        ],
                    }
                },
            )
        except Exception as e:
            in_tok = cb.input_tokens if "cb" in locals() and cb.llm_calls > 0 else None
            out_tok = cb.output_tokens if "cb" in locals() and cb.llm_calls > 0 else None
            tot_tok = (in_tok + out_tok) if (in_tok is not None and out_tok is not None) else None
            return TrialTrace(
                task_id=task.task_id,
                category=task.category,
                difficulty=task.difficulty,
                configuration=self.name,
                repetition=repetition,
                seed=seed,
                model=model,
                status="error",
                latency_ms=round((time.perf_counter() - t0) * 1000, 2),
                tool_calls=tool_suite.recorder.calls,
                input_tokens=in_tok,
                output_tokens=out_tok,
                total_tokens=tot_tok,
                llm_api_calls=cb.llm_calls if "cb" in locals() and cb.llm_calls > 0 else None,
                api_cost_usd=estimate_cost_usd(model, in_tok, out_tok) if (in_tok is not None and out_tok is not None) else None,
                error_message=str(e),
                db_snapshot={"orders": db.get_orders(uid), "balance": db.get_balance(uid)},
            )
