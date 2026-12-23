import os
import json
import uuid
import hashlib
import requests
from typing import Optional
from langchain_core.tools import tool
from langchain_core.runnables.config import RunnableConfig

NODE_BACKEND_URL = os.getenv("STOCKIFY_API_URL", "http://127.0.0.1:4000")

def _get_headers(uid: str) -> dict:
    """Internal auth headers for Aegis → Node.js backend service calls."""
    return {
        "x-user-uid": uid,
        "x-bypass-auth": "true",
        "Content-Type": "application/json",
    }

def _uid_from_config(config: RunnableConfig) -> Optional[str]:
    return config.get("configurable", {}).get("uid")

# ─────────────────────────────────────────────────────────────
# TRADING / ORDER TOOLS
# ─────────────────────────────────────────────────────────────

@tool
def get_user_orders(page: int = 1, limit: int = 20, config: RunnableConfig = None) -> str:
    """
    Retrieve the user's historical trade orders (BUY/SELL) with pagination.
    Use this when the user asks about their trade history, past orders, or previous transactions.

    Args:
        page: Page number (default 1).
        limit: Number of orders per page (default 20).
    """
    uid = _uid_from_config(config)
    if not uid:
        return json.dumps({"error": "User UID not found."})
    try:
        res = requests.get(
            f"{NODE_BACKEND_URL}/api/holdings/orders",
            params={"page": page, "limit": limit},
            headers=_get_headers(uid),
            timeout=10,
        )
        return res.text if res.status_code == 200 else json.dumps({"error": res.text})
    except Exception as e:
        return json.dumps({"error": str(e)})


@tool
def get_pending_stoploss_orders(config: RunnableConfig) -> str:
    """
    Retrieve all pending stop-loss orders waiting for their trigger price.
    Use this when the user asks about their active stop-loss orders or risk controls.
    """
    uid = _uid_from_config(config)
    if not uid:
        return json.dumps({"error": "User UID not found."})
    try:
        res = requests.get(
            f"{NODE_BACKEND_URL}/api/holdings/pending-stoploss",
            headers=_get_headers(uid),
            timeout=10,
        )
        return res.text if res.status_code == 200 else json.dumps({"error": res.text})
    except Exception as e:
        return json.dumps({"error": str(e)})


@tool
def cancel_stoploss_order(order_id: int, config: RunnableConfig) -> str:
    """
    Cancel a specific pending stop-loss order by its ID.
    Use this ONLY when the user explicitly requests to cancel a stop-loss.

    Args:
        order_id: Numeric ID of the pending stop-loss order to cancel.
    """
    uid = _uid_from_config(config)
    if not uid:
        return json.dumps({"error": "User UID not found."})
    try:
        res = requests.delete(
            f"{NODE_BACKEND_URL}/api/holdings/cancel-stoploss/{order_id}",
            headers=_get_headers(uid),
            timeout=10,
        )
        return res.text if res.status_code == 200 else json.dumps({"error": res.text})
    except Exception as e:
        return json.dumps({"error": str(e)})


@tool
def get_user_transactions(config: RunnableConfig) -> str:
    """
    Retrieve the user's wallet transaction history including deposits, credits, debits, and fund transfers.
    Use this when the user asks about money movements, wallet history, or fund activity.
    """
    uid = _uid_from_config(config)
    if not uid:
        return json.dumps({"error": "User UID not found."})
    try:
        res = requests.get(
            f"{NODE_BACKEND_URL}/api/transactions",
            headers=_get_headers(uid),
            timeout=10,
        )
        return res.text if res.status_code == 200 else json.dumps({"error": res.text})
    except Exception as e:
        return json.dumps({"error": str(e)})


