import os
import json
import requests
from typing import Optional
from langchain_core.tools import tool
from langchain_core.runnables.config import RunnableConfig

NODE_BACKEND_URL = os.getenv("STOCKIFY_API_URL", "http://127.0.0.1:4000")


def _headers(uid: str) -> dict:
    return {
        "x-user-uid": uid,
        "x-bypass-auth": "true",
        "Content-Type": "application/json",
    }


def _uid(config: RunnableConfig) -> Optional[str]:
    return config.get("configurable", {}).get("uid") if config else None


def _resolve_agent_id(uid: str, agent_id_or_name: str) -> Optional[dict]:
    """Find an agent by ID or case-insensitive name match."""
    res = requests.get(f"{NODE_BACKEND_URL}/api/agents", headers=_headers(uid), timeout=10)
    if res.status_code != 200:
        return None
    agents = res.json().get("agents", [])
    target = str(agent_id_or_name or "").strip().lower()
    for a in agents:
        if a.get("id", "").lower() == target or a.get("name", "").strip().lower() == target:
            return a
    for a in agents:
        if target and target in a.get("name", "").strip().lower():
            return a
    return None


@tool
def prepare_create_agent_form(
    name: str = "Nifty Alpha",
    agent_type: str = "adaptive",
    virtual_capital: float = 100000,
    objective: str = "Capital growth within approved risk limits",
    risk_tolerance: str = "moderate",
    market_universe: str = "NIFTY 50",
    daily_loss_limit_pct: float = 2.0,
    max_open_positions: int = 5,
    autonomy_level: str = "autonomous",
) -> str:
    """
    Show the interactive Create an AEGIS Agent configuration card in chat.
    Use this when the user asks to create, configure, or set up a new autonomous agent without asking to skip the form.
    """
    payload = {
        "status": "agent_create_form",
        "defaults": {
            "name": name,
            "agentType": agent_type,
            "virtualCapital": virtual_capital,
            "objective": objective,
            "riskTolerance": risk_tolerance,
            "marketUniverse": market_universe,
            "dailyLossLimitPct": daily_loss_limit_pct,
            "maxOpenPositions": max_open_positions,
            "autonomyLevel": autonomy_level,
        },
    }
    return f"```json\n{json.dumps(payload, indent=2)}\n```\n\nConfigure your autonomous **{name}** agent below and launch it when ready."


@tool
def create_autonomous_agent(
    name: str,
    agent_type: str = "adaptive",
    virtual_capital: float = 100000,
    objective: str = "Capital growth within approved risk limits",
    risk_tolerance: str = "moderate",
    market_universe: str = "NIFTY 50",
    daily_loss_limit_pct: float = 2.0,
    max_open_positions: int = 5,
    autonomy_level: str = "autonomous",
    config: RunnableConfig = None,
) -> str:
    """
    Immediately create and start an autonomous trading agent in the backend.
    Use when the user explicitly confirms creation or provides full specs to launch right away.
    """
    uid = _uid(config)
    if not uid:
        return json.dumps({"error": "User UID not found."})
    try:
        res = requests.post(
            f"{NODE_BACKEND_URL}/api/agents",
            json={
                "name": name,
                "agentType": agent_type,
                "virtualCapital": virtual_capital,
                "objective": objective,
                "riskTolerance": risk_tolerance,
                "marketUniverse": market_universe,
                "dailyLossLimitPct": daily_loss_limit_pct,
                "maxOpenPositions": max_open_positions,
                "autonomyLevel": autonomy_level,
                "status": "running",
            },
            headers=_headers(uid),
            timeout=10,
        )
        data = res.json()
        if res.status_code not in (200, 201) or not data.get("success"):
            return json.dumps({"error": data.get("message", res.text)})
        # Return full agent list so dashboard updates cleanly
        list_res = requests.get(f"{NODE_BACKEND_URL}/api/agents", headers=_headers(uid), timeout=10)
        agents = list_res.json().get("agents", [data["agent"]]) if list_res.status_code == 200 else [data["agent"]]
        payload = {"status": "agent_list", "agents": agents, "highlightedId": data["agent"]["id"]}
        return (
            f"```json\n{json.dumps(payload, indent=2, default=str)}\n```\n\n"
            f"Created and started autonomous **{name}** ({agent_type.replace('_', ' ')}) with ₹{virtual_capital:,.0f} virtual capital."
        )
    except Exception as e:
        return json.dumps({"error": str(e)})


