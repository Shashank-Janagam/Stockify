"""Confirmed Adaptive delivery orders only. This module is never exposed as a model tool."""
import hashlib
import hmac
import json
import os
import re
import time
from functools import lru_cache

from langchain_core.messages import HumanMessage, AIMessage
from langchain_core.runnables import RunnableConfig

from execution.nodes import propose, execute, discard
from models.agent_state import new_turn_reset
from tools.read_sql import execute as read_account

TOPIC = "orders.aegis.v1"
COMMAND = re.compile(r"(?:please )?(buy|sell) ([1-9]\d{0,8}) (?:shares? (?:of )?)?([a-z0-9][a-z0-9&-]{0,19})(?:\.ns)?(?: at market)?[.!]?", re.I | re.ASCII)


def enabled():
    return os.getenv("AEGIS_QUEUE_ORDERS") == "1"


def request(state):
    messages = state.get("messages") or []
    if not enabled() or not messages or not isinstance(messages[-1], HumanMessage):
        return None
    content = messages[-1].content
    if not isinstance(content, str):
        return None
    text = " ".join(content.strip().split())
    pending = state.get("pending_action")
    if pending:
        if pending.get("params", {}).get("transport") == TOPIC:
            return text.lower()
        return None
    return COMMAND.fullmatch(text)


def queued_order(state, config: RunnableConfig):
    uid = config["configurable"].get("uid")
    if not uid or uid != state.get("user_id") or not config["configurable"].get("thread_id"):
        raise ValueError("Verified order identity required")
    command = request(state)
    if isinstance(command, str):
        if command in ("yes", "confirm"):
            return execute(state, config)
        if command in ("no", "cancel"):
            return discard(state, config)
        return {"messages": [AIMessage(content=state["pending_action"]["summary"] + " Reply yes or no.")]}
    if not command:
        raise ValueError("Missing order command")
    side, quantity, symbol = command.groups()
    from graphs.adaptive_router import allowed_symbols
    if symbol.upper() not in allowed_symbols():
        return {"messages": [AIMessage(content="Unrecognized NSE symbol. No order submitted.")]}
    try:
        if side.lower() == "sell":
            rows = read_account(uid, ("SELECT SUM(remaining_quantity) AS qty FROM analytics.positions "
                                      "WHERE symbol = %s AND status = %s", [symbol.upper() + ".NS", "OPEN"]))
            eligible = (rows[0]["qty"] or 0) >= int(quantity)
        else:
            rows = read_account(uid, ("SELECT available_balance FROM analytics.wallet_accounts LIMIT 2", []))
            eligible = len(rows) == 1 and rows[0]["available_balance"] > 0
    except Exception:
        return {"messages": [AIMessage(content="Account check unavailable. No order submitted.")]}
    if not eligible:
        return {"messages": [AIMessage(content="Insufficient available cash or holdings. No order submitted.")]}
    action = dict(kind=side.lower(), quantity=int(quantity), symbol=symbol.upper(),
                  product_type="Delivery", transport=TOPIC)
    intent = {"agent": "execution", "action": action}
    return {**new_turn_reset(), "intent": intent, **propose({**state, "intent": intent}, config)}


def envelope(consumed, now):
    secret = os.environ["AEGIS_ORDER_SIGNING_KEY"]
    params = consumed["params"]
    if (len(secret) < 32 or secret == os.getenv("AEGIS_CHAT_KEY") or not enabled()
            or params.get("transport") != TOPIC or params.get("product_type") != "Delivery"
            or consumed["kind"] not in ("buy", "sell") or not consumed["user_id"]
            or type(params.get("quantity")) is not int or not 0 < params["quantity"] < 10**9
            or not re.fullmatch(r"[A-Z0-9][A-Z0-9&-]{0,19}", params.get("symbol", ""))
            or not re.fullmatch(r"aegis_prop_[a-f0-9]{32}", consumed["idempotency_key"])):
        raise ValueError("Invalid queue configuration or proposal")
    expires = min(int(consumed["expires_at"]), now + 60)
    if expires <= now:
        raise ValueError("Expired confirmation")
    body = json.dumps(dict(audience=TOPIC, userUid=consumed["user_id"], side=consumed["kind"].upper(),
                           quantity=params["quantity"], symbol=params["symbol"], issued=now,
                           expires=expires, idempotencyKey=consumed["idempotency_key"]), separators=(",", ":"))
    return {"body": body, "signature": hmac.new(secret.encode(), body.encode(), hashlib.sha256).hexdigest()}


@lru_cache(maxsize=1)
def producer():
    from confluent_kafka import Producer
    return Producer({"bootstrap.servers": os.environ["KAFKA_BROKERS"], "enable.idempotence": True,
                     "acks": "all", "message.timeout.ms": 8000, "allow.auto.create.topics": False})


def submit(consumed):
    message = envelope(consumed, int(time.time()))
    broker = producer()
    delivered = []
    broker.produce(TOPIC, key=consumed["user_id"], value=json.dumps(message),
                   on_delivery=lambda err, _: delivered.append(err is None))
    deadline = time.monotonic() + 9
    while not delivered and time.monotonic() < deadline:
        broker.poll(0.1)
    return json.dumps({"status": "PENDING" if delivered == [True] else "UNCERTAIN",
                       "symbol": consumed["params"]["symbol"], "quantity": consumed["params"]["quantity"],
                       "side": consumed["kind"].upper()})
