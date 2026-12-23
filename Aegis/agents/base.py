import json
from datetime import datetime, timezone

from langchain_core.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage
from langchain_core.tools import StructuredTool
from langgraph.errors import GraphRecursionError
from langgraph.prebuilt import create_react_agent
from pydantic import create_model

from models.agent_state import SpecialistInput
from models.schemas import Result

HISTORY_WINDOW = 10        # messages shown to agents that need conversation history
RECURSION_LIMIT = 12       # hard stop on tool loops
DEP_CHAR_LIMIT = 6000      # cap on results from earlier tasks injected into the prompt


def bind_user(tool, user_id: str):
    """Hide user_id from the model and inject it in code.
    If a tool has no user_id argument it is returned unchanged."""
    schema = getattr(tool, "args_schema", None)
    fields = getattr(schema, "model_fields", {})
    if "user_id" not in fields:
        return tool

    slim = create_model(
        f"{tool.name}_args",
        **{n: (f.annotation, f) for n, f in fields.items() if n != "user_id"},
    )

    def run(**kwargs):
        return tool.invoke({**kwargs, "user_id": user_id})

    return StructuredTool.from_function(
        func=run, name=tool.name, description=tool.description, args_schema=slim
    )


def _parse(content):
    if isinstance(content, str):
        try:
            return json.loads(content)
        except ValueError:
            return content
    return content


def _unique_key(data: dict, name: str) -> str:
    """Same tool called twice (e.g. quote for TCS and INFY) must not overwrite itself."""
    key, i = name, 2
    while key in data:
        key, i = f"{name}#{i}", i + 1
    return key


