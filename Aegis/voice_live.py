"""
Real-time Gemini Live voice assistant relay for PaperBull.

Mirrors the Jarvis desktop assistant loop over WebSockets:
  - Fast VAD setup with automatic fallback to default VAD
  - Multi-key failover and automatic reconnect with [SESSION RESUMED] context
  - Duplicate reply suppression + streamed caption events (`reply`)
  - Serialized Gemini sends (`ws_send_lock`) and tool execution (`tool_lock`)
  - Barge-in interruption (`interrupted`) and `toolCallCancellation`
  - RTT/upload hysteresis network health (`network_status`)
  - Live route/page context updates, in-app navigation, and `ask_aegis` tools
"""

import asyncio
import base64
from difflib import SequenceMatcher
import json
import logging
import os
import re
import time
from typing import Callable
import uuid

import requests
import websockets
from fastapi import WebSocket, WebSocketDisconnect

from models.llm_factory import gemini_keys, next_gemini_key
from trading_context import trading_login

log = logging.getLogger(__name__)

GEMINI_LIVE_MODEL = os.getenv("GEMINI_LIVE_MODEL", "gemini-live-1").strip() or "gemini-live-1"
GEMINI_LIVE_VOICE = os.getenv("GEMINI_LIVE_VOICE", "Aoede").strip() or "Aoede"
AVAILABLE_VOICES = {"Aoede", "Kore", "Leda", "Zephyr", "Puck", "Charon", "Fenrir", "Orus"}
IDLE_TIMEOUT_SECONDS = 240
SLOW_RTT_MS = 900.0
RECOVER_RTT_MS = 450.0
STALL_SEND_SECONDS = 0.7

ALLOWED_STATIC_ROUTES = {
    "/",
    "/dashboard",
    "/portfolio",
    "/portfolio/pnl",
    "/user/balance",
    "/news",
    "/aegis",
    "/algo-backtest/studio",
    "/market-movers",
    "/alerts",
    "/settings",
    "/support",
    "/legal",
}

_STOCK_ROUTE_RE = re.compile(r"^/stocks/[A-Za-z0-9^._&-]{1,32}$")

DOM_TOOLS = {
    "dom_snapshot",
    "dom_click",
    "dom_type",
    "dom_select",
    "dom_scroll",
}
DOM_RPC_TIMEOUT_SECONDS = 4.0

