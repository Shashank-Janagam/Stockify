import json
from typing import Optional
from langchain_core.messages import AIMessage
from langchain_core.runnables.config import RunnableConfig

from models.agent_state import AgentState
from tools.trading_tools import buy_stock, sell_stock, cancel_stoploss_order
from execution.proposals import get_proposal_store


_BACKEND_STATUS_TO_UI = {
    "EXECUTED": "trade_executed",
    "PENDING": "order_pending",
    "FAILED": "order_failed",
    "REJECTED": "order_rejected",
    "CANCELLED": "order_cancelled",
    "CANCELED": "order_cancelled",
    "UNCERTAIN": "order_uncertain",
}


def normalize_order_result(raw_res: str, *, proposal_id: str = "", idempotency_key: str = "") -> tuple[str, str]:
    """
    Preserve the backend's authoritative order status without conflating PENDING with EXECUTED.
    Returns (formatted_json_or_raw, human_summary).
    """
    try:
        parsed = json.loads(raw_res) if isinstance(raw_res, str) else raw_res
    except Exception:
        return str(raw_res), f"Execution result: {raw_res}"

    if not isinstance(parsed, dict):
        return str(raw_res), f"Execution result: {raw_res}"

    if parsed.get("error"):
        err_msg = str(parsed.get("error"))
        backend_status = str(parsed.get("orderStatus") or parsed.get("status") or "FAILED").upper()
        if backend_status not in _BACKEND_STATUS_TO_UI:
            backend_status = "FAILED"
        ui_status = _BACKEND_STATUS_TO_UI[backend_status]
        enriched = {
            **parsed,
            "status": ui_status,
            "orderStatus": backend_status,
        }
        if proposal_id:
            enriched.setdefault("proposalId", proposal_id)
        if idempotency_key:
            enriched.setdefault("idempotencyKey", idempotency_key)
        return json.dumps(enriched), f"Order {backend_status.lower()}: {err_msg}"

    backend_status = str(parsed.get("orderStatus") or parsed.get("status") or "").upper()
    ui_status = _BACKEND_STATUS_TO_UI.get(backend_status, parsed.get("status") or "order_unknown")

    enriched = {
        **parsed,
        "status": ui_status,
        "orderStatus": backend_status or str(parsed.get("status") or "UNKNOWN").upper(),
    }
    if proposal_id:
        enriched.setdefault("proposalId", proposal_id)
    if idempotency_key:
        enriched.setdefault("idempotencyKey", idempotency_key)

    sym = enriched.get("symbol", "")
    qty = enriched.get("quantity", "")
    side = str(enriched.get("side") or "").upper()
    order_id = enriched.get("orderId")
    id_suffix = f" (Order #{order_id})" if order_id else ""

    if backend_status == "EXECUTED":
        summary = f"Executed **{side}** order for {qty} share(s) of **{sym}**{id_suffix}."
    elif backend_status == "PENDING" and parsed.get("trailing"):
        summary = f"Trailing sell stop placed for {qty} **{sym}** at an initial stop of ₹{parsed['sl_price']}{id_suffix}."
    elif backend_status == "PENDING":
        summary = f"Order queued for execution (**PENDING**) for {qty} share(s) of **{sym}**{id_suffix}."
    elif backend_status in ("FAILED", "REJECTED", "CANCELLED", "CANCELED"):
        summary = f"Order **{backend_status}** for {qty} share(s) of **{sym}**{id_suffix}."
    elif backend_status == "UNCERTAIN":
        summary = f"Order submission status is **UNCERTAIN** for **{sym}**; check order history before retrying."
    else:
        summary = f"Order status **{backend_status or 'UNKNOWN'}** for **{sym}**{id_suffix}."

    return json.dumps(enriched), summary


def _extract_identity(state: AgentState, config: Optional[RunnableConfig] = None) -> tuple[str, str]:
    cfg = (config or {}).get("configurable") or {}
    uid = str(cfg.get("uid") or state.get("user_id") or "").strip()
    thread_id = str(cfg.get("thread_id") or "").strip()
    return uid, thread_id


