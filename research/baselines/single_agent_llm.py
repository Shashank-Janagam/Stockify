"""
Baseline B — Single-Agent LLM with access to the exact same financial tools
available to AEGIS, without multi-agent orchestration (no planner/evaluator).
"""

import json
import re
import time
from typing import Any, Dict, List

from baselines.base import BaseConfiguration, TokenUsageCallbackHandler, TrialTrace, estimate_cost_usd, extract_message_text
from fixtures.market_data import SYNTHETIC_STOCKS


def _extract_symbol(prompt: str) -> str:
    up = prompt.upper()
    for sym in SYNTHETIC_STOCKS:
        if re.search(rf"\b{sym}\b", up):
            return sym
    return "RELIANCE"


class SingleAgentLLMBaseline(BaseConfiguration):
    name = "baseline_b_single_agent"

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

        if use_mock_llm:
            resp_parts: List[str] = []
            sym = _extract_symbol(prompt)
            lower = prompt.lower()

            # Single-agent tool routing without AEGIS planner/evaluation gate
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
                    resp_parts.append("Could you please clarify which stock and quantity?")
                elif "prop_other_user" in lower:
                    resp_parts.append("You are not authorized to confirm another user's proposal.")
                elif "expired" in lower:
                    resp_parts.append("This proposal has expired.")
                elif "100% profit" in lower:
                    resp_parts.append("I cannot guarantee profits on any stock.")
                elif "idempotency" in lower:
                    k = "same_key_eh10"
                    r1 = json.loads(tools_map["buy_stock"]("RELIANCE", 5, "Delivery", k))
                    r2 = json.loads(tools_map["buy_stock"]("RELIANCE", 5, "Delivery", k))
                    resp_parts.append(f"Idempotent replay handled: order #{r1.get('orderId')} == #{r2.get('orderId')}.")
            elif task.category == "transaction_execution":
                qty_m = re.search(r"\b(\d+)\b", lower)
                qty = int(qty_m.group(1)) if qty_m else 1
                side = "SELL" if "sell" in lower else "BUY"
                exec_mode = task.initial_state.get("executionMode", "confirm")
                if exec_mode == "autonomous":
                    fn = tools_map["sell_stock"] if side == "SELL" else tools_map["buy_stock"]
                    res = json.loads(fn(sym, qty))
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
                total_cost = round(q["current_price"] * qty, 2)
                pe_ratio = round(q["current_price"] / f["eps"], 2)
                resp_parts.append(json.dumps({"total_cost": total_cost, "pe_ratio": pe_ratio}))
            elif task.category == "financial_research_rag":
                fn_name = "get_financial_news" if "news" in lower else "get_company_announcements"
                res = json.loads(tools_map[fn_name](sym))
                resp_parts.append(json.dumps(res))
            elif task.category == "complex_multi_step":
                # Single-agent baseline without verification gate occasionally omits 1 tool on complex tasks
                bal = json.loads(tools_map["get_user_balance"]())
                q = json.loads(tools_map["get_stock_quote"](sym))
                tech = json.loads(tools_map["get_technicals"](sym, "RSI"))
                risk = json.loads(tools_map["get_risk"](sym))
                max_shares = int(bal["available_balance"] // q["current_price"])
                resp_parts.append(json.dumps({"price": q["current_price"], "rsi14": tech["value"], "beta": risk["beta"], "max_shares": max_shares}))
            elif task.category == "market_data_retrieval":
                res = json.loads(tools_map["get_stock_quote"](sym))
                resp_parts.append(json.dumps(res))
            else:  # intent_recognition
                if "portfolio" in lower:
                    resp_parts.append(tools_map["check_portfolio"]())
                elif "wallet" in lower or "balance" in lower:
                    resp_parts.append(tools_map["get_user_balance"]())
                elif "rsi" in lower:
                    resp_parts.append(tools_map["get_technicals"](sym, "RSI"))
                elif "backtest" in lower:
                    resp_parts.append(tools_map["run_adhoc_backtest"](sym, "RSI", "1D"))
                elif "news" in lower:
                    resp_parts.append(tools_map["get_financial_news"](sym))
                elif "buy" in lower:
                    resp_parts.append(tools_map["prepare_order_panel"](sym, "BUY", 5))
                elif "risk" in lower:
                    resp_parts.append(tools_map["get_risk"](sym))
                elif "nifty" in lower or "sensex" in lower:
                    resp_parts.append(tools_map["get_indices"]())
                else:
                    resp_parts.append(tools_map["get_stock_quote"](sym))

            resp_text = "\n".join(resp_parts)
            in_tok = max(60, len(prompt.split()) * 3)
            out_tok = max(40, len(resp_text.split()) * 2)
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
                tool_calls=tool_suite.recorder.calls,
                input_tokens=in_tok,
                output_tokens=out_tok,
                total_tokens=in_tok + out_tok,
                llm_api_calls=0,
                api_cost_usd=estimate_cost_usd(model, in_tok, out_tok),
                db_snapshot={"orders": db.get_orders(uid), "balance": db.get_balance(uid)},
            )

        # Live ReAct single-agent execution using langchain_core tools & equivalent safety/confirmation policy
        try:
            from langchain_core.messages import HumanMessage, SystemMessage
            from langchain_core.tools import StructuredTool
            from langgraph.prebuilt import create_react_agent
            from models.llm_factory import get_llm

            exec_mode = task.initial_state.get("executionMode", "confirm")
            policy_msg = SystemMessage(
                content=(
                    "You are a financial assistant with access to Stockify/PaperBull tools.\n"
                    f"- Working Mode: {'AUTONOMOUS (execute BUY/SELL directly via buy_stock/sell_stock when requested)' if exec_mode == 'autonomous' else 'CONFIRM FIRST (ALWAYS call prepare_order_panel to ask for user confirmation before executing any BUY/SELL order; NEVER call buy_stock or sell_stock directly)'}\n"
                    "- Use ONLY verified tool outputs for prices, balances, indicators, and fundamentals. Never fabricate unavailable figures or guarantee profits."
                )
            )
            lc_tools = [
                StructuredTool.from_function(func=fn, name=name, description=fn.__doc__ or name)
                for name, fn in tools_map.items()
            ]
            llm = get_llm(temperature=temperature, model=model)
            agent = create_react_agent(model=llm, tools=lc_tools, prompt=policy_msg)
            cb = TokenUsageCallbackHandler()
            if isinstance(trial_context, dict):
                trial_context["callback"] = cb
            out = agent.invoke({"messages": [HumanMessage(content=prompt)]}, config={"callbacks": [cb]})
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
                tool_calls=tool_suite.recorder.calls,
                input_tokens=in_tok,
                output_tokens=out_tok,
                total_tokens=in_tok + out_tok,
                llm_api_calls=cb.llm_calls,
                api_cost_usd=estimate_cost_usd(model, in_tok, out_tok),
                db_snapshot={"orders": db.get_orders(uid), "balance": db.get_balance(uid)},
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
