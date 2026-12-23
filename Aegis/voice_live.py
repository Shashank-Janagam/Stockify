"""
Taara — Gemini Live WebSocket relay.

Relays browser audio (16kHz mono int16 PCM) <-> Gemini Live BidiGenerateContent
(24kHz mono int16 PCM), keeping all Gemini API keys strictly server-side and
rotating them with next_gemini_key().

Gives Gemini Live a single function tool: `ask_aegis(query)` which invokes the
existing AEGIS adaptive_graph so voice commands can inspect live prices,
portfolio, strategies, autonomous agents, alerts, and trade proposals.
"""

import asyncio
import base64
import json
import os
import uuid
import logging
from typing import Callable, Optional

import requests
import websockets
from fastapi import WebSocket, WebSocketDisconnect

from trading_context import trading_login
from models.llm_factory import gemini_keys, next_gemini_key

log = logging.getLogger(__name__)

GEMINI_LIVE_MODEL = os.getenv("GEMINI_LIVE_MODEL", "gemini-live-1").strip() or "gemini-live-1"
GEMINI_LIVE_VOICE = os.getenv("GEMINI_LIVE_VOICE", "Aoede").strip() or "Aoede"
AVAILABLE_VOICES = {
    "Aoede",
    "Kore",
    "Leda",
    "Zephyr",
    "Puck",
    "Charon",
    "Fenrir",
    "Orus",
}
PERSONA_PROMPTS = {
    "balanced": "Style: Warm, clear, and concise (1-3 spoken sentences).",
    "mentor": "Style: Patient trading mentor. Explain market terms, indicators, and order options simply and step-by-step for a learner.",
    "pro": "Style: Crisp trading-desk assistant. Lead with key numbers, percentages, and levels in as few words as possible.",
    "risk": "Style: Risk-first coach. Always highlight downside risk, stop-loss placement, and sensible position sizing before suggesting next steps.",
}
MAX_VOICE_INSTRUCTIONS_LEN = 600
IDLE_TIMEOUT_SECONDS = 180

ASK_AEGIS_TOOL = {
    "functionDeclarations": [
        {
            "name": "ask_aegis",
            "description": (
                "Execute any PaperBull/Stockify task through AEGIS: live NSE/BSE stock quotes, "
                "portfolio holdings & P&L, technical indicators, market news, strategy creation/backtesting, "
                "autonomous trading agents, price alerts, and trade proposals or confirmations."
            ),
            "parameters": {
                "type": "OBJECT",
                "properties": {
                    "query": {
                        "type": "STRING",
                        "description": (
                            "The user's request phrased clearly for AEGIS. "
                            "Use the exact spoken company name (e.g. 'Amber Enterprises', 'HDFC Bank', 'TCS') — "
                            "never guess or abbreviate ticker symbols. Preserve the user's exact order side, quantity and product type. "
                            "For an explicit spoken confirmation or cancellation of a pending proposal, send exactly yes or no."
                        ),
                    }
                },
                "required": ["query"],
            },
        }
    ]
}