def make_specialist_node(agent_name, tools, system_prompt, llm, use_history=False):
    """Build a graph node that runs one specialist agent and returns a typed Result.
    use_history=True: agent sees recent chat (needed for portfolio trade confirmations).
    use_history=False: agent sees only its task goal (keeps read-only agents focused)."""

    def node(state: SpecialistInput):
        task = state.get("task") or {}
        task_id = task.get("id", "t0")
        goal = task.get("goal") or state.get("intent", {}).get("goal", "")
        dep = state.get("dep_results") or {}

        prefs = state.get("preferences") or {}
        exec_mode = prefs.get("executionMode", "confirm")
        resp_style = prefs.get("responseStyle", "report")
        risk_profile = prefs.get("riskProfile", "moderate")
        custom_inst = str(prefs.get("customInstructions") or "").strip()

        text = f"{system_prompt}\n\n## Current task\n{goal}"
        if state.get("intent"):
            text += ("\n\nResolved user request (preserve its explicit parameters and scope):\n"
                     + json.dumps(state["intent"], default=str, separators=(",", ":"))
                     + "\nIf the task conflicts with the user's explicit request, follow the request. "
                     "Do not infer permission for additional operations.")
        text += (
            f"\n\n## User Preferences\n"
            f"- Working Mode: {'AUTONOMOUS (execute actions directly when requested)' if exec_mode == 'autonomous' else 'ASK BEFORE TRADING (use prepare_order_panel / ask confirmation before executing trades)'}\n"
            f"- Response Style: {resp_style}\n"
            f"- Risk Profile: {risk_profile}"
            + (f"\n- Custom Instructions: {custom_inst}" if custom_inst else "")
        )
        if dep:
            text += ("\n\n## Results from earlier tasks (already fetched, do not refetch)\n"
                     + json.dumps(dep, default=str)[:DEP_CHAR_LIMIT])
        system = SystemMessage(text)

        voice = prefs.get("interactionMode") == "voice"
        available_tools = tools
        if agent_name == "trading" and voice:
            available_tools = [t for t in tools if t.name not in ("buy_stock", "sell_stock", "prepare_order_panel")]
        if agent_name == "trading":
            latest = next((str(m.content) for m in reversed(state.get("messages", []))
                           if isinstance(m, HumanMessage)), "")
            # Only the confirmed proposal path may submit a trailing order.
            if "trail" in latest.lower() or "trail" in goal.lower():
                available_tools = [t for t in available_tools if t.name not in ("buy_stock", "sell_stock", "prepare_order_panel")]
        if agent_name == "strategy":
            from graphs.strategy_read import draft_request, backtest_requested
            latest = next((m.content for m in reversed(state.get("messages") or [])
                           if isinstance(m, HumanMessage)), "")
            latest = latest if isinstance(latest, str) else ""
            if draft_request(latest):
                from tools.strategy_tools import prepare_strategy_draft
                raw = prepare_strategy_draft.invoke({"description": latest}, config={
                    "configurable": {"uid": str(state.get("user_id") or ""), "model": state.get("model")}
                })
                result = Result(task_id=task_id, agent=agent_name, ok=True,
                                data={"prepare_strategy_draft": raw})
                return {"results": {task_id: result.model_dump()}}
            if not backtest_requested(latest):
                available_tools = [t for t in tools if t.name not in (
                    "run_adhoc_backtest", "submit_strategy_for_backtest", "backtest_and_refine")]

        bound = [bind_user(t, state["user_id"]) for t in available_tools]
        from models.llm_factory import get_llm
        active_llm = get_llm(temperature=0.1, model=state.get("model")) if state.get("model") else llm
        agent = create_react_agent(
            model=active_llm, tools=bound, prompt=lambda s: [system, *s["messages"]]
        )
        history = state["messages"][-HISTORY_WINDOW:] if use_history else [HumanMessage(goal)]

        data, sources, errors, reply = {}, [], [], ""
        config = {"recursion_limit": RECURSION_LIMIT, "configurable": {"uid": str(state.get("user_id") or "")}}
        if agent_name == "trading":
            config["configurable"]["order_turn"] = next(
                (m.id for m in reversed(state.get("messages", [])) if isinstance(m, HumanMessage)), None
            )
        wants_backtest = False

        # ── Fast-path deterministic execution for saved PaperBull strategies ──
        # When the user asks to backtest a saved strategy (e.g. "backtest Bank and IT strategy"),
        # bypass the ReAct LLM so it cannot substitute its own tickers/parameters.
        if agent_name == "strategy":
            config["configurable"]["model"] = state.get("model")
            try:
                from tools.strategy_tools import (
                    find_matching_saved_strategy_name,
                    submit_strategy_for_backtest,
                )
                last_user_msg = ""
                for m in reversed(state.get("messages", [])):
                    if isinstance(m, HumanMessage) or getattr(m, "role", None) in ("user", "human") or getattr(m, "type", None) in ("human", "user"):
                        last_user_msg = str(getattr(m, "content", ""))
                        break
                combined_text = f"{last_user_msg} {goal}".lower()
                is_refine = any(kw in combined_text for kw in ("refine", "optimize", "optimise", "improve", "until profitable"))
                is_draft = any(kw in combined_text for kw in ("create ", "build ", "design ", "draft ", "edit ", "modify ", "make a strategy")) and "backtest" not in combined_text
                wants_backtest = backtest_requested(last_user_msg) and not draft_request(last_user_msg)
                matched_name = find_matching_saved_strategy_name(config, combined_text) if wants_backtest and not is_refine else None
                if matched_name:
                    print(f"[Strategy Fast-Path] Running saved strategy '{matched_name}' directly (no LLM)")
                    from tools.strategy_tools import _load_saved_strategy
                    from tools.request_period import apply_period
                    saved = _load_saved_strategy(config, matched_name)
                    spec = apply_period(saved, last_user_msg) if saved else None
                    bt_raw = submit_strategy_for_backtest.invoke(
                        {"strategy_json": json.dumps(spec)} if spec else {"strategy_name": matched_name},
                        config=config)
                    data["submit_strategy_for_backtest"] = _parse(bt_raw)
                    sources.append(f"submit_strategy_for_backtest@{datetime.now(timezone.utc).isoformat()}")
                    result = Result(
                        task_id=task_id, agent=agent_name,
                        ok=True, data=data, sources=sources, error=None,
                    )
                    return {"results": {task_id: result.model_dump()}}
            except Exception as fast_e:
                print(f"[Strategy Fast-Path Note] {fast_e}")

        # ── Fast-path deterministic direct trade execution for buy/sell requests ──
        if agent_name == "trading" and not voice:
            try:
                import re as _re
                last_user_msg = ""
                for m in reversed(state.get("messages", [])):
                    if isinstance(m, HumanMessage) or getattr(m, "role", None) in ("user", "human") or getattr(m, "type", None) in ("human", "user"):
                        last_user_msg = str(getattr(m, "content", ""))
                        break
                lower_u = last_user_msg.lower()
                syms = state.get("intent", {}).get("symbols") or []
                is_sell_all = bool(_re.search(r"\b(sell\s+all|exit\s+all|square\s*off\s+all)\b", lower_u))
                if is_sell_all and exec_mode == "autonomous" and "trail" not in lower_u and "trail" not in goal.lower():
                    from tools.portfolio_tools import check_portfolio
                    from tools.trading_tools import sell_stock
                    port_res = _parse(check_portfolio.invoke({}, config=config))
                    holdings = (port_res.get("portfolio_summary") or {}).get("holdings") or []
                    executed_list = []
                    for h in holdings:
                        h_sym = str(h.get("symbol") or "").strip().upper()
                        h_qty = int(float(h.get("quantity") or 0))
                        if not h_sym or h_qty <= 0:
                            continue
                        exec_raw = sell_stock.invoke(
                            {
                                "symbol": h_sym,
                                "quantity": h_qty,
                                "product_type": "Delivery",
                            },
                            config=config,
                        )
                        executed_list.append({
                            "action": "sell",
                            "symbol": h_sym,
                            "quantity": h_qty,
                            "result": _parse(exec_raw),
                        })
                    data["_multi_trades"] = executed_list
                    sources.append(f"sell_all@{datetime.now(timezone.utc).isoformat()}")
                    result = Result(
                        task_id=task_id, agent=agent_name,
                        ok=True, data=data, sources=sources, error=None,
                    )
                    return {"results": {task_id: result.model_dump()}}

                is_buy_sell = bool(_re.search(r"\b(buy|sell)\b", lower_u))
                is_question_or_analysis = (
                    "?" in lower_u
                    or bool(_re.search(
                        r"\b(should|why|how|when|what|which|who|if|can i|could i|would i|sold|bought|did you|did i|analy[sz]e|indicator|rsi|macd|sma|ema|bollinger|recommend|good|better|worth)\b",
                        lower_u,
                    ))
                )
                is_history_or_sl = any(k in lower_u for k in ("history", "past order", "my order", "orders", "stoploss", "stop-loss", "stop loss", "cancel", "alert", "monitor"))
                if is_buy_sell and syms and not is_history_or_sl and not is_question_or_analysis and "trail" not in lower_u and "trail" not in goal.lower():
                    from tools.trading_tools import buy_stock, sell_stock, prepare_order_panel
                    is_sell = bool(_re.search(r"\bsell\b", lower_u))
                    qty_m = _re.search(r"\b(\d+)\b", lower_u)
                    qty = int(qty_m.group(1)) if qty_m else 1
                    mode = "Intraday" if "intraday" in lower_u else "Delivery"
                    if exec_mode == "autonomous":
                        tool_fn = sell_stock if is_sell else buy_stock
                        tool_key = "sell_stock" if is_sell else "buy_stock"
                        exec_raw = tool_fn.invoke(
                            {
                                "symbol": syms[0],
                                "quantity": qty,
                                "product_type": mode,
                            },
                            config=config,
                        )
                        data[tool_key] = _parse(exec_raw)
                        data["_trade_meta"] = {"action": "sell" if is_sell else "buy", "symbol": syms[0], "quantity": qty, "mode": mode}
                        sources.append(f"{tool_key}@{datetime.now(timezone.utc).isoformat()}")
                    else:
                        panel_raw = prepare_order_panel.invoke(
                            {"symbol": syms[0], "side": "SELL" if is_sell else "BUY", "quantity": qty, "product_type": mode},
                            config=config,
                        )
                        data["prepare_order_panel"] = _parse(panel_raw)
                        sources.append(f"prepare_order_panel@{datetime.now(timezone.utc).isoformat()}")
                    result = Result(
                        task_id=task_id, agent=agent_name,
                        ok=True, data=data, sources=sources, error=None,
                    )
                    return {"results": {task_id: result.model_dump()}}
            except Exception as fast_te:
                print(f"[Trading Fast-Path Note] {fast_te}")

        try:
            out = agent.invoke({"messages": history}, config)
            new_msgs = out["messages"][len(history):]
            for m in new_msgs:
                if isinstance(m, ToolMessage):
                    if getattr(m, "status", None) == "error":
                        errors.append(f"{m.name}: {m.content}")
                    else:
                        parsed_content = _parse(m.content)
                        if isinstance(parsed_content, dict) and "error" in parsed_content:
                            errors.append(f"{m.name}: {parsed_content['error']}")
                        data[_unique_key(data, m.name)] = parsed_content
                        sources.append(f"{m.name}@{datetime.now(timezone.utc).isoformat()}")
            last = next((m for m in reversed(new_msgs) if isinstance(m, AIMessage) and m.content), None)
            reply = last.content if last else ""
        except GraphRecursionError:
            errors.append(f"{agent_name} agent hit the step limit")
        except Exception as e:
            print(f"[Specialist Agent '{agent_name}' Note] ReAct invocation: {e}")
            errors.append(str(e))

        # ── Deterministic Specialist Tool Execution Fallback ──
        # If the model does not support tool calling (e.g. Qwen on Groq) or produced no tool data
        needs_strategy_fallback = (
            agent_name == "strategy"
            and "submit_strategy_for_backtest" not in data
            and "run_adhoc_backtest" not in data
            and "prepare_strategy_draft" not in data
            and "save_strategy" not in data
            and "backtest_and_refine" not in data
            and "get_technicals" not in data
        )
        if not data or needs_strategy_fallback:
            try:
                if agent_name == "portfolio":
                    from tools.portfolio_tools import check_portfolio, get_user_balance
                    port_raw = check_portfolio.invoke({}, config=config)
                    data["check_portfolio"] = _parse(port_raw)
                    bal_raw = get_user_balance.invoke({}, config=config)
                    data["get_user_balance"] = _parse(bal_raw)
                    sources.append("portfolio_direct_fetch")
                elif agent_name == "market":
                    from tools.market_tools import get_stock_quote, get_indices
                    symbols = state.get("intent", {}).get("symbols", [])
                    if symbols:
                        for sym in symbols[:3]:
                            q_raw = get_stock_quote.invoke({"symbol": sym})
                            data[f"get_stock_quote_{sym}"] = _parse(q_raw)
                    indices_raw = get_indices.invoke({})
                    data["get_indices"] = _parse(indices_raw)
                    sources.append("market_direct_fetch")
                elif agent_name == "research":
                    from tools.research_tools import get_financial_news
                    symbols = state.get("intent", {}).get("symbols", [])
                    sym = symbols[0] if symbols else "MARKET"
                    news_raw = get_financial_news.invoke({"symbol": sym})
                    data["get_financial_news"] = _parse(news_raw)
                    sources.append("research_direct_fetch")
                elif agent_name == "trading":
                    from tools.trading_tools import get_user_orders
                    hist_raw = get_user_orders.invoke({}, config=config)
                    data["get_user_orders"] = _parse(hist_raw)
                    sources.append("trading_direct_fetch")
                elif agent_name == "strategy" and wants_backtest:
                    from tools.strategy_tools import (
                        find_matching_saved_strategy_name,
                        submit_strategy_for_backtest,
                    )
                    last_user_msg = ""
                    for m in reversed(state.get("messages", [])):
                        if isinstance(m, HumanMessage) or getattr(m, "role", None) in ("user", "human") or getattr(m, "type", None) in ("human", "user"):
                            last_user_msg = str(getattr(m, "content", ""))
                            break
                    matched_name = (
                        find_matching_saved_strategy_name(config, goal)
                        or find_matching_saved_strategy_name(config, last_user_msg)
                    )
                    if matched_name:
                        print(f"[Direct Specialist Fallback] strategy -> running submit_strategy_for_backtest(strategy_name='{matched_name}')")
                        bt_raw = submit_strategy_for_backtest.invoke({"strategy_name": matched_name}, config=config)
                        data["submit_strategy_for_backtest"] = _parse(bt_raw)
                        sources.append("strategy_direct_fetch")
            except Exception as direct_e:
                print(f"[Direct Specialist Fallback Error] {direct_e}")

        if reply:
            data["agent_reply"] = reply

        result = Result(
            task_id=task_id, agent=agent_name,
            ok=bool(data) and not errors,
            data=data, sources=sources, error="; ".join(errors) or None,
        )
        return {"results": {task_id: result.model_dump()}}

    node.__name__ = f"run_{agent_name}"
    return node
