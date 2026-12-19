from langgraph.constants import Send
from models.agent_state import AgentState
from parsers.planner import generate_plan
from models.schemas import Intent

def adaptive_planner(state: AgentState):
    return planner(state, adaptive=True)


def planner(state: AgentState, *, adaptive=False):
    intent_obj = state.get("intent", {})
    model = state.get("model")
    plan_obj = generate_plan(Intent(**intent_obj), model=model, adaptive=adaptive)
    return {"plan": [t.model_dump() for t in plan_obj.tasks], "done_when": plan_obj.done_when}

def route_after_planner(state: AgentState):
    plan = state.get("plan", [])
    if not plan:
        return "evaluate"
    sends = []
    for task in plan:
        agent = task["agent"]
        sends.append(Send(agent, {
            "user_id": state.get("user_id"),
            "preferences": state.get("preferences") or {},
            "messages": state.get("messages", []),
            "intent": state.get("intent"),
            "task": task,
            "model": state.get("model"),   # pass selected model to all specialists
        }))
    return sends

def _last_user_text(state: AgentState) -> str:
    for m in reversed(state.get("messages", [])):
        if getattr(m, "role", None) in ("user", "human") or getattr(m, "type", None) in ("human", "user"):
            return str(getattr(m, "content", "")).lower()
    return ""


def evaluate(state: AgentState):
    steps = state.get("steps", 0) + 1
    replans = state.get("replans", 0)
    results = state.get("results") or {}
    intent = state.get("intent") or {}
    symbols = intent.get("symbols") or []
    last_u = _last_user_text(state)

    agents_ran = set()
    tool_keys = set()
    error_notes = []
    for res in results.values():
        if not isinstance(res, dict):
            continue
        agent = res.get("agent")
        if agent:
            agents_ran.add(agent)
        if res.get("error"):
            error_notes.append(f"{agent or 'agent'}: {res['error']}")
        data = res.get("data") or {}
        if isinstance(data, dict):
            for k in data.keys():
                tool_keys.add(k.split("#")[0])

    follow_up_tasks = []
    missing_notes = []

    if replans < 1:
        sym_hint = ", ".join(symbols) if symbols else "the requested stock"

        # Verify technical indicators were actually fetched when requested
        wants_indicators = any(
            kw in last_u
            for kw in ("indicator", "rsi", "macd", "sma", "ema", "bollinger", "technical")
        )
        if wants_indicators and "get_technicals" not in tool_keys:
            missing_notes.append("Technical indicators (get_technicals) were not fetched yet.")
            follow_up_tasks.append({
                "id": f"verify_t{steps}_tech",
                "agent": "market",
                "goal": f"Fetch technical indicators using get_technicals (RSI, MACD, EMA, SMA, BB) and risk metrics (get_risk) for {sym_hint}.",
                "depends_on": [],
            })

        # Verify autonomous agents & algo sessions were checked for "why did you sell/buy" queries
        is_trade_diagnostic = any(
            kw in last_u
            for kw in ("why did you", "who sold", "who bought", "why was", "why sold", "why bought", "why did it sell", "why did it buy")
        )
        if is_trade_diagnostic:
            if "agents" not in agents_ran:
                missing_notes.append("Autonomous agent activity logs were not checked.")
                follow_up_tasks.append({
                    "id": f"verify_t{steps}_agents",
                    "agent": "agents",
                    "goal": f"List user's autonomous agents (list_my_agents) and inspect their activity logs (get_agent_activity) to determine whether an autonomous agent traded {sym_hint} and why.",
                    "depends_on": [],
                })
            if "algo" not in agents_ran:
                missing_notes.append("Active algorithmic trading sessions were not checked.")
                follow_up_tasks.append({
                    "id": f"verify_t{steps}_algo",
                    "agent": "algo",
                    "goal": f"Check active algo sessions (get_active_algo_sessions) and saved strategies (get_saved_strategies) to see if an algo bot traded {sym_hint}.",
                    "depends_on": [],
                })

    gate_verdict = {
        "verified": len(follow_up_tasks) == 0 and len(error_notes) == 0,
        "missing": missing_notes,
        "errors": error_notes,
        "follow_up_tasks": follow_up_tasks,
    }
    updates = {"steps": steps, "gate_verdict": gate_verdict}
    if follow_up_tasks:
        updates["replans"] = replans + 1
    return updates


def route_after_eval(state: AgentState):
    follow_up = (state.get("gate_verdict") or {}).get("follow_up_tasks") or []
    if follow_up:
        return [
            Send(task["agent"], {
                "user_id": state.get("user_id"),
                "preferences": state.get("preferences") or {},
                "messages": state.get("messages", []),
                "intent": state.get("intent"),
                "task": task,
                "model": state.get("model"),
            })
            for task in follow_up
        ]
    return "respond"