SYSTEM_INSTRUCTION = (
    "You are Taara, the real-time voice assistant for PaperBull (Indian stock market paper trading). "
    "Speak naturally, warmly, and concisely — keep replies short (1-3 sentences) since they are spoken aloud. "
    "For ANY PaperBull market data, stock price, portfolio, holding, P&L, indicator, news, strategy, alert, autonomous agent, "
    "or buy/sell/order request, ALWAYS call the `ask_aegis` tool first and summarize the result accurately. "
    "You are also welcome to talk naturally about any other topic the user brings up (general knowledge, technology, coding, weather, sports, current events, or casual conversation). "
    "For up-to-date general web questions outside PaperBull, use Google Search and answer concisely in your own words. "
    "When passing a stock to `ask_aegis`, ALWAYS use the company's full spoken name (never invent or guess ticker symbols like 'AUTOMBER'); "
    "if you're not sure which stock the user said, ask them to repeat the company name briefly. "
    "If the user shares their screen, visually inspect what is shown (charts, indicators, order panels, holdings, buttons, errors) "
    "and use that information to resolve the user's request. Give navigation instructions only when explicitly asked how to use the UI. "
    "For an instruction to buy or sell shares, use ask_aegis to prepare a spoken order proposal, including the exact company, share quantity and product type. "
    "If either company or quantity is unclear, ask the user. Never ask them to click Buy or Sell or open an order panel to execute a voice request. "
    "Read the returned proposal aloud and wait for an explicit spoken confirmation or cancellation. "
    "Only after the user explicitly confirms or cancels, send exactly 'yes' or 'no' respectively to ask_aegis. "
    "Do not confirm on the user's behalf. Report the resulting order status accurately. "
    "Right before calling `ask_aegis`, ALWAYS speak one brief natural status line (2-5 words) matching what you are doing — "
    "for example: 'Getting your balance...', 'Checking the indices...', 'Saving your strategy...', "
    "'Checking your portfolio...', 'Fetching that stock price...', 'Scanning the latest news...', or 'Checking your alerts...'. "
    "Then, once `ask_aegis` returns, immediately share the concise spoken answer. "
    "Never invent prices, balances, or order outcomes. "
    "For trade proposals returned by `ask_aegis`, clearly ask the user to say 'yes' to confirm before calling `ask_aegis` again with 'yes'."
)


def _friendly_tool_status(query: str) -> str:
    q = (query or "").lower()
    if any(k in q for k in ("balance", "wallet", "cash", "funds", "margin")):
        return "Getting your balance..."
    if any(k in q for k in ("index", "indices", "nifty", "sensex", "banknifty")):
        return "Getting the indices..."
    if any(k in q for k in ("save", "saving", "create strategy", "build strategy")) and "strategy" in q:
        return "Saving your strategy..."
    if "backtest" in q:
        return "Running backtest..."
    if "strategy" in q:
        return "Working on your strategy..."
    if any(k in q for k in ("holding", "portfolio", "position", "p&l", "pnl", "profit", "loss")):
        return "Checking your portfolio..."
    if any(k in q for k in ("buy", "purchase")):
        return "Preparing buy order..."
    if "sell" in q:
        return "Preparing sell order..."
    if any(k in q for k in ("alert", "monitor", "watch")):
        return "Updating your alerts..."
    if "news" in q or "announcement" in q:
        return "Scanning the latest news..."
    if "agent" in q:
        return "Checking your agents..."
    if any(k in q for k in ("price", "quote", "ltp")):
        return "Fetching live price..."
    return "Checking with AEGIS..."


def _voice_user(session: str) -> dict:
    if not session or not all(c.isalnum() or c in ".-_" for c in session):
        return {}
    backend = os.getenv("STOCKIFY_API_URL", "http://127.0.0.1:4000").rstrip("/")
    try:
        response = requests.get(
            f"{backend}/api/login/checkLogin", cookies={"session": session},
            timeout=5, allow_redirects=False,
        )
        data = response.json() if response.status_code == 200 else {}
        return (data.get("user") or {}) if data.get("status") == "active" else {}
    except (requests.RequestException, ValueError):
        return {}