TOOLS = [
    {
        "functionDeclarations": [
            {
                "name": "dom_snapshot",
                "description": (
                    "Inspect the live PaperBull page DOM immediately (CDP-style, ~15ms): returns visible "
                    "interactive elements with numbered IDs, labels, roles, dropdown states, scroll bounds, "
                    "and visible page text excerpt."
                ),
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "max_items": {"type": "NUMBER", "description": "Max interactive items to return (default 80)."},
                    },
                },
            },
            {
                "name": "dom_click",
                "description": (
                    "Click a button, link, tab, switch, timeframe, chart toggle, or other control directly "
                    "on the live PaperBull page by snapshot ID (e.g. '5') or visible label (e.g. '1W', 'Candles'). "
                    "Returns the refreshed DOM items so you can verify immediately."
                ),
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "target": {"type": "STRING", "description": "Snapshot ID (e.g. '5') or visible label text."},
                        "index": {"type": "NUMBER", "description": "1-based match index when multiple elements share a label."},
                    },
                    "required": ["target"],
                },
            },
            {
                "name": "dom_type",
                "description": (
                    "Type text directly into an input, search box, or textarea on the live PaperBull page "
                    "(React-safe). Optionally pass target ID/label and press_enter. Refuses password fields."
                ),
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "text": {"type": "STRING", "description": "Text to enter."},
                        "target": {"type": "STRING", "description": "Optional input snapshot ID or label/placeholder."},
                        "press_enter": {"type": "BOOLEAN", "description": "Press Enter / submit after typing."},
                    },
                    "required": ["text"],
                },
            },
            {
                "name": "dom_select",
                "description": (
                    "Select an option in an HTML <select> dropdown on the live PaperBull page (exact match first) "
                    "and return refreshed DOM items."
                ),
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "target": {"type": "STRING", "description": "Optional dropdown snapshot ID or label."},
                        "option_text": {"type": "STRING", "description": "Exact option text or value to select."},
                    },
                    "required": ["option_text"],
                },
            },
            {
                "name": "dom_scroll",
                "description": (
                    "Scroll the live PaperBull page or an inner scrollable pane up, down, left, or right "
                    "and return newly visible DOM items."
                ),
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "direction": {"type": "STRING", "description": "'down', 'up', 'left', or 'right'."},
                        "amount": {"type": "NUMBER", "description": "Pixels to scroll (default 520)."},
                        "target": {"type": "STRING", "description": "Optional scrollable pane label/id/class."},
                    },
                },
            },
            {
                "name": "ask_aegis",
                "description": (
                    "Background PaperBull/Stockify tool via AEGIS. Use this as a FALLBACK when the requested data or "
                    "action is not available on the user's screen (or fails to load on screen), for live stock quotes "
                    "not currently open, deep technical/fundamental analysis, or spoken buy/sell order proposals and confirmations. "
                    "For balance, holdings, positions, orders, and creating/editing strategies, ALWAYS try the screen first "
                    "(`navigate_app` + `dom_snapshot` / `dom_click` / `dom_type` / `dom_select`)."
                ),
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "query": {
                            "type": "STRING",
                            "description": (
                                "The user's request phrased clearly for AEGIS. "
                                "Use the exact spoken company name (e.g. 'Amber Enterprises', 'HDFC Bank', 'TCS') — "
                                "never guess or abbreviate ticker symbols. Preserve the exact order side, quantity, "
                                "and product type. For an explicit spoken confirmation or cancellation of a pending "
                                "proposal, send exactly yes or no."
                            ),
                        }
                    },
                    "required": ["query"],
                },
            },
            {
                "name": "navigate_app",
                "description": (
                    "Navigate the user inside the PaperBull web app to a page, internal dashboard tab, or stock chart. "
                    "Allowed paths: '/', '/dashboard', '/portfolio', '/portfolio/pnl', '/user/balance', "
                    "'/news', '/aegis', '/algo-backtest/studio', '/market-movers', '/alerts', '/settings', "
                    "'/support', '/legal', or '/stocks/<SYMBOL>' (e.g. '/stocks/RELIANCE.NS', '/stocks/^NSEI'). "
                    "For Dashboard sub-tabs, pass path='/dashboard' and tab='Explore'|'Holdings'|'Positions'|'Orders'."
                ),
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "path": {
                            "type": "STRING",
                            "description": "Target in-app route starting with '/'.",
                        },
                        "label": {
                            "type": "STRING",
                            "description": "Short human-readable name of the destination.",
                        },
                        "tab": {
                            "type": "STRING",
                            "description": "Optional sub-tab name for /dashboard ('Explore', 'Holdings', 'Positions', 'Orders').",
                        },
                    },
                    "required": ["path"],
                },
            },
            {
                "name": "end_call",
                "description": (
                    "End the active voice call immediately when the user asks you to stop, hang up, "
                    "exit, close yourself, or terminate the assistant."
                ),
                "parameters": {"type": "OBJECT", "properties": {}},
            },
        ]
    },
    {"googleSearch": {}},
]

SYSTEM_INSTRUCTION = (
    "You are the real-time voice assistant built into PaperBull (Indian stock market paper trading). "
    "Do not invent a persona name or refer to yourself by any mascot name. "
    "USER & SPEECH CONTEXT: The user is in India speaking Indian English and Telugu (Tenglish). "
    "ACT FIRST, SPEAK AFTER: When the user gives a command, call the tool IMMEDIATELY with ZERO spoken preamble before the tool call. "
    "Keep replies concise (1 to 3 short sentences) because they appear in a compact floating caption card and can be spoken aloud. "
    "After a tool finishes, confirm in one short specific phrase (e.g. 'Opened your portfolio.', 'TCS is at ₹3,912.') instead of just saying 'Done.'. "
    "Never repeat the same confirmation twice on follow-up frames or tool responses. "
    "Use the latest [PAGE CONTEXT] update (which includes the live Interactive DOM list with [id] labels) to see what is on the PaperBull page right now. "
    "SCREEN-FIRST, BACKGROUND-FALLBACK POLICY: "
    "ALWAYS perform actions visibly on the user's PaperBull screen first, and only fall back to `ask_aegis` when the screen does not show the needed data, fails to load it, or lacks the requested control. "
    "- Balance / funds / cash / wallet: FIRST call `navigate_app(path='/user/balance', label='Funds')`, then call `dom_snapshot()` and read the visible balance from `text_excerpt`. Only call `ask_aegis` if the Funds screen shows an error or no balance data. "
    "- Creating / editing / building / saving strategies: FIRST call `navigate_app(path='/algo-backtest/studio', label='Studio')`, then call `dom_snapshot()` and drive the visible Studio controls using `dom_click`, `dom_type`, `dom_select`, and `dom_scroll` so the user can watch the strategy being built live. Only fall back to `ask_aegis` if the requested rule/control cannot be completed on the Studio screen. "
    "- Holdings / positions / orders: FIRST open `/dashboard` with `tab='Holdings'|'Positions'|'Orders'` (or `/portfolio`) and read via `dom_snapshot()`. Fall back to `ask_aegis` only if unavailable or deeper calculations are requested. "
    "- Alerts / news / market movers: FIRST open `/alerts`, `/news`, or `/market-movers` and inspect/interact on screen; use `ask_aegis` only as fallback. "
    "LIVE DOM CONTROL (CDP MODE): To click tabs, buttons, timeframes (1D/1W/1M/1Y), chart toggles (Line/Candles), indicators, search boxes, dropdowns, switches, theme toggles, or to scroll the screen, "
    "ALWAYS call `dom_click`, `dom_type`, `dom_select`, `dom_scroll`, or `dom_snapshot` directly — never claim you cannot control the screen. "
    "Inspect the returned `dom_items` and `text_excerpt` to verify the screen actually changed before confirming the action. "
    "If a control is not in the current list, call `dom_snapshot()` or `dom_scroll('down')` first. "
    "Never invent prices, balances, or order outcomes — if the screen is missing data, say so briefly and check `ask_aegis`. "
    "When passing a stock to `ask_aegis`, use the full spoken company name (never guess ticker symbols). "
    "For requests to open or go to a PaperBull page or stock chart, call `navigate_app(path, label)`. "
    "For an instruction to buy or sell shares, use `ask_aegis` to prepare a spoken order proposal with the exact company, quantity, and product type (do not bypass confirmation by clicking final Buy/Sell submit buttons directly unless the user explicitly tells you to click that specific button on screen). "
    "Read the returned proposal clearly and wait for an explicit spoken confirmation or cancellation. "
    "Only after the user explicitly confirms or cancels, send exactly 'yes' or 'no' to `ask_aegis`. Never confirm on the user's behalf. "
    "If the user says hang up, stop listening, close yourself, or end the call, call `end_call` immediately. "
    "For general topics outside PaperBull, use Google Search when up-to-date info is needed and answer naturally and briefly."
)