def propose(state: AgentState, config: Optional[RunnableConfig] = None):
    action = (state.get("intent") or {}).get("action")
    if not action:
        return {"messages": [AIMessage(content="I don't have enough details to propose an action.")]}

    uid, thread_id = _extract_identity(state, config)
    if not uid:
        return {"messages": [AIMessage(content="Authentication is required before proposing an order.")]}

    kind = action.get("kind")
    store = get_proposal_store()
    pending = store.create_proposal(
        user_id=uid,
        thread_id=thread_id,
        kind=str(kind or ""),
        params=dict(action),
    )
    summary = f"You are proposing to {kind} {action.get('quantity', '')} shares of {action.get('symbol', '')}."
    if ((state.get("preferences") or {}).get("interactionMode") == "voice"
            and kind in ("buy", "sell") and not action.get("trail_unit")):
        summary = f"Place a {action.get('product_type', 'Delivery')} market {kind} order for {action['quantity']} shares of {action['symbol']}?"
    if action.get("trail_unit"):
        unit = "%" if action["trail_unit"] == "PERCENT" else " INR"
        summary = (f"Place a trailing sell stop for {action['quantity']} {action['symbol']} "
                   f"({action.get('product_type', 'Delivery')}) with a {action['trail_value']:g}{unit} trail? "
                   "The stop rises with new highs. A market sell triggers on a drop to the stop. Fill price may vary.")
    if action.get("transport"):
        summary += " Delivery market order. The execution price may change."
    pending["summary"] = summary
    msg = f"{summary} Reply 'yes' to confirm or 'no' to cancel."
    return {"pending_action": pending, "messages": [AIMessage(content=msg)]}


def discard(state: AgentState, config: Optional[RunnableConfig] = None):
    pending = state.get("pending_action") or {}
    uid, _ = _extract_identity(state, config)
    proposal_id = pending.get("proposal_id") or pending.get("action_id")
    if proposal_id and uid:
        get_proposal_store().discard_proposal(proposal_id, uid)
    return {"pending_action": None, "messages": [AIMessage(content="Action cancelled.")]}


def no_pending(state: AgentState):
    return {"messages": [AIMessage(content="There is no pending action to confirm or discard.")]}


def execute(state: AgentState, config: Optional[RunnableConfig] = None):
    pending = state.get("pending_action")
    if not pending:
        return {"messages": [AIMessage(content="No pending action to execute.")]}

    uid, thread_id = _extract_identity(state, config)
    proposal_id = pending.get("proposal_id") or pending.get("action_id") or ""
    store = get_proposal_store()

    ok, consumed, err_code = store.consume_proposal(
        proposal_id=proposal_id,
        user_id=uid,
        thread_id=thread_id,
    )
    if not ok or not consumed:
        err_messages = {
            "PROPOSAL_EXPIRED": "This order proposal has expired. Please create a new order request.",
            "PROPOSAL_ALREADY_CONSUMED": "This order proposal was already confirmed or processed.",
            "PROPOSAL_DISCARDED": "This order proposal was cancelled.",
            "UNAUTHORIZED_PROPOSAL": "You are not authorized to confirm this order proposal.",
            "THREAD_MISMATCH": "This order proposal belongs to a different conversation.",
            "PROPOSAL_NOT_FOUND": "Order proposal not found. Please create a new order request.",
        }
        return {
            "pending_action": None,
            "messages": [AIMessage(content=err_messages.get(err_code, "Cannot execute proposal."))],
        }

    params = consumed.get("params", {})
    kind = consumed.get("kind")
    idempotency_key = consumed.get("idempotency_key", "")
    failed = False

    try:
        if params.get("transport"):
            from execution.queued_orders import request, submit
            if request(state) not in ("yes", "confirm") or uid != state.get("user_id"):
                raise ValueError("Explicit confirmation required")
            res = submit(consumed)
        elif kind == "buy":
            res = buy_stock.invoke(
                {
                    "symbol": params.get("symbol"),
                    "quantity": params.get("quantity"),
                    "product_type": params.get("product_type", "Delivery"),
                    "idempotency_key": idempotency_key,
                },
                config=config,
            )
        elif kind == "sell":
            if params.get("trail_unit"):
                config = {**(config or {}), "configurable": {**((config or {}).get("configurable") or {}),
                          "confirmed_trailing": {"unit": params["trail_unit"], "value": params["trail_value"]}}}
            res = sell_stock.invoke(
                {
                    "symbol": params.get("symbol"),
                    "quantity": params.get("quantity"),
                    "product_type": params.get("product_type", "Delivery"),
                    "idempotency_key": idempotency_key,
                },
                config=config,
            )
        elif kind == "cancel_stoploss":
            res = cancel_stoploss_order.invoke({"order_id": params.get("order_id")}, config=config)
        else:
            res = json.dumps({"error": "Unknown action kind.", "status": "FAILED"})
            failed = True
    except Exception as e:
        res = json.dumps({"error": str(e), "status": "FAILED"})
        failed = True

    formatted_json, summary = normalize_order_result(
        res,
        proposal_id=proposal_id,
        idempotency_key=idempotency_key,
    )
    store.record_result(proposal_id, formatted_json, failed=failed)

    msg = "\n".join([
        "```json",
        formatted_json,
        "```",
        "",
        summary,
    ])
    return {"pending_action": None, "messages": [AIMessage(content=msg)]}
