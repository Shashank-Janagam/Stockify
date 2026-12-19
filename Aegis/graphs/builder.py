from langgraph.checkpoint.memory import MemorySaver
from langgraph.graph import END, START, StateGraph

from agents.marketAgent import run_market
from agents.portfolioAgent import run_portfolio
from agents.researchAgent import run_research
from agents.strategyAgent import run_strategy
from agents.algoAgent import run_algo
from agents.tradingAgent import run_trading
from agents.autonomousAgent import run_autonomous

from execution.nodes import discard, execute, no_pending, propose
from graphs.nodes import clarify, parse_intent, respond, respond_adaptive, route_intent
from graphs.planner import adaptive_planner, evaluate, planner, route_after_eval, route_after_planner
from models.agent_state import AgentState

SPECIALISTS = {
    "portfolio": run_portfolio,
    "market": run_market,
    "research": run_research,
    "strategy": run_strategy,
    "algo": run_algo,
    "trading": run_trading,
    "agents": run_autonomous,
}
TERMINAL = ("clarify", "respond", "propose", "execute", "discard", "no_pending")


def build_graph(checkpointer=None, *, adaptive=False):
    g = StateGraph(AgentState)
    g.add_node("parse_intent", parse_intent)
    g.add_node("clarify", clarify)
    g.add_node("planner", adaptive_planner if adaptive else planner)
    g.add_node("evaluate", evaluate)
    g.add_node("respond", respond_adaptive if adaptive else respond)
    g.add_node("propose", propose)
    g.add_node("execute", execute)
    g.add_node("discard", discard)
    g.add_node("no_pending", no_pending)
    for name, fn in SPECIALISTS.items():
        g.add_node(name, fn)

    if adaptive:
        from graphs.adaptive_router import casual_reply, direct_read, route_entry
        g.add_node("direct_read", direct_read)
        g.add_node("casual_reply", casual_reply)
        from graphs.analytics import account_read, after_read
        from execution.queued_orders import queued_order
        from graphs.strategy_read import studio_read
        g.add_node("studio_read", studio_read)
        g.add_edge("studio_read", END)
        g.add_node("queued_order", queued_order)
        g.add_edge("queued_order", END)

        g.add_node("account_read", account_read)
        g.add_conditional_edges(START, route_entry, {n: n for n in (
            "direct_read", "casual_reply", "parse_intent", "account_read", "queued_order", "studio_read")})
        g.add_conditional_edges("account_read", after_read, {"done": END, "fallback": "parse_intent"})
        g.add_edge("direct_read", END)
        g.add_edge("casual_reply", END)
    else:
        g.add_edge(START, "parse_intent")
    g.add_conditional_edges(
        "parse_intent", route_intent,
        {n: n for n in ("clarify", "planner", "respond", "propose", "execute", "discard", "no_pending")},
    )
    g.add_conditional_edges("planner", route_after_planner)
    for name in SPECIALISTS:
        g.add_edge(name, "evaluate")
    g.add_conditional_edges("evaluate", route_after_eval)
    for n in TERMINAL:
        g.add_edge(n, END)
    return g.compile(checkpointer=checkpointer or MemorySaver())
