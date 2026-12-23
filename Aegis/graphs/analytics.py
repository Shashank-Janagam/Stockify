"""Adaptive-only account reads. No model-selected tools or write capabilities."""
import json
import logging
import os
import re
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone, timedelta

from langchain_core.messages import AIMessage, HumanMessage, SystemMessage
from langchain_core.runnables import RunnableConfig
from pydantic import BaseModel, Field

from models.agent_state import new_turn_reset
from models.llm_factory import get_llm
from tools import portfolio_tools
from graphs.account_display import render
from tools.read_sql import compile_query, execute, SCHEMA, LIMIT

POOL = ThreadPoolExecutor(max_workers=6, thread_name_prefix="analytics")
DIRECT = {"balance": "get_user_balance", "wallet balance": "get_user_balance",
          "portfolio": "check_portfolio", "holdings": "check_portfolio",
          "transactions": "get_user_transactions", "transaction history": "get_user_transactions"}
DOMAIN = re.compile(r"\b(portfolio|positions?|holdings?|wallet|balances?|transactions?|orders?|trades?|trading|pnl|p&l|profits?|losses|deposits|withdrawals)\b")
ACTION = re.compile(r"\b(buy|sell|place|submit|cancel|execute|confirm|transfer|deposit|withdraw|send|exit|close|pay|add|remove|change|update|delete|create|set|start|stop|deploy|alert|monitor|strategy|backtest|rebalance|agent|agents|recommend|should|forecast|news|live|current price)\b")


class Batch(BaseModel):
    queries: list[str] = Field(max_length=3, description="Independent SQL reads, empty if unsupported")


PROMPT = f"""Translate only self-contained personal account analytics to PostgreSQL.
Return empty for actions, advice, missing context, live prices, or anything not fully answerable.
One to three independent single-table SELECTs. Each view already contains only this user's data.
No joins, table aliases, subqueries, casts, stars except COUNT(*), or user filters.
Use explicit columns, unique AS labels for calculations, WHERE, GROUP BY expressions,
HAVING, ORDER BY, LIMIT <={LIMIT}. Allowed: + - * / comparisons AND OR SUM AVG MIN MAX
COUNT ABS CURRENT_DATE date_trunc(day/week/month/quarter/year). Use ISO date literals.
Use descriptive snake_case labels with inr for money, count for counts and percent for percentages.
Return empty for peer comparisons. Never substitute personal data for missing peer metrics.
Holdings are OPEN positions with remaining_quantity > 0. Cost uses entry_price.
Trades are fills (BUY/SELL), orders are requests. Currency INR.
Stock symbols in trades/positions/orders use uppercase NSE tickers with the '.NS' suffix (e.g. 'TCS.NS', 'RELIANCE.NS', 'HDFCBANK.NS', 'INFY.NS', 'BPCL.NS', 'CIPLA.NS').
Realized profit/loss is stored in trades.realized_pnl (populated on SELL fills). For total profit earned from a stock, use SELECT SUM(realized_pnl) AS total_realized_pnl_inr FROM trades WHERE symbol = 'TICKER.NS'. Schema:\n""" + "\n".join(
    f"{table}: {fields}" for table, fields in SCHEMA.items())


def selection(state):
    messages = state.get("messages") or []
    if (not os.getenv("AEGIS_READ_DSN") or not state.get("user_id") or state.get("pending_action")
            or not messages or not isinstance(messages[-1], HumanMessage)):
        return None
    raw = messages[-1].content
    if not isinstance(raw, str) or not 1 <= len(raw) <= 800:
        return None
    text = " ".join(raw.lower().split()).rstrip("?.!")
    if ACTION.search(text) or not DOMAIN.search(text):
        return None
    simple = re.sub(r"^(?:please )?(?:show(?: me)? |get |fetch |what is |what's )?", "", text)
    parts = [re.sub(r"^(my |the )", "", p) for p in re.split(r" and |, ", simple)]
    if len(parts) <= 3 and all(p in DIRECT for p in parts):
        return list(dict.fromkeys(DIRECT[p] for p in parts))
    return "sql"


def read_tool(name, uid):
    tool = getattr(portfolio_tools, name)
    data = json.loads(tool.invoke({}, config={"configurable": {"uid": uid}}))
    if data is None or isinstance(data, dict) and ("error" in data or any(
            isinstance(v, dict) and "error" in v for v in data.values())):
        raise ValueError("Tool failure")
    return data


def account_read(state, config: RunnableConfig):
    uid = config["configurable"].get("uid")
    choice = selection(state)
    if not uid or uid != state.get("user_id") or not choice:
        raise ValueError("Missing account context")
    try:
        if choice == "sql":
            today = datetime.now(timezone(timedelta(hours=5, minutes=30))).date()
            model = get_llm(temperature=0, model=state.get("model")).with_structured_output(Batch)
            batch = model.invoke([SystemMessage(content=PROMPT + f"\nToday IST {today}"), state["messages"][-1]])
            if not batch.queries:
                return {}
            compiled = [compile_query(q) for q in dict.fromkeys(batch.queries)]
            jobs = [(execute, uid, query) for query in compiled]
        else:
            jobs = [(read_tool, name, uid) for name in choice]
        if len(jobs) == 1:
            fn, *args = jobs[0]
            results = [fn(*args)]
        else:
            futures = [POOL.submit(fn, *args) for fn, *args in jobs]
            results = [future.result(timeout=12) for future in futures]
        content = "\n\n".join(map(render, results))
        if not content or len(content) > 24000:
            raise ValueError("Result size")
    except Exception as exc:
        logging.getLogger(__name__).warning("Account read failed (%s: %s)", type(exc).__name__, str(exc)[:120])
        content = "Account data unavailable. Please retry or narrow the date range."
    return {**new_turn_reset(), "intent": {"agent": "portfolio"}, "messages": [AIMessage(content=content)]}


def after_read(state):
    return "done" if isinstance(state["messages"][-1], AIMessage) else "fallback"