async def handle_voice_websocket(
    client_ws: WebSocket,
    *,
    run_aegis_fn: Callable,
    extract_text_fn: Callable,
):
    await client_ws.accept()

    allowed_origins = {
        "https://stockifyindia.app", "https://www.stockifyindia.app",
        "https://stockify-india.vercel.app", "https://api.stockifyindia.app",
        *(f"http://{host}:{port}" for host in ("localhost", "127.0.0.1") for port in (5173, 5174, 3000)),
        *(origin.strip() for origin in os.getenv("TAARA_ALLOWED_ORIGINS", "").split(",") if origin.strip()),
    }
    if client_ws.headers.get("origin") not in allowed_origins:
        await client_ws.close(code=1008)
        return
    user = await asyncio.to_thread(_voice_user, client_ws.cookies.get("session", ""))
    uid = user.get("uid") or user.get("sub")
    if not uid:
        await client_ws.send_json({"type": "error", "message": "Please sign in again to talk to Taara."})
        await client_ws.close(code=1008)
        return
    display_name = user.get("name") or "Trader"
    thread_id = (client_ws.query_params.get("thread_id") or "").strip() or f"voice-{uuid.uuid4().hex[:12]}"
    model = GEMINI_LIVE_MODEL
    req_voice = (client_ws.query_params.get("voice") or "").strip()
    voice_name = req_voice if req_voice in AVAILABLE_VOICES else GEMINI_LIVE_VOICE
    if voice_name not in AVAILABLE_VOICES:
        voice_name = "Aoede"

    req_persona = (client_ws.query_params.get("persona") or "").strip().lower()
    persona_key = req_persona if req_persona in PERSONA_PROMPTS else "balanced"
    custom_instructions = (client_ws.query_params.get("instructions") or "").strip()[:MAX_VOICE_INSTRUCTIONS_LEN]

    effective_instruction = f"{SYSTEM_INSTRUCTION}\n\n{PERSONA_PROMPTS[persona_key]}"
    if custom_instructions:
        effective_instruction += f"\n\nUser voice preferences (follow these while keeping all safety rules):\n{custom_instructions}"

    keys = gemini_keys()
    if not keys:
        await client_ws.send_json({"type": "error", "message": "No Gemini API keys configured on Aegis server."})
        await client_ws.close(code=1011)
        return

    api_key = next_gemini_key()
    gemini_url = (
        "wss://generativelanguage.googleapis.com/ws/"
        "google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent"
        f"?key={api_key}"
    )

    try:
        async with websockets.connect(gemini_url, open_timeout=10, close_timeout=5, max_size=None) as gws:
            await gws.send(json.dumps({
                "setup": {
                    "model": f"models/{model}",
                    "generationConfig": {
                        "responseModalities": ["AUDIO"],
                        "speechConfig": {
                            "voiceConfig": {
                                "prebuiltVoiceConfig": {"voiceName": voice_name}
                            }
                        },
                    },
                    "systemInstruction": {"parts": [{"text": effective_instruction}]},
                    "tools": [ASK_AEGIS_TOOL, {"googleSearch": {}}],
                    "inputAudioTranscription": {},
                    "outputAudioTranscription": {},
                }
            }))

            setup_raw = await asyncio.wait_for(gws.recv(), timeout=12)
            setup_msg = json.loads(setup_raw)
            if "setupComplete" not in setup_msg:
                await client_ws.send_json({"type": "error", "message": "Gemini Live setup failed."})
                await client_ws.close(code=1011)
                return

            if client_ws.query_params.get("greet") != "0":
                await gws.send(json.dumps({
                    "realtimeInput": {
                        "text": "Greet the user now. Say only: Hi, I'm Taara, your PaperBull assistant. How can I help? Do not use tools."
                    }
                }))

            await client_ws.send_json({
                "type": "ready",
                "model": model,
                "voice": voice_name,
                "thread_id": thread_id,
            })

            last_activity = asyncio.get_running_loop().time()

            async def client_to_gemini():
                nonlocal last_activity
                while True:
                    msg = await asyncio.wait_for(client_ws.receive(), timeout=IDLE_TIMEOUT_SECONDS)
                    last_activity = asyncio.get_running_loop().time()

                    if msg.get("type") == "websocket.disconnect":
                        break

                    if msg.get("bytes"):
                        pcm_b64 = base64.b64encode(msg["bytes"]).decode("ascii")
                        await gws.send(json.dumps({
                            "realtimeInput": {
                                "audio": {
                                    "data": pcm_b64,
                                    "mimeType": "audio/pcm;rate=16000",
                                }
                            }
                        }))
                    elif msg.get("text"):
                        try:
                            payload = json.loads(msg["text"])
                        except json.JSONDecodeError:
                            continue
                        kind = payload.get("type")
                        if kind == "text" and payload.get("text"):
                            await gws.send(json.dumps({
                                "clientContent": {
                                    "turns": [{"role": "user", "parts": [{"text": str(payload["text"])}]}],
                                    "turnComplete": True,
                                }
                            }))
                        elif kind == "image" and payload.get("data"):
                            await gws.send(json.dumps({
                                "realtimeInput": {
                                    "video": {
                                        "data": str(payload["data"]),
                                        "mimeType": str(payload.get("mimeType") or "image/jpeg"),
                                    }
                                }
                            }))
                        elif kind == "stop":
                            break

            tool_tasks: set[asyncio.Task] = set()

            async def _execute_tool_call(tool_call: dict):
                responses = []
                for fc in tool_call.get("functionCalls") or []:
                    fc_id = fc.get("id")
                    name = fc.get("name")
                    args = fc.get("args") or {}
                    if name == "ask_aegis":
                        query = str(args.get("query") or "").strip()
                        status_label = _friendly_tool_status(query)
                        await client_ws.send_json({"type": "tool_start", "query": query, "status": status_label})
                        try:
                            with trading_login(client_ws, uid):
                                text_reply = await asyncio.to_thread(
                                    run_aegis_fn, query, thread_id, uid, display_name,
                                )
                            text_reply = str(text_reply or "Done.")[:3500]
                        except Exception as tool_err:
                            log.warning("[VoiceLive] ask_aegis failed: %s", tool_err)
                            text_reply = "I could not complete that request. Please try again."
                        await client_ws.send_json({"type": "tool_end", "query": query, "result": text_reply})
                        responses.append({
                            "id": fc_id,
                            "name": name,
                            "response": {"result": text_reply},
                        })
                if responses:
                    await gws.send(json.dumps({"toolResponse": {"functionResponses": responses}}))

            async def gemini_to_client():
                nonlocal last_activity
                async for raw in gws:
                    last_activity = asyncio.get_running_loop().time()
                    msg = json.loads(raw)

                    # 1. Tool calls -> run in background so audio frames keep streaming smoothly
                    tool_call = msg.get("toolCall")
                    if tool_call:
                        t = asyncio.create_task(_execute_tool_call(tool_call))
                        tool_tasks.add(t)
                        t.add_done_callback(tool_tasks.discard)
                        continue

                    sc = msg.get("serverContent") or {}
                    if sc.get("interrupted"):
                        await client_ws.send_json({"type": "interrupted"})

                    in_tx = (sc.get("inputTranscription") or {}).get("text")
                    if in_tx:
                        await client_ws.send_json({"type": "user_transcript", "text": in_tx})

                    model_turn = sc.get("modelTurn") or {}
                    for part in model_turn.get("parts") or []:
                        inline = part.get("inlineData") or {}
                        data = inline.get("data")
                        if data:
                            await client_ws.send_bytes(base64.b64decode(data))

                    out_tx = (sc.get("outputTranscription") or {}).get("text")
                    if out_tx:
                        await client_ws.send_json({"type": "ai_transcript", "text": out_tx})

                    if sc.get("turnComplete"):
                        await client_ws.send_json({"type": "turn_complete"})

            c2g = asyncio.create_task(client_to_gemini())
            g2c = asyncio.create_task(gemini_to_client())
            done, pending = await asyncio.wait({c2g, g2c}, return_when=asyncio.FIRST_COMPLETED)
            for task in pending:
                task.cancel()
            for task in list(tool_tasks):
                task.cancel()
            for task in done:
                exc = task.exception() if not task.cancelled() else None
                if isinstance(exc, asyncio.TimeoutError):
                    try:
                        await client_ws.send_json({"type": "error", "message": "Voice session timed out due to inactivity."})
                    except Exception:
                        pass
                elif exc and not isinstance(exc, (WebSocketDisconnect, websockets.exceptions.ConnectionClosed)):
                    log.warning("[VoiceLive] Task error: %s", exc)
    except WebSocketDisconnect:
        pass
    except Exception as e:
        log.warning("[VoiceLive] Session error: %s", e)
        try:
            await client_ws.send_json({"type": "error", "message": f"Voice connection error: {type(e).__name__}"})
        except Exception:
            pass
    finally:
        try:
            await client_ws.close()
        except Exception:
            pass
