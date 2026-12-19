"""Adaptive shortcut for explicit Studio drafts and draft-card backtests."""
import json
import re

from langchain_core.messages import HumanMessage, AIMessage
from langchain_core.runnables import RunnableConfig
from models.agent_state import new_turn_reset
from tools.strategy_config import studio_config

CARD = "Backtest this strategy specification: "
DRAFT = re.compile(r"\b(?:create|build|design|draft|make|generate|develop|edit|modify|update|tweak)\b.*\bstrateg(?:y|ies)\b", re.I | re.S)
OTHER = re.compile(r"\b(?:backtest|refine|optimi[sz]e|deploy|activate|execute|save|delete|live|alert|monitor|agent)\b", re.I)


def draft_request(text):
    return bool(DRAFT.search(text) and not OTHER.search(text))


def backtest_requested(text):
    return bool(re.search(r"\b(?:back[ -]?test(?:ing)?|test|evaluate|refine|optimi[sz]e)\b", text, re.I))


def recent_strategy(state):
    for message in reversed(state.get("messages") or []):
        if not isinstance(message, AIMessage) or not isinstance(message.content, str):
            continue
        for raw in re.findall(r"```(?:json)?\s*(.*?)```", message.content, re.S):
            try:
                payload = json.loads(raw)
            except ValueError:
                continue
            if payload.get("status") in ("strategy_draft", "strategy_backtest") and isinstance(payload.get("config"), dict):
                return payload
    return None


def strategy_request(state):
    messages = state.get("messages") or []
    if not state.get("user_id") or state.get("pending_action") or not messages:
        return False
    message = messages[-1]
    if not isinstance(message, HumanMessage) or not isinstance(message.content, str):
        return False
    text = message.content.strip()
    followup = re.fullmatch(r"(?:please\s+)?back[ -]?test\s+(?:this|that|it)(?:\s+strategy)?[.!?]*", text, re.I)
    return text.startswith(CARD) or draft_request(text) or bool(followup and recent_strategy(state))


def studio_read(state, config: RunnableConfig):
    from tools.strategy_tools import prepare_strategy_draft, submit_strategy_for_backtest
    if not strategy_request(state) or config["configurable"].get("uid") != state["user_id"]:
        raise ValueError("Missing strategy request or identity")
    text = state["messages"][-1].content.strip()
    recent = recent_strategy(state)
    if text.startswith(CARD) or (not draft_request(text) and recent):
        try:
            raw = json.loads(text[len(CARD):]) if text.startswith(CARD) else recent["config"]
            if not isinstance(raw, dict):
                raise ValueError("Expected a strategy object")
            spec = studio_config(raw)
        except (TypeError, ValueError) as exc:
            result = f"Invalid strategy configuration: {exc}"
        else:
            result = submit_strategy_for_backtest.invoke({"strategy_json": json.dumps(spec)}, config=config)
    else:
        result = prepare_strategy_draft.invoke({"description": text}, config=config)
    return {**new_turn_reset(), "intent": {"agent": "strategy"}, "messages": [AIMessage(content=result)]}