@tool
def get_payment_orders(config: RunnableConfig) -> str:
    """
    Retrieve the user's online bank/payment deposit orders and gateway transactions (Razorpay, bank UPI, card).
    Shows deposit status (SUCCESS, CREATED, PENDING), payment ID, amount, and timestamps.
    Use this when the user asks about deposit status, funds added, why funds are missing or pending, or bank/payment gateway transactions.
    """
    uid = _uid_from_config(config)
    if not uid:
        return json.dumps({"error": "User UID not found."})
    try:
        res = requests.get(
            f"{NODE_BACKEND_URL}/api/payments/orders",
            headers=_get_headers(uid),
            timeout=10,
        )
        return res.text if res.status_code == 200 else json.dumps({"error": res.text})
    except Exception as e:
        return json.dumps({"error": str(e)})


# ─────────────────────────────────────────────────────────────
# TRADE EXECUTION
# ─────────────────────────────────────────────────────────────

def _turn_key(config, side, symbol, fallback):
    turn = ((config or {}).get("configurable") or {}).get("order_turn")
    if not turn:
        return fallback
    ticker = symbol.strip().upper().removesuffix(".NS")
    identity = json.dumps([turn, side, ticker], separators=(",", ":"))
    return "aegis_turn_" + hashlib.sha256(identity.encode()).hexdigest()


def _submit_order_request(endpoint: str, body: dict, uid: str, idempotency_key: Optional[str] = None) -> str:
    """Submit an order request with durable idempotency key and safe timeout handling."""
    key = str(idempotency_key or f"aegis_{uuid.uuid4().hex}").strip()
    payload = {**body, "idempotency_key": key}
    headers = {**_get_headers(uid), "X-Idempotency-Key": key}

    last_timeout_err = None
    for attempt in range(2):
        try:
            res = requests.post(
                f"{NODE_BACKEND_URL}{endpoint}",
                json=payload,
                headers=headers,
                timeout=10,
            )
            if res.status_code in (200, 201):
                try:
                    data = res.json()
                    if isinstance(data, dict):
                        data.setdefault("idempotencyKey", key)
                        return json.dumps(data)
                except Exception:
                    pass
                return res.text
            return json.dumps({"error": res.text, "status": "FAILED", "idempotencyKey": key})
        except (requests.exceptions.Timeout, requests.exceptions.ConnectionError) as e:
            last_timeout_err = e
            if attempt == 0:
                # Safe retry using the exact same idempotency_key
                continue
            return json.dumps({
                "status": "UNCERTAIN",
                "orderStatus": "UNCERTAIN",
                "idempotencyKey": key,
                "error": f"Request timed out with uncertain outcome; do not issue a new order without checking history ({e})",
            })
        except Exception as e:
            return json.dumps({"error": str(e), "status": "FAILED", "idempotencyKey": key})

    return json.dumps({
        "status": "UNCERTAIN",
        "orderStatus": "UNCERTAIN",
        "idempotencyKey": key,
        "error": str(last_timeout_err or "Request timed out"),
    })


@tool
def buy_stock(
    symbol: str,
    quantity: int,
    product_type: str = "Delivery",
    sl_enabled: bool = False,
    sl_price: Optional[float] = None,
    idempotency_key: Optional[str] = None,
    config: RunnableConfig = None,
) -> str:
    """
    Execute a BUY order for a specified stock ticker on Stockify.

    Args:
        symbol: Stock ticker symbol (e.g. 'INFY', 'RELIANCE', 'TCS').
        quantity: Number of shares to purchase (must be > 0).
        product_type: 'Delivery' (holding/cash) or 'Intraday'. Default is 'Delivery'.
        sl_enabled: Whether to enable stop-loss trigger order.
        sl_price: Stop-loss trigger price if sl_enabled is True.
        idempotency_key: Unique key to guarantee at-most-once execution across retries.
    """
    uid = _uid_from_config(config)
    if not uid:
        return json.dumps({"error": "User authentication required to place trades."})

    if quantity <= 0:
        return json.dumps({"error": "Quantity must be greater than 0."})

    body = {
        "symbol": symbol.strip().upper(),
        "quantity": int(quantity),
        "product_type": product_type,
        "sl_enabled": bool(sl_enabled),
        "category": "AEGIS",
    }
    if sl_price is not None:
        body["sl_price"] = float(sl_price)

    return _submit_order_request("/api/orderExecution/buy", body, uid, _turn_key(config, "BUY", symbol, idempotency_key))


