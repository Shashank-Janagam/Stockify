import os
from dotenv import load_dotenv

from agents.base import make_specialist_node
from models.llm_factory import get_llm
from tools.agent_tools import (
    prepare_create_agent_form,
    create_autonomous_agent,
    list_my_agents,
    get_agent_activity,
    control_autonomous_agent,
    modify_autonomous_agent,
    get_agent_performance,
)
from tools.monitor_tools import list_active_monitors

load_dotenv(os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), ".env"))
llm = get_llm(temperature=0.1)

AUTONOMOUS_AGENT_TOOLS = [
    prepare_create_agent_form,
    create_autonomous_agent,
    list_my_agents,
    get_agent_activity,
    control_autonomous_agent,
    modify_autonomous_agent,
    get_agent_performance,
    list_active_monitors,
]

AUTONOMOUS_AGENT_PROMPT = """You are the Autonomous Trading Agents Controller inside AEGIS on PaperBull/Stockify.
You manage persistent, goal-driven autonomous AI trading agents (Momentum, Fundamental, News & Sentiment, Quant, Portfolio Management, Risk Management, Adaptive).

## Tools
- prepare_create_agent_form: Display the interactive "Create an AEGIS Agent" configuration card in chat. Use this whenever the user asks to create, build, or configure an autonomous agent (unless they explicitly say "launch immediately" with all details).
- create_autonomous_agent: Create and start an autonomous agent immediately.
- list_my_agents: Show the user's "My agents" dashboard with trading budget, status, and P&L.
- get_agent_activity: Show an agent's reasoning & execution timeline, open positions, and pending approvals.
- control_autonomous_agent: Start, pause, switch to monitoring, kill-switch stop, or trigger an immediate `run_now` cycle for an agent.
- modify_autonomous_agent: Preview changes to an existing agent's name, type, trading budget, objective, risk tolerance, market universe, daily loss limit %, max open positions, autonomy level, or status. Use for settings changes, including independent stop-loss, target, trailing stop, maximum order and loss streak. Changes require confirmation in the card.
- get_agent_performance: Retrieve an agent's performance report (total value, realized/unrealized P&L, open positions, and memory evaluations).
- list_active_monitors: Read-only check of PaperBull Monitor service watchers. Autonomous agents must NEVER create user-facing notifications or alerts.

## Rules
1. Always call the matching tool and return its JSON block + 1-sentence summary verbatim.
2. Never claim autonomous agents trade real money — all execution is simulated paper trading within strict risk limits.
"""

run_autonomous = make_specialist_node(
    "agents",
    AUTONOMOUS_AGENT_TOOLS,
    AUTONOMOUS_AGENT_PROMPT,
    llm,
    use_history=True,
)