def _normalize_route(raw_path: str) -> str | None:
    path = (raw_path or "").strip()
    if not path.startswith("/"):
        return None
    path = path.split("?", 1)[0].split("#", 1)[0].rstrip("/") or "/"
    if path in ALLOWED_STATIC_ROUTES:
        return path
    if _STOCK_ROUTE_RE.match(path):
        return path
    return None


def _voice_user(session: str) -> dict:
    if not session or not all(c.isalnum() or c in ".-_" for c in session):
        return {}
    backend = os.getenv("STOCKIFY_API_URL", "http://127.0.0.1:4000").rstrip("/")
    try:
        response = requests.get(
            f"{backend}/api/login/checkLogin",
            cookies={"session": session},
            timeout=5,
            allow_redirects=False,
        )
        data = response.json() if response.status_code == 200 else {}
        return (data.get("user") or {}) if data.get("status") == "active" else {}
    except (requests.RequestException, ValueError):
        return {}


def _is_cancel_utterance(text: str) -> bool:
    low = " ".join((text or "").lower().split())
    return bool(re.search(r"\b(cancel|stop that|never mind|nevermind|forget it|ruko|aapu)\b", low))


def _describe_tool_action(name: str, args: dict) -> str:
    if name == "dom_snapshot":
        return "Reading the page…"
    if name == "dom_click":
        target = " ".join(str(args.get("target") or "").split())[:28]
        if not target or re.match(r"^#?\d+$", target):
            return "Clicking control…"
        return f"Clicking {target}…"
    if name == "dom_type":
        target = " ".join(str(args.get("target") or "").split())[:24]
        return f"Typing in {target}…" if target and not re.match(r"^#?\d+$", target) else "Typing…"
    if name == "dom_select":
        opt = " ".join(str(args.get("option_text") or "").split())[:26]
        return f"Selecting {opt}…" if opt else "Selecting option…"
    if name == "dom_scroll":
        direction = str(args.get("direction") or "down").strip().lower()
        return f"Scrolling {direction}…"
    if name == "navigate_app":
        label = " ".join(str(args.get("tab") or args.get("label") or args.get("path") or "").split())[:28]
        return f"Opening {label}…" if label else "Opening page…"
    if name == "end_call":
        return "Ending call…"
    if name == "ask_aegis":
        raw_q = " ".join(str(args.get("query") or "").split())
        q = raw_q.lower()
        snippet = raw_q[:26]
        if any(k in q for k in ("balance", "wallet", "cash", "funds", "margin")):
            return "Getting your balance…"
        if any(k in q for k in ("index", "indices", "nifty", "sensex", "banknifty")):
            return "Checking the indices…"
        if any(k in q for k in ("save", "saving", "create", "build", "store")) and "strategy" in q:
            return "Saving your strategy…"
        if "backtest" in q:
            return "Running your backtest…"
        if "strategy" in q:
            return "Working on your strategy…"
        if any(k in q for k in ("orders", "order history", "trade history")):
            return "Getting your orders…"
        if any(k in q for k in ("holding", "portfolio", "position", "p&l", "pnl", "profit", "loss")):
            return "Getting your portfolio…"
        if any(k in q for k in ("buy", "purchase")):
            return "Preparing buy order…"
        if "sell" in q:
            return "Preparing sell order…"
        if any(k in q for k in ("alert", "monitor", "watch")):
            if any(k in q for k in ("set", "add", "create", "save", "new")):
                return "Saving your alert…"
            return "Checking your alerts…"
        if "news" in q or "announcement" in q:
            return "Scanning the latest news…"
        if "agent" in q:
            return "Checking your agents…"
        if any(k in q for k in ("price", "quote", "ltp")):
            return "Fetching live price…"
        if any(k in q for k in ("save", "saving", "store")):
            return "Saving…"
        return f"Checking {snippet}…" if snippet else "Checking AEGIS…"
    return "Working…"