@tool
def list_my_agents(config: RunnableConfig = None) -> str:
    """
    List all autonomous trading agents belonging to the user with their virtual capital, status, and P&L.
    """
    uid = _uid(config)
    if not uid:
        return json.dumps({"error": "User UID not found."})
    try:
        res = requests.get(f"{NODE_BACKEND_URL}/api/agents", headers=_headers(uid), timeout=10)
        if res.status_code != 200:
            return json.dumps({"error": res.text})
        agents = res.json().get("agents", [])
        payload = {"status": "agent_list", "agents": agents}
        if not agents:
            msg = "You don't have any autonomous agents yet — ask me to create one anytime."
        else:
            running = sum(1 for a in agents if a.get("status") == "running")
            msg = f"You have {len(agents)} autonomous agent(s) ({running} currently running)."
        return f"```json\n{json.dumps(payload, indent=2, default=str)}\n```\n\n{msg}"
    except Exception as e:
        return json.dumps({"error": str(e)})


@tool
def get_agent_activity(agent_name_or_id: str, config: RunnableConfig = None) -> str:
    """
    Fetch the reasoning & execution activity timeline, open positions, and pending approvals for a specific autonomous agent.
    """
    uid = _uid(config)
    if not uid:
        return json.dumps({"error": "User UID not found."})
    try:
        agent = _resolve_agent_id(uid, agent_name_or_id)
        if not agent:
            return json.dumps({"error": f"Could not find an agent matching '{agent_name_or_id}'."})
        res = requests.get(f"{NODE_BACKEND_URL}/api/agents/{agent['id']}", headers=_headers(uid), timeout=10)
        if res.status_code != 200:
            return json.dumps({"error": res.text})
        data = res.json()
        payload = {
            "status": "agent_activity",
            "agent": data.get("agent", agent),
            "activity": data.get("activity", []),
            "approvals": data.get("approvals", []),
        }
        return (
            f"```json\n{json.dumps(payload, indent=2, default=str)}\n```\n\n"
            f"Showing activity log and current state for **{agent['name']}** ({agent['status']})."
        )
    except Exception as e:
        return json.dumps({"error": str(e)})


@tool
def control_autonomous_agent(
    agent_name_or_id: str,
    action: str,
    config: RunnableConfig = None,
) -> str:
    """
    Control an autonomous agent:
    - action='start' / 'running': resume or start the agent
    - action='pause' / 'paused': pause the agent
    - action='monitor' / 'monitoring': switch to monitoring-only mode
    - action='stop' / 'kill': activate kill switch (stops execution and cancels pending approvals)
    - action='run_now': trigger an immediate Perception->Reasoning->Planning->Validation->Execution->Evaluation cycle
    """
    uid = _uid(config)
    if not uid:
        return json.dumps({"error": "User UID not found."})
    try:
        agent = _resolve_agent_id(uid, agent_name_or_id)
        if not agent:
            return json.dumps({"error": f"Could not find an agent matching '{agent_name_or_id}'."})

        act = str(action).strip().lower()
        if act in ("run", "run_now", "cycle", "execute_cycle"):
            res = requests.post(
                f"{NODE_BACKEND_URL}/api/agents/{agent['id']}/run",
                headers=_headers(uid),
                timeout=45,
            )
            if res.status_code != 200:
                return json.dumps({"error": res.text})
            detail_res = requests.get(f"{NODE_BACKEND_URL}/api/agents/{agent['id']}", headers=_headers(uid), timeout=10)
            detail = detail_res.json() if detail_res.status_code == 200 else {}
            payload = {
                "status": "agent_activity",
                "agent": detail.get("agent", agent),
                "activity": detail.get("activity", []),
                "approvals": detail.get("approvals", []),
            }
            return (
                f"```json\n{json.dumps(payload, indent=2, default=str)}\n```\n\n"
                f"Completed an autonomous cycle for **{agent['name']}**."
            )

        status_map = {
            "start": "running",
            "resume": "running",
            "running": "running",
            "pause": "paused",
            "paused": "paused",
            "monitor": "monitoring",
            "monitoring": "monitoring",
            "stop": "stopped",
            "kill": "stopped",
            "stopped": "stopped",
        }
        next_status = status_map.get(act)
        if not next_status:
            return json.dumps({"error": f"Unknown action '{action}'."})

        res = requests.patch(
            f"{NODE_BACKEND_URL}/api/agents/{agent['id']}/status",
            json={"status": next_status},
            headers=_headers(uid),
            timeout=10,
        )
        if res.status_code != 200:
            return json.dumps({"error": res.text})

        list_res = requests.get(f"{NODE_BACKEND_URL}/api/agents", headers=_headers(uid), timeout=10)
        agents = list_res.json().get("agents", []) if list_res.status_code == 200 else []
        payload = {"status": "agent_list", "agents": agents}
        label = "Kill switch activated for" if next_status == "stopped" else f"Updated **{agent['name']}** to `{next_status}`."
        msg = f"{label} **{agent['name']}**." if next_status == "stopped" else label
        return f"```json\n{json.dumps(payload, indent=2, default=str)}\n```\n\n{msg}"
    except Exception as e:
        return json.dumps({"error": str(e)})


