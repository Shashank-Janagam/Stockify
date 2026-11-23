import os
import sys
import logging

# Ensure the Aegis root is in path so we can import models.*
sys.path.append(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from langchain_core.messages import SystemMessage, HumanMessage
from models.llm_factory import get_llm
from models.schemas import Intent, Plan, Task

log = logging.getLogger(__name__)

PLANNER_PROMPT = """You are the Planner for Aegis, an AI trading assistant on the Stockify/PaperBull platform.
Your job is to break down a user intent into a step-by-step execution plan using specialist agents.

Available Agents to assign tasks to:
- portfolio: Check holdings, cash balance, total investment, day change, unrealized/realized P&L, portfolio allocation, wallet transactions, deposits, and payment orders.
- trading: Execute buy/sell orders, fetch order history, past transactions, and manage stop-loss orders.
- market: Fetch stock quotes, history, indices, company profiles, technicals, and financials.
- research: Gather news, corporate announcements, analyst recommendations, and macro data.
- strategy: Backtest and refine algorithmic trading strategies.
- algo: Manage active automated bot sessions, and retrieve or delete saved user strategies.

Rules:
1. Create a logical sequence of tasks to gather the required data.
2. For performance/day/work reviews ("how is my work today", "how did I do today", "my progress", "portfolio summary"):
   - Assign a task to 'portfolio' with goal: "Retrieve current portfolio live stats, cash balance, current holdings, and today's P&L / day change."
   - If the user specifically asks about trades or orders placed today, also assign a task to 'trading' with goal: "Fetch today's executed orders and transaction history."
3. For fund, deposit, or transaction inquiries ("funds not showing", "check deposit status", "transactions", "bank transfer", "wallet logs"):
   - Assign a task to 'portfolio' with goal: "Inspect user's current cash balance, wallet transactions (get_user_transactions), and online payment orders (get_payment_orders) to determine fund and deposit status."
4. For stock monitoring, price alerts, or portfolio protection ("monitor my holdings for a 5% drop", "alert me if TCS drops below 3500", "watch Bank Nifty", "delete alert"):
   - For holdings / portfolio / watchlist bulk monitoring: assign a task to 'portfolio' with goal: "Activate bulk monitoring for the specified basket using create_bulk_monitor."
   - For single stock or index alerts: assign a task to 'trading' (or 'portfolio') with goal: "Set up real-time price or indicator watcher using create_stock_alert or create_bulk_monitor."
   - For listing or deleting alerts: assign a task to 'portfolio' or 'trading' with goal: "List or delete active monitors using list_active_monitors or delete_monitor."
5. For casual conversation, greetings, or general platform inquiries ("hi", "hello", "who are you", "what model are you", "what can you do"):
   - Assign a task to 'market' with goal: "Fetch current major Indian market indices (NIFTY 50, SENSEX) to ground the response with live market intelligence."
6. Each task MUST have a unique `id` (e.g., "t1", "t2").
7. Use `depends_on` if a task requires the output of a previous task (e.g., "t2" depends on "t1"). Many tasks can run in parallel (no dependencies).
8. The `goal` should be a clear, specific directive for the assigned agent (e.g., "Fetch latest news for RELIANCE").
9. Write a `done_when` checklist (list of strings) of facts that must be acquired to fully answer the user.

Input: A JSON representation of the parsed user Intent.
Output: A structured Plan object containing the tasks.
"""

def generate_plan(intent: Intent, model: str = None) -> Plan:
    """
    Generates an execution plan of tasks based on the parsed Intent using the selected model.
    Strictly uses the selected model with zero rerouting to alternate models.
    """
    system_msg = SystemMessage(content=PLANNER_PROMPT)
    intent_msg = HumanMessage(content=f"User Intent:\n{intent.model_dump_json(indent=2)}")
    
    try:
        llm = get_llm(temperature=0.0, model=model)
        structured_llm = llm.with_structured_output(Plan)
        return structured_llm.invoke([system_msg, intent_msg])
    except Exception as e:
        log.warning(f"[generate_plan] Structured plan generator error ({e}), creating direct plan.")
        target_agent = intent.agent if intent.agent in ("portfolio", "market", "research", "strategy", "algo", "trading") else "market"
        goal_str = intent.goal or ("Fetch current major Indian market indices (NIFTY 50, SENSEX) for market context." if target_agent == "market" else "Retrieve relevant data for user request.")
        return Plan(
            tasks=[Task(id="t1", agent=target_agent, goal=goal_str, depends_on=[])],
            done_when=["Data collected"]
        )

if __name__ == "__main__":
    # Quick local test
    test_intent = Intent(
        agent="general", 
        goal="Find the current price of Reliance and any recent news about it.",
        symbols=["RELIANCE"]
    )
    plan = generate_plan(test_intent)
    print("Generated Plan:")
    print(plan.model_dump_json(indent=2))