@tool
def sell_stock(
    symbol: str,
    quantity: int,
    product_type: str = "Delivery",
    sl_enabled: bool = False,
    sl_price: Optional[float] = None,
    idempotency_key: Optional[str] = None,
    config: RunnableConfig = None,
) -> str:
    """
    Execute a SELL order for a held stock ticker on Stockify.

    Args:
        symbol: Stock ticker symbol (e.g. 'INFY', 'RELIANCE', 'TCS').
        quantity: Number of shares to sell (must be > 0).
        product_type: 'Delivery' (holding/cash) or 'Intraday'. Default is 'Delivery'.
        sl_enabled: Whether to enable stop-loss trigger order.
        sl_price: Stop-loss trigger price if sl_enabled is True.
        idempotency_key: Unique key to guarantee at-most-once execution across retries.
    """
    uid = _uid_from_config(config)
    if not uid:
        return json.dumps({"error": "User authentication required to place trades."})

    if quantity <= 0:
        return json.dumps({"error": "Quantity must be greater than 0."})

    body = {
        "symbol": symbol.strip().upper(),
        "quantity": int(quantity),
        "product_type": product_type,
        "sl_enabled": bool(sl_enabled),
        "category": "AEGIS",
    }
    trail = ((config or {}).get("configurable") or {}).get("confirmed_trailing")
    if trail:
        body.update(sl_enabled=True, trailing=trail)
    elif sl_price is not None:
        body["sl_price"] = float(sl_price)

    return _submit_order_request("/api/sellStock/sell", body, uid, _turn_key(config, "SELL", symbol, idempotency_key))


@tool
def prepare_order_panel(
    symbol: str,
    side: str = "BUY",
    quantity: int = 1,
    product_type: str = "Delivery",
) -> str:
    """
    Prepare an interactive OrderPanel UI card for the user to review, customize (Delivery/Intraday, Market/Limit, Stop-Loss),
    and execute a BUY or SELL order directly in Aegis.

    Use this whenever the user asks to buy or sell a stock (e.g. 'buy 10 INFY', 'sell 5 RELIANCE intraday', 'open order panel for TCS')
    instead of executing immediately without confirmation.
    """
    from tools.market_service import get_live_stock_quote

    q = get_live_stock_quote(symbol)
    clean_sym = q.get("symbol") or symbol.strip().upper()
    yf_sym = q.get("yf_symbol") or (clean_sym if clean_sym.endswith((".NS", ".BO")) else f"{clean_sym}.NS")
    price = float(q.get("current_price") or 0)
    chg_pct = float(q.get("change_percent") or 0)
    side_norm = "SELL" if str(side).strip().upper() == "SELL" else "BUY"
    mode_norm = "Intraday" if "intraday" in str(product_type).lower() else "Delivery"

    ui_payload = {
        "status": "order_panel",
        "symbol": yf_sym,
        "clean_symbol": clean_sym,
        "company_name": clean_sym,
        "side": side_norm,
        "qty": max(1, int(quantity or 1)),
        "mode": mode_norm,
        "price": round(price, 2),
        "change_percent": round(chg_pct, 2),
    }

    sentenced = (
        f"Prepared a **{side_norm}** {mode_norm} order panel for **{clean_sym}** ({ui_payload['qty']} share(s) at Rs.{price:,.2f}); "
        f"review the details above and click **{side_norm}** to execute."
    )

    return "\n".join([
        "```json",
        json.dumps(ui_payload, indent=2),
        "```",
        "",
        sentenced,
    ])