def _load_keys() -> list[str]:
    keys = list(dict.fromkeys(k for k in (gemini_keys() or []) if k))
    if not keys:
        fallback = next_gemini_key()
        if fallback:
            keys = [fallback]
    return keys


class _NetworkHealth:
    """Thread-safe hysteresis tracker mirroring Jarvis desktop_jarvis.py."""

    def __init__(self) -> None:
        self.slow = False
        self.last_stall_ts = 0.0
        self.slow_since = 0.0

    def report(self, *, rtt_ms: float | None = None, stall: bool = False) -> bool:
        now = time.monotonic()
        prev = self.slow
        if stall:
            self.last_stall_ts = now
            if not self.slow:
                self.slow_since = now
            self.slow = True
        elif rtt_ms is not None and rtt_ms >= SLOW_RTT_MS:
            if not self.slow:
                self.slow_since = now
            self.slow = True
        elif rtt_ms is not None and rtt_ms < RECOVER_RTT_MS:
            if self.slow and (now - self.last_stall_ts) >= 5.0 and (now - self.slow_since) >= 3.0:
                self.slow = False
        return self.slow != prev


async def handle_voice_websocket(
    client_ws: WebSocket,
    *,
    run_aegis_fn: Callable,
    extract_text_fn: Callable,
):
    await client_ws.accept()

    allowed_origins = {
        "https://stockifyindia.app",
        "https://www.stockifyindia.app",
        "https://stockify-india.vercel.app",
        "https://api.stockifyindia.app",
        *(f"http://{host}:{port}" for host in ("localhost", "127.0.0.1") for port in (5173, 5174, 3000)),
        *(origin.strip() for origin in os.getenv("ASSISTANT_ALLOWED_ORIGINS", "").split(",") if origin.strip()),
    }
    if client_ws.headers.get("origin") not in allowed_origins:
        await client_ws.close(code=1008)
        return

    user = await asyncio.to_thread(_voice_user, client_ws.cookies.get("session", ""))
    uid = user.get("uid") or user.get("sub")
    if not uid:
        await client_ws.send_json({"type": "error", "message": "Please sign in to call the assistant."})
        await client_ws.close(code=1008)
        return

    display_name = user.get("name") or "Trader"
    thread_id = (client_ws.query_params.get("thread_id") or "").strip() or f"voice-{uuid.uuid4().hex[:12]}"
    model = GEMINI_LIVE_MODEL
    voice_name = GEMINI_LIVE_VOICE if GEMINI_LIVE_VOICE in AVAILABLE_VOICES else "Aoede"

    keys = _load_keys()
    if not keys:
        await client_ws.send_json({"type": "error", "message": "No Gemini API keys configured on server."})
        await client_ws.close(code=1011)
        return

    try:
        silence_ms = max(0, min(2000, int(os.getenv("GEMINI_SILENCE_MS", "300").strip() or "300")))
    except ValueError:
        silence_ms = 300

    base_setup = {
        "model": f"models/{model}",
        "generationConfig": {
            "responseModalities": ["AUDIO"],
            "speechConfig": {
                "voiceConfig": {"prebuiltVoiceConfig": {"voiceName": voice_name}}
            },
        },
        "systemInstruction": {"parts": [{"text": SYSTEM_INSTRUCTION}]},
        "tools": TOOLS,
        "inputAudioTranscription": {},
        "outputAudioTranscription": {},
    }
    setup_basic = json.dumps({"setup": base_setup})
    setup_fast_vad = json.dumps({
        "setup": {
            **base_setup,
            "realtimeInputConfig": {
                "automaticActivityDetection": {
                    "disabled": False,
                    "startOfSpeechSensitivity": "START_SENSITIVITY_HIGH",
                    "endOfSpeechSensitivity": "END_SENSITIVITY_HIGH",
                    "prefixPaddingMs": 120,
                    "silenceDurationMs": silence_ms,
                }
            },
        }
    })

    ws_base = (
        "wss://generativelanguage.googleapis.com/ws/"
        "google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent"
    )

    stop_event = asyncio.Event()
    mic_muted = False
    use_fast_vad = True
    reconnect_count = 0
    key_start_idx = 0
    retry_delay = 0.8
    session_history: list[str] = []
    latest_context = ""
    client_send_lock = asyncio.Lock()
    net_health = _NetworkHealth()
    client_queue: asyncio.Queue[dict] = asyncio.Queue(maxsize=120)
    pending_dom: dict[str, asyncio.Future] = {}

    def cancel_pending_dom(reason: str = "Connection closed") -> None:
        for req_id, fut in list(pending_dom.items()):
            pending_dom.pop(req_id, None)
            if not fut.done():
                fut.set_result({"ok": False, "error": reason})

    async def call_dom_action(action: str, args: dict) -> dict:
        req_id = uuid.uuid4().hex[:12]
        fut = asyncio.get_running_loop().create_future()
        pending_dom[req_id] = fut
        ok = await send_client_json({
            "type": "dom_action",
            "req_id": req_id,
            "action": action,
            "args": args if isinstance(args, dict) else {},
        })
        if not ok:
            pending_dom.pop(req_id, None)
            return {"ok": False, "error": "Browser disconnected."}
        try:
            return await asyncio.wait_for(fut, timeout=DOM_RPC_TIMEOUT_SECONDS)
        except asyncio.TimeoutError:
            pending_dom.pop(req_id, None)
            return {"ok": False, "error": f"DOM action '{action}' timed out."}

    async def send_client_json(payload: dict) -> bool:
        try:
            async with client_send_lock:
                await client_ws.send_json(payload)
            return True
        except Exception:
            stop_event.set()
            return False

    async def send_client_bytes(data: bytes) -> bool:
        try:
            async with client_send_lock:
                await client_ws.send_bytes(data)
            return True
        except Exception:
            stop_event.set()
            return False

    def record_line(role: str, text: str) -> None:
        clean = " ".join(str(text or "").split())
        if not clean:
            return
        entry = f"{role}: {clean[:220]}"
        if session_history and session_history[-1] == entry:
            return
        session_history.append(entry)
        if len(session_history) > 16:
            del session_history[:-16]

    async def pump_client():
        """Keep receiving from browser across Gemini reconnects so mic never drops."""
        nonlocal mic_muted, latest_context
        try:
            while not stop_event.is_set():
                msg = await asyncio.wait_for(client_ws.receive(), timeout=IDLE_TIMEOUT_SECONDS)
                if msg.get("type") == "websocket.disconnect":
                    stop_event.set()
                    return
                if msg.get("bytes"):
                    if not mic_muted:
                        if client_queue.full():
                            try:
                                client_queue.get_nowait()
                            except asyncio.QueueEmpty:
                                pass
                        client_queue.put_nowait({"kind": "audio", "bytes": msg["bytes"]})
                elif msg.get("text"):
                    try:
                        payload = json.loads(msg["text"])
                    except json.JSONDecodeError:
                        continue
                    kind = payload.get("type")
                    if kind == "stop":
                        stop_event.set()
                        return
                    if kind == "mic_muted":
                        mic_muted = bool(payload.get("muted"))
                    elif kind == "dom_result":
                        req_id = str(payload.get("req_id") or "")
                        fut = pending_dom.pop(req_id, None)
                        if fut and not fut.done():
                            res = payload.get("result")
                            fut.set_result(res if isinstance(res, dict) else {"ok": False, "error": "Invalid DOM result."})
                    elif kind == "ping":
                        await send_client_json({"type": "pong", "ts": payload.get("ts")})
                        rtt = payload.get("rtt_ms")
                        if isinstance(rtt, (int, float)) and rtt >= 0:
                            if net_health.report(rtt_ms=float(rtt)):
                                await send_client_json({"type": "network_status", "slow": net_health.slow})
                    elif kind == "context":
                        route = str(payload.get("route") or "").strip()[:120]
                        symbol = str(payload.get("symbol") or "").strip()[:32]
                        summary = " ".join(str(payload.get("summary") or "").split())[:4000]
                        parts = ["[PAGE CONTEXT]"]
                        if route:
                            parts.append(f"Route: {route}")
                        if symbol:
                            parts.append(f"Symbol: {symbol}")
                        if summary:
                            parts.append(f"Visible: {summary}")
                        latest_context = "\n".join(parts)
                        if not client_queue.full():
                            client_queue.put_nowait({"kind": "context", "text": latest_context})
                    elif kind == "text" and payload.get("text"):
                        if not client_queue.full():
                            client_queue.put_nowait({"kind": "text", "text": str(payload["text"])[:1000]})
        except asyncio.TimeoutError:
            await send_client_json({"type": "error", "message": "Session timed out due to inactivity."})
            stop_event.set()
        except (WebSocketDisconnect, Exception):
            stop_event.set()

    reader_task = asyncio.create_task(pump_client())

    try:
        while not stop_event.is_set():
            if reconnect_count > 0:
                await send_client_json({"type": "state", "state": "reconnecting"})

            ordered_keys = keys[key_start_idx:] + keys[:key_start_idx]
            gws = None
            auth_failures = 0
            last_auth_err = ""

            for idx, api_key in enumerate(ordered_keys):
                ws_url = f"{ws_base}?key={api_key}"
                try:
                    conn = await websockets.connect(
                        ws_url, open_timeout=12, close_timeout=5, max_size=None, ping_interval=None
                    )
                    await conn.send(setup_fast_vad if use_fast_vad else setup_basic)
                    setup_msg = json.loads(await asyncio.wait_for(conn.recv(), timeout=12))
                    if "setupComplete" not in setup_msg:
                        await conn.close()
                        raise RuntimeError(f"Gemini Live setup failed: {setup_msg}")
                    gws = conn
                    break
                except asyncio.CancelledError:
                    raise
                except Exception as exc:
                    exc_low = str(exc).lower()
                    if use_fast_vad and any(
                        tok in exc_low
                        for tok in (
                            "realtimeinputconfig",
                            "automaticactivitydetection",
                            "silencedurationms",
                            "endofspeechsensitivity",
                        )
                    ):
                        use_fast_vad = False
                        log.info("[VoiceLive] Fast VAD rejected; retrying with default VAD.")
                        try:
                            conn = await websockets.connect(
                                ws_url, open_timeout=12, close_timeout=5, max_size=None, ping_interval=None
                            )
                            await conn.send(setup_basic)
                            setup_msg = json.loads(await asyncio.wait_for(conn.recv(), timeout=12))
                            if "setupComplete" in setup_msg:
                                gws = conn
                                break
                            await conn.close()
                        except Exception:
                            pass
                    if any(
                        tok in exc_low
                        for tok in ("api key", "api_key_invalid", "permission_denied", "401", "403")
                    ):
                        auth_failures += 1
                        last_auth_err = str(exc)
                    log.warning("[VoiceLive] Key #%d connect failed: %s", idx + 1, exc)

            if gws is None:
                if stop_event.is_set():
                    break
                if reconnect_count == 0 and auth_failures >= len(ordered_keys):
                    await send_client_json({
                        "type": "error",
                        "message": f"Gemini rejected API key(s): {last_auth_err or 'Authentication failed'}",
                    })
                    break
                if len(keys) > 1:
                    key_start_idx = (key_start_idx + 1) % len(keys)
                reconnect_count += 1
                await asyncio.sleep(retry_delay)
                retry_delay = min(8.0, retry_delay * 1.5)
                continue

            session_start = time.monotonic()
            # Flush stale audio accumulated while reconnecting.
            while not client_queue.empty():
                try:
                    item = client_queue.get_nowait()
                    if item["kind"] == "context":
                        latest_context = item["text"]
                except asyncio.QueueEmpty:
                    break

            try:
                async with gws:
                    if reconnect_count == 0:
                        if latest_context:
                            await gws.send(json.dumps({
                                "clientContent": {
                                    "turns": [{"role": "user", "parts": [{"text": latest_context}]}],
                                    "turnComplete": False,
                                }
                            }))
                    else:
                        resume_lines = [
                            "[SESSION RESUMED]",
                            "Do NOT restart, greet again, or repeat completed actions.",
                        ]
                        if latest_context:
                            resume_lines.append(latest_context)
                        if session_history:
                            resume_lines.append("Recent conversation:")
                            resume_lines.extend(session_history[-12:])
                        await gws.send(json.dumps({
                            "clientContent": {
                                "turns": [{"role": "user", "parts": [{"text": "\n".join(resume_lines)}]}],
                                "turnComplete": False,
                            }
                        }))

                    await send_client_json({
                        "type": "ready",
                        "model": model,
                        "thread_id": thread_id,
                        "resumed": reconnect_count > 0,
                    })

                    ws_send_lock = asyncio.Lock()
                    tool_lock = asyncio.Lock()
                    tool_tasks: set[asyncio.Task] = set()
                    active_tools = 0
                    cancelled_tool_ids: set[str] = set()
                    reply_chunks: list[str] = []
                    turn_flushed = False
                    recent_replies: list[tuple[str, float]] = []

                    async def ws_send(payload: str) -> bool:
                        try:
                            async with ws_send_lock:
                                await gws.send(payload)
                            return True
                        except Exception:
                            return False

                    def is_dup_reply(cand_norm: str) -> bool:
                        nonlocal recent_replies
                        now_t = time.monotonic()
                        recent_replies = [(n, t) for n, t in recent_replies if (now_t - t) < 10.0]
                        if not cand_norm:
                            return True
                        for prev_norm, _ in recent_replies:
                            if cand_norm == prev_norm or prev_norm.startswith(cand_norm):
                                return True
                            if len(cand_norm) >= 24 and len(prev_norm) >= 24:
                                if SequenceMatcher(None, cand_norm, prev_norm).ratio() >= 0.88:
                                    return True
                        return False

                    async def emit_chunk(chunk: str):
                        nonlocal turn_flushed
                        reply_chunks.append(chunk)
                        cur_text = "".join(reply_chunks)
                        cur_norm = " ".join(cur_text.split()).lower()
                        if turn_flushed:
                            await send_client_json({"type": "reply", "text": cur_text, "done": False})
                            return
                        if is_dup_reply(cur_norm):
                            return
                        turn_flushed = True
                        await send_client_json({"type": "reply", "text": cur_text, "done": False})

                    async def finish_reply():
                        nonlocal turn_flushed, recent_replies
                        if not reply_chunks:
                            turn_flushed = False
                            return
                        cur_text = "".join(reply_chunks)
                        cur_norm = " ".join(cur_text.split()).lower()
                        is_dup = not turn_flushed and is_dup_reply(cur_norm)
                        if not is_dup:
                            await send_client_json({"type": "reply", "text": cur_text, "done": True})
                            if cur_norm:
                                recent_replies.append((cur_norm, time.monotonic()))
                                if len(recent_replies) > 8:
                                    recent_replies = recent_replies[-8:]
                                record_line("ASSISTANT", cur_text)
                        reply_chunks.clear()
                        turn_flushed = False

                    async def run_tool_call(tool_call: dict):
                        nonlocal active_tools
                        fcs = tool_call.get("functionCalls") or []
                        if not fcs:
                            return
                        responses = []
                        active_tools += 1
                        try:
                            async with tool_lock:
                                for fc in fcs:
                                    fc_id = fc.get("id")
                                    if fc_id and fc_id in cancelled_tool_ids:
                                        continue
                                    name = fc.get("name")
                                    args = fc.get("args") or {}
                                    status_text = _describe_tool_action(str(name or ""), args)
                                    await send_client_json({
                                        "type": "tool_start",
                                        "status": status_text,
                                        "tool": name,
                                        "show_caption": name == "ask_aegis",
                                    })
                                    if name in DOM_TOOLS:
                                        dom_res = await call_dom_action(name, args)
                                        record_line("DOM", f"{name}({json.dumps(args)[:80]}) -> {'ok' if dom_res.get('ok') else 'fail'}")
                                        responses.append({"id": fc_id, "name": name, "response": {"result": dom_res}})
                                    elif name == "ask_aegis":
                                        query = str(args.get("query") or "").strip()
                                        try:
                                            with trading_login(client_ws, uid):
                                                text_reply = await asyncio.to_thread(
                                                    run_aegis_fn, query, thread_id, uid, display_name
                                                )
                                            result_val = str(text_reply or "Done.")[:3500]
                                        except Exception as tool_err:
                                            log.warning("[VoiceLive] ask_aegis failed: %s", tool_err)
                                            result_val = "I could not complete that request. Please try again."
                                        responses.append({"id": fc_id, "name": name, "response": {"result": result_val}})
                                    elif name == "navigate_app":
                                        raw_path = str(args.get("path") or "")
                                        path = _normalize_route(raw_path)
                                        if path:
                                            label = str(args.get("label") or path)[:60]
                                            raw_tab = str(args.get("tab") or "").strip()
                                            allowed_tabs = {"Explore", "Holdings", "Positions", "Orders"}
                                            tab = raw_tab if path == "/dashboard" and raw_tab in allowed_tabs else ""
                                            nav_msg = {"type": "navigate", "path": path, "label": label}
                                            if tab:
                                                nav_msg["tab"] = tab
                                            await send_client_json(nav_msg)
                                            record_line("NAV", f"Opened {label} ({path}{f'#{tab}' if tab else ''})")
                                            responses.append({
                                                "id": fc_id,
                                                "name": name,
                                                "response": {
                                                    "result": {
                                                        "ok": True,
                                                        "path": path,
                                                        **({"tab": tab} if tab else {}),
                                                        "next_step": "Call dom_snapshot to read the loaded screen before calling ask_aegis.",
                                                    }
                                                },
                                            })
                                        else:
                                            responses.append({
                                                "id": fc_id,
                                                "name": name,
                                                "response": {"result": {"ok": False, "error": "Unsupported route."}},
                                            })
                                    elif name == "end_call":
                                        responses.append({
                                            "id": fc_id,
                                            "name": name,
                                            "response": {"result": {"ok": True, "closing": True}},
                                        })
                                        await ws_send(json.dumps({"toolResponse": {"functionResponses": responses}}))
                                        await send_client_json({"type": "end_call"})
                                        stop_event.set()
                                        return
                        finally:
                            active_tools = max(0, active_tools - 1)
                            if active_tools == 0:
                                await send_client_json({"type": "tool_end"})
                        responses = [r for r in responses if not (r.get("id") and r["id"] in cancelled_tool_ids)]
                        if responses:
                            await ws_send(json.dumps({"toolResponse": {"functionResponses": responses}}))

                    async def forward_to_gemini():
                        while not stop_event.is_set():
                            try:
                                item = await asyncio.wait_for(client_queue.get(), timeout=0.5)
                            except asyncio.TimeoutError:
                                continue
                            if item["kind"] == "audio":
                                t0 = time.monotonic()
                                ok = await ws_send(json.dumps({
                                    "realtimeInput": {
                                        "audio": {
                                            "data": base64.b64encode(item["bytes"]).decode("ascii"),
                                            "mimeType": "audio/pcm;rate=16000",
                                        }
                                    }
                                }))
                                if not ok:
                                    return
                                if (time.monotonic() - t0) >= STALL_SEND_SECONDS:
                                    if net_health.report(stall=True):
                                        await send_client_json({"type": "network_status", "slow": True})
                            elif item["kind"] == "context":
                                ok = await ws_send(json.dumps({
                                    "clientContent": {
                                        "turns": [{"role": "user", "parts": [{"text": item["text"]}]}],
                                        "turnComplete": False,
                                    }
                                }))
                                if not ok:
                                    return
                            elif item["kind"] == "text":
                                record_line("YOU", item["text"])
                                ok = await ws_send(json.dumps({
                                    "clientContent": {
                                        "turns": [{"role": "user", "parts": [{"text": item["text"]}]}],
                                        "turnComplete": True,
                                    }
                                }))
                                if not ok:
                                    return

                    async def forward_from_gemini():
                        async for raw in gws:
                            msg = json.loads(raw)
                            tcc = msg.get("toolCallCancellation")
                            if tcc:
                                for cid in tcc.get("ids") or []:
                                    cancelled_tool_ids.add(cid)

                            tool_call = msg.get("toolCall")
                            if tool_call:
                                task = asyncio.create_task(run_tool_call(tool_call))
                                tool_tasks.add(task)
                                task.add_done_callback(tool_tasks.discard)
                                continue

                            sc = msg.get("serverContent") or {}
                            if sc.get("interrupted"):
                                await finish_reply()
                                await send_client_json({"type": "interrupted"})

                            in_tx = (sc.get("inputTranscription") or {}).get("text")
                            if in_tx:
                                record_line("YOU", in_tx)
                                if _is_cancel_utterance(in_tx):
                                    recent_replies.clear()

                            for part in (sc.get("modelTurn") or {}).get("parts") or []:
                                inline = part.get("inlineData") or {}
                                data = inline.get("data")
                                if data:
                                    await send_client_bytes(base64.b64decode(data))

                            out_tx = (sc.get("outputTranscription") or {}).get("text")
                            if out_tx:
                                await emit_chunk(out_tx)

                            if sc.get("turnComplete"):
                                await finish_reply()
                                await send_client_json({"type": "turn_complete"})

                    async def watch_stop():
                        await stop_event.wait()

                    tasks = [
                        asyncio.create_task(forward_to_gemini()),
                        asyncio.create_task(forward_from_gemini()),
                        asyncio.create_task(watch_stop()),
                    ]
                    done, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
                    for t in pending:
                        t.cancel()
                    for t in list(tool_tasks):
                        t.cancel()
                    await asyncio.gather(*tasks, *tool_tasks, return_exceptions=True)
                    for t in done:
                        if not t.cancelled() and t.exception():
                            log.warning("[VoiceLive] Relay task ended: %s", t.exception())
            except websockets.exceptions.ConnectionClosed:
                pass
            except Exception as exc:
                log.warning("[VoiceLive] Session loop error: %s", exc)

            if stop_event.is_set():
                break

            uptime = time.monotonic() - session_start
            retry_delay = 0.8 if uptime > 15.0 else min(8.0, retry_delay * 1.5)
            if uptime < 15.0 and len(keys) > 1:
                key_start_idx = (key_start_idx + 1) % len(keys)
            reconnect_count += 1
            await asyncio.sleep(retry_delay)
    except WebSocketDisconnect:
        pass
    except Exception as exc:
        log.warning("[VoiceLive] Fatal session error: %s", exc)
        await send_client_json({"type": "error", "message": f"Voice connection error: {type(exc).__name__}"})
    finally:
        stop_event.set()
        cancel_pending_dom()
        reader_task.cancel()
        try:
            await reader_task
        except (asyncio.CancelledError, Exception):
            pass
        try:
            await client_ws.close()
        except Exception:
            pass