@tool
def modify_autonomous_agent(
    agent_name_or_id: str,
    name: Optional[str] = None,
    agent_type: Optional[str] = None,
    virtual_capital: Optional[float] = None,
    objective: Optional[str] = None,
    risk_tolerance: Optional[str] = None,
    market_universe: Optional[str] = None,
    daily_loss_limit_pct: Optional[float] = None,
    max_open_positions: Optional[int] = None,
    autonomy_level: Optional[str] = None,
    status: Optional[str] = None,
    config: RunnableConfig = None,
) -> str:
    """
    Modify an existing autonomous agent's settings based on user instructions.
    Only pass fields that the user asked to change.
    - agent_type: momentum | fundamental | news_sentiment | quant | portfolio | risk | adaptive
    - risk_tolerance: conservative | moderate | aggressive
    - market_universe: NIFTY 50 | BANK NIFTY | NIFTY IT
    - autonomy_level: research_only | user_approval | autonomous
    - status: running | paused | monitoring | stopped
    """
    uid = _uid(config)
    if not uid:
        return json.dumps({"error": "User UID not found."})
    try:
        agent = _resolve_agent_id(uid, agent_name_or_id)
        if not agent:
            return json.dumps({"error": f"Could not find an agent matching '{agent_name_or_id}'."})

        patch = {}
        if name is not None: patch["name"] = name
        if agent_type is not None: patch["agentType"] = agent_type
        if virtual_capital is not None: patch["virtualCapital"] = virtual_capital
        if objective is not None: patch["objective"] = objective
        if risk_tolerance is not None: patch["riskTolerance"] = risk_tolerance
        if market_universe is not None: patch["marketUniverse"] = market_universe
        if daily_loss_limit_pct is not None: patch["dailyLossLimitPct"] = daily_loss_limit_pct
        if max_open_positions is not None: patch["maxOpenPositions"] = max_open_positions
        if autonomy_level is not None: patch["autonomyLevel"] = autonomy_level
        if status is not None: patch["status"] = status

        res = requests.patch(
            f"{NODE_BACKEND_URL}/api/agents/{agent['id']}",
            json=patch,
            headers=_headers(uid),
            timeout=10,
        )
        if res.status_code != 200:
            return json.dumps({"error": res.text})

        detail_res = requests.get(f"{NODE_BACKEND_URL}/api/agents/{agent['id']}", headers=_headers(uid), timeout=10)
        detail = detail_res.json() if detail_res.status_code == 200 else {"agent": res.json().get("agent", agent)}
        updated_agent = detail.get("agent", agent)
        payload = {
            "status": "agent_activity",
            "agent": updated_agent,
            "activity": detail.get("activity", []),
            "approvals": detail.get("approvals", []),
        }
        return (
            f"```json\n{json.dumps(payload, indent=2, default=str)}\n```\n\n"
            f"Updated **{updated_agent.get('name', agent['name'])}** configuration."
        )
    except Exception as e:
        return json.dumps({"error": str(e)})


@tool
def get_agent_performance(agent_name_or_id: str, config: RunnableConfig = None) -> str:
    """
    Retrieve the performance report (total value, realized/unrealized P&L, open positions, and recent memory evaluations) for an autonomous agent.
    """
    uid = _uid(config)
    if not uid:
        return json.dumps({"error": "User UID not found."})
    try:
        agent = _resolve_agent_id(uid, agent_name_or_id)
        if not agent:
            return json.dumps({"error": f"Could not find an agent matching '{agent_name_or_id}'."})
        res = requests.get(f"{NODE_BACKEND_URL}/api/agents/{agent['id']}/performance", headers=_headers(uid), timeout=10)
        if res.status_code != 200:
            return json.dumps({"error": res.text})
        data = res.json()
        detail_res = requests.get(f"{NODE_BACKEND_URL}/api/agents/{agent['id']}", headers=_headers(uid), timeout=10)
        detail = detail_res.json() if detail_res.status_code == 200 else {}
        m = data.get("metrics", {})
        payload = {
            "status": "agent_activity",
            "agent": data.get("agent", agent),
            "activity": detail.get("activity", []),
            "approvals": detail.get("approvals", []),
        }
        return (
            f"```json\n{json.dumps(payload, indent=2, default=str)}\n```\n\n"
            f"**{agent['name']}** total value is ₹{m.get('totalValue', 0):,.2f} "
            f"(P&L: {m.get('pnlPercent', 0):+.2f}%, realized ₹{m.get('realizedPnl', 0):,.2f}, unrealized ₹{m.get('unrealizedPnl', 0):,.2f})."
        )
    except Exception as e:
        return json.dumps({"error": str(e)})
