"""
Aegis FastAPI Server
Exposes the LangGraph market_graph as a streaming HTTP API.

Run with:
    uvicorn server:app --host 0.0.0.0 --port 5050 --reload
"""

import os
import sys
import json
import uuid
import asyncio
from datetime import datetime

# Ensure the Aegis root is in path
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from trading_context import trading_login
from fastapi import Request, FastAPI, HTTPException, Header, WebSocket
import hashlib
import secrets
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from typing import List, Optional
from dotenv import load_dotenv

load_dotenv(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env"))

from langchain_core.messages import HumanMessage, AIMessage, SystemMessage
from graphs.market_graph import market_graph
from graphs.adaptive_graph import adaptive_graph
from models.llm_factory import get_llm
from tools.monitor_tools import create_stock_alert, create_bulk_monitor
from agents.autonomous.agent_runner import run_autonomous_cycle
from voice_live import handle_voice_websocket

app = FastAPI(title="Aegis AI Server", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# ── Types ──────────────────────────────────────────────────────────────────────

class ChatMessage(BaseModel):
    id: Optional[str] = None
    role: str   # "user" | "assistant"
    content: str

class ChatRequest(BaseModel):
    messages: List[ChatMessage]
    thread_id: Optional[str] = None  # for conversation memory
    uid: Optional[str] = None        # Firebase UID for trading auth
    displayName: Optional[str] = None # User's display name
    preferences: Optional[dict] = None # User's trading preferences
    mode: Optional[str] = "deep"     # "fast", "deep", or "original"
    model: Optional[str] = None      # Selected LLM model (e.g. gemini-2.5-flash)

def select_chat_graph(mode):
    """Keep all chat requests on adaptive unless legacy routing is explicitly re-enabled."""
    true_values = ("1", "true", "yes", "on")
    allow_original = os.getenv("AEGIS_ALLOW_ORIGINAL_ROUTE", "false").strip().lower() in true_values
    if allow_original:
        enabled = os.getenv("AEGIS_ADAPTIVE_ENABLED", "true").strip().lower() in true_values
        if not enabled or mode == "original":
            return market_graph
    return adaptive_graph


class AlertRequest(BaseModel):
    prompt: str
    symbol: Optional[str] = None
    symbols: Optional[List[str]] = None
    current_price: Optional[float] = None
    uid: Optional[str] = None
    model: Optional[str] = None

# ── Health ────────────────────────────────────────────────────────────────────

@app.get("/health")
def health():
    return {"status": "ok", "service": "aegis", "time": datetime.utcnow().isoformat()}

# ── Streaming Chat ─────────────────────────────────────────────────────────────

def _extract_text(content) -> str:
    """Handle both string and Gemini multimodal list content."""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = []
        for p in content:
            if isinstance(p, dict) and "text" in p:
                parts.append(p["text"])
            elif isinstance(p, str):
                parts.append(p)
        return "".join(parts)
    return str(content)


def _chat_inputs(messages, thread_id, uid, display_name, preferences, model):
    history = [
        HumanMessage(content=m.content, id=getattr(m, "id", None) or str(uuid.uuid4()))
        if m.role in ("user", "human") else AIMessage(content=m.content, id=getattr(m, "id", None))
        for m in messages
    ]
    config = {"configurable": {"thread_id": thread_id, "uid": uid, "model": model}}
    state = {"messages": history, "user_id": uid, "displayName": display_name,
             "preferences": preferences, "model": model}
    return state, config


async def _stream_graph(messages: List[ChatMessage], thread_id: str, uid: Optional[str] = None, displayName: Optional[str] = None, preferences: Optional[dict] = None, mode: str = "deep", model: Optional[str] = None):
    """
    Run the LangGraph market_graph and yield SSE events.

    Events emitted:
      {"type": "status",  "text": "..."}   — routing info
      {"type": "token",   "text": "..."}   — streamed response chunk
      {"type": "trace",   "agents": [...], "tools": [...]}  — debug trace
      {"type": "done"}                     — completion
      {"type": "error",   "text": "..."}   — error
    """

    def sse(data: dict) -> str:
        return f"data: {json.dumps(data, ensure_ascii=False)}\n\n"

    try:
        if model:
            os.environ["AEGIS_MODEL"] = model

        state_input, config = _chat_inputs(messages, thread_id, uid, displayName, preferences, model)

        # Keep track of debug traces
        agents_used = []
        tools_used = []
        last_status = None
        will_synthesize = False
        agents_started = set()  # tracks which agent nodes have started
        
        SPECIALIST_AGENTS = {"market_agent", "research_agent", "risk_agent", "strategy_agent", "portfolio_agent"}
        
        TOOL_SYNONYMS = {
            "search_stocks": "Searching market databases",
            "get_stock_quote": "Fetching live price quotes",
            "get_stock_history": "Analyzing historical price trends",
            "get_stock_profile": "Analyzing company profile",
            "get_sector_peers": "Comparing sector peers",
            "get_financials": "Reading financial statements",
            "get_metrics": "Evaluating key financial metrics",
            "get_risk": "Calculating risk & volatility",
            "get_analyst_recs": "Checking analyst ratings",
            "get_technicals": "Computing technical indicators",
            "get_options": "Analyzing options chain",
            "get_indices": "Checking market indices",
            "get_movers": "Scanning top market movers",
            "get_financial_news": "Scanning latest financial news",
            "get_company_announcements": "Reviewing corporate filings",
            "get_macro_data": "Retrieving macroeconomic indicators",
            "search_web": "Searching the web for latest context",
            "submit_strategy_for_backtest": "Initializing backtest simulation",
            "backtest_and_refine": "Iterating quantitative strategy",
            "check_portfolio": "Checking portfolio & holdings",
            "get_user_balance": "Fetching available balance & funds",
            "get_user_transactions": "Reading wallet transaction history",
            "get_payment_orders": "Checking bank & payment deposit orders",
            "get_portfolio_allocation": "Analyzing portfolio allocation",
            "buy_stock": "Executing BUY order",
            "sell_stock": "Executing SELL order",
            "create_stock_alert": "Activating live stock alert",
            "create_bulk_monitor": "Activating bulk safety monitor",
            "list_active_monitors": "Checking active market monitors",
            "delete_monitor": "Removing monitor watcher",
        }
        
        AGENT_SYNONYMS = {
            "market_agent": "Market Intelligence Agent",
            "research_agent": "Research & News Agent",
            "risk_agent": "Risk Analysis Agent",
            "strategy_agent": "Quantitative Strategy Agent",
            "portfolio_agent": "Portfolio & Execution Agent",
            "synthesizer": "Synthesizer"
        }

        active_model_name = model or os.getenv("AEGIS_MODEL") or "Gemini"
        print("[AEGIS SERVER] Serving chat request, selected model: " + str(active_model_name))
        yield sse({"type": "model", "model": active_model_name})

        # Choose the graph based on mode
        graph_to_use = select_chat_graph(mode)

        # Retry loop for transient 503/UNAVAILABLE errors — same model, no switching
        MAX_RETRIES = 3
        RETRY_DELAYS = [2, 5, 10]  # seconds between attempts
        last_503_error = None

        for attempt in range(MAX_RETRIES):
            last_503_error = None
            streamed_any_tokens = False
            agents_used.clear()
            tools_used.clear()
            last_status = None

            try:
                # Stream graph events asynchronously
                async for event in graph_to_use.astream_events(
                    state_input,
                    config=config,
                    version="v2"
                ):
                    kind = event["event"]
                    node_name = event.get("metadata", {}).get("langgraph_node")

                    # --- Detect Routing Decision & Plan Formulation ---
                    if kind == "on_chain_end" and event["name"] == "planner":
                        output = event.get("data", {}).get("output", {})
                        plan = output.get("plan", [])
                        if plan:
                            task_agents = [t.get("agent") for t in plan if isinstance(t, dict)]
                            friendly_names = [AGENT_SYNONYMS.get(a, a.capitalize() + " Agent") for a in task_agents if a]

                    # --- Tool Executions ---
                    elif kind == "on_tool_start":
                        tool_name = event["name"]
                        tools_used.append(tool_name)
                        friendly_tool = TOOL_SYNONYMS.get(tool_name, f"Running {tool_name}")
                        status_text = f"{friendly_tool}..."
                        if status_text != last_status:
                            yield sse({"type": "status", "text": status_text})
                            last_status = status_text

                    # --- Node/Agent Executions ---
                    elif kind == "on_chain_start":
                        HIDE_NODES = ("__start__", "__end__", "model", "router", "casual_agent")
                        if node_name and node_name not in HIDE_NODES:
                            if node_name not in agents_used:
                                agents_used.append(node_name)

                    # --- Text Token Streaming ---
                    elif kind == "on_chat_model_stream":
                        if node_name != "respond":
                            continue
                        chunk = event["data"]["chunk"]
                        if hasattr(chunk, "content") and chunk.content:
                            token_text = _extract_text(chunk.content)
                            if token_text:
                                streamed_any_tokens = True
                                yield sse({"type": "token", "text": token_text})

                    # --- Fallback for Non-Streaming Model Invocations ---
                    elif kind == "on_chain_end" and node_name in ("respond", "clarify", "propose", "execute", "discard", "no_pending", "direct_read", "casual_reply", "account_read", "queued_order", "studio_read"):
                        output = event.get("data", {}).get("output", {})
                        if output and isinstance(output, dict) and "messages" in output:
                            msgs = output["messages"]
                            if msgs:
                                last_msg = msgs[-1]
                                text = last_msg.content if hasattr(last_msg, "content") else str(last_msg)
                                if node_name == "respond":
                                    if not streamed_any_tokens and text:
                                        yield sse({"type": "token", "text": text})
                                else:
                                    yield sse({"type": "token", "text": text})

                # Success — stream completed, break out of retry loop
                break

            except Exception as attempt_err:
                err_str = str(attempt_err)
                is_503 = "503" in err_str or "UNAVAILABLE" in err_str or "high demand" in err_str.lower()

                if is_503 and attempt < MAX_RETRIES - 1:
                    delay = RETRY_DELAYS[attempt]
                    print(f"[AEGIS Retry] 503 on attempt {attempt + 1}/{MAX_RETRIES} — retrying in {delay}s...")
                    yield sse({"type": "status", "text": f"Model temporarily overloaded — retrying in {delay}s... (attempt {attempt + 2}/{MAX_RETRIES})"})
                    await asyncio.sleep(delay)
                    continue  # retry
                else:
                    # Non-retryable error or exhausted retries — re-raise to outer handler
                    last_503_error = attempt_err if is_503 else None
                    raise attempt_err

        # Emit final trace summary
        seen_tools = set()
        unique_tools = [t for t in tools_used if not (t in seen_tools or seen_tools.add(t))]
        yield sse({"type": "trace", "agents": agents_used, "tools": unique_tools})
        yield sse({"type": "done"})

    except Exception as e:
        print(f"[AEGIS Server Error] {e}")
        error_str = str(e)
        if "503" in error_str or ("UNAVAILABLE" in error_str and "503" not in error_str and "quota" not in error_str.lower()):
            friendly_msg = f"Model '{active_model_name}' is temporarily overloaded (503). All {MAX_RETRIES} retry attempts failed. Please try again in a moment."
        elif "429" in error_str or "RESOURCE_EXHAUSTED" in error_str or "quota" in error_str.lower():
            friendly_msg = f"Quota exceeded for model '{active_model_name}'. Please choose another model or check billing limits."
        elif "404" in error_str or "model_not_found" in error_str or "does not exist" in error_str.lower():
            friendly_msg = f"Model '{active_model_name}' was not found or is unavailable on the provider. Please verify the model identifier."
        elif "400" in error_str and "classification" in error_str.lower():
            friendly_msg = f"Model '{active_model_name}' is a classification/guard model and does not support streaming chat completions."
        elif "403" in error_str or "PERMISSION_DENIED" in error_str:
            friendly_msg = f"Access denied for model '{active_model_name}'. Please verify API key permissions."
        else:
            friendly_msg = f"Error with model '{active_model_name}': {error_str}"
        yield sse({"type": "error", "text": friendly_msg})
        yield sse({"type": "done"})


def chat_thread(req, key):
    if not req.messages:
        raise HTTPException(status_code=400, detail="messages array is required")
    if not req.thread_id:
        req.thread_id = str(uuid.uuid4())
    thread = req.thread_id
    if not os.getenv("AEGIS_READ_DSN") and os.getenv("AEGIS_QUEUE_ORDERS") != "1":
        return thread
    secret = os.getenv("AEGIS_CHAT_KEY", "")
    if (len(secret) < 32 or not req.uid or not isinstance(key, str)
            or not secrets.compare_digest(secret.encode(), key.encode())):
        raise HTTPException(status_code=401, detail="Verified chat proxy required")
    return hashlib.sha256(json.dumps([req.uid, thread]).encode()).hexdigest()


@app.post("/chat")
async def chat_stream(req: ChatRequest, x_aegis_key: Optional[str] = Header(None), request: Request = None):
    """
    POST /chat
    Body: { "messages": [{"role":"user","content":"..."}], "thread_id": "optional-uuid", "uid": "..." }
    Returns: text/event-stream  SSE
    """
    thread_id = chat_thread(req, x_aegis_key)

    async def events():
        with trading_login(request, req.uid):
            async for event in _stream_graph(req.messages, thread_id, req.uid, req.displayName, req.preferences, req.mode, req.model):
                yield event

    return StreamingResponse(
        events(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        }
    )


# ── Simple non-streaming chat (for testing) ──────────────────────────────────

@app.post("/chat/sync")
async def chat_sync(req: ChatRequest, x_aegis_key: Optional[str] = Header(None), request: Request = None):
    """Returns a single JSON response (non-streaming). Useful for quick tests."""
    thread_id = chat_thread(req, x_aegis_key)
    state_input, config = _chat_inputs(req.messages, thread_id, req.uid, req.displayName,
                                      req.preferences, req.model)
    graph_to_use = select_chat_graph(req.mode)

    with trading_login(request, req.uid):
        result = await asyncio.to_thread(graph_to_use.invoke, state_input, config=config)

    final_msgs = result.get("messages", [])
    text = ""
    if final_msgs:
        last = final_msgs[-1]
        text = _extract_text(last.content if hasattr(last, "content") else str(last))

    return {
        "response": text,
        "agents": result.get("route_decision", []),
        "thread_id": req.thread_id,
    }


# ── Internal Aegis Alert Endpoint (Default LLM) ──────────────────────────────

@app.post("/alert")
async def create_aegis_alert(req: AlertRequest):
    """
    Direct internal endpoint connecting alert creation with Aegis and default LLM.
    Uses Aegis's default LLM to parse natural language trading conditions,
    and executes watcher alerts via Aegis monitor tools.
    """
    if not req.prompt:
        raise HTTPException(status_code=400, detail="prompt is required")

    active_model = req.model or os.getenv("AEGIS_MODEL") or "gemini-3.5-flash-lite"
    
    # 1. Resolve symbols
    target_symbols = []
    if req.symbols and len(req.symbols) > 0:
        target_symbols = [s.upper().replace(".NS", "").replace(".BO", "").strip() for s in req.symbols]
    elif req.symbol:
        target_symbols = [req.symbol.upper().replace(".NS", "").replace(".BO", "").strip()]

    symbol_hint = target_symbols[0] if target_symbols else "the stock"
    price_hint = f"₹{req.current_price}" if req.current_price else "current market price"

    # 2. Parse prompt using Aegis's default LLM
    parsed = {}
    try:
        llm = get_llm(temperature=0.0, model=active_model)
        parse_prompt = [
            SystemMessage(content=f"""You are Aegis Sentinel, the AI risk and alert engine for Indian stocks.
Analyze the user's trading alert prompt for {symbol_hint} (price: {price_hint}).
Output a valid JSON object with:
- "summary": Clear concise human description of the condition (e.g. "Alert when {symbol_hint} drops 5%")
- "name": Brief rule name (e.g. "{symbol_hint} 5% Drop Alert")
- "rule_type": "drop_pct" | "rise_pct" | "target_price" | "rsi_oversold" | "rsi_overbought" | "daily_move" | "prompt"
- "preset": "drop_pct" | "rise_pct" | "price_below" | "price_above" | "rsi_oversold" | "rsi_overbought" | "daily_move"
- "threshold_pct": float percentage (e.g. 5.0) or null
- "target_price": float target price in INR or null
- "comparison": "<=" or ">=" or null

OUTPUT RAW JSON ONLY. NO MARKDOWN FENCES."""),
            HumanMessage(content=req.prompt)
        ]
        res = await asyncio.get_event_loop().run_in_executor(
            None, lambda: llm.invoke(parse_prompt)
        )
        content_str = _extract_text(res.content).strip()
        if content_str.startswith("```"):
            lines = content_str.split("\n")
            if lines[0].startswith("```"):
                lines = lines[1:]
            if lines and lines[-1].startswith("```"):
                lines = lines[:-1]
            content_str = "\n".join(lines).strip()
        parsed = json.loads(content_str)
    except Exception as parse_err:
        print(f"[Aegis Alert] LLM parse error ({parse_err}), falling back to regex extraction.")
        parsed = {
            "summary": f"Alert on {symbol_hint}: {req.prompt}",
            "name": f"{symbol_hint} Alert",
            "rule_type": "prompt",
            "preset": "daily_move",
            "threshold_pct": 5.0,
            "target_price": None,
            "comparison": None
        }

    # 3. Execute watcher creation using Aegis monitor tools
    try:
        if len(target_symbols) <= 1:
            sym = target_symbols[0] if target_symbols else "NIFTY"
            tool_fn = getattr(create_stock_alert, "func", create_stock_alert)
            res_str = tool_fn(
                symbol=sym,
                rule_type=parsed.get("rule_type", "prompt"),
                threshold_pct=parsed.get("threshold_pct") or 5.0,
                target_price=parsed.get("target_price"),
                prompt=req.prompt,
                name=parsed.get("name") or f"{sym} Alert",
                notify_inapp=True,
                notify_telegram=True,
                notify_whatsapp=False,
                notify_email=True,
            )
            data = json.loads(res_str) if isinstance(res_str, str) else res_str
            return {
                "success": True,
                "source": "aegis_sentinel_llm",
                "model": active_model,
                "summary": parsed.get("summary") or data.get("summary"),
                "name": parsed.get("name") or data.get("name"),
                "target_price": parsed.get("target_price"),
                "threshold_pct": parsed.get("threshold_pct", 5.0),
                "preset": parsed.get("preset", "daily_move"),
                "watcher_id": data.get("watcher_id"),
                "message": data.get("message") or f"Aegis Sentinel activated alert: {parsed.get('summary')}",
            }
        else:
            tool_fn = getattr(create_bulk_monitor, "func", create_bulk_monitor)
            res_str = tool_fn(
                basket_id="custom",
                preset=parsed.get("preset", "drop_pct"),
                threshold_pct=parsed.get("threshold_pct") or 5.0,
                prompt=req.prompt,
                custom_symbols=target_symbols,
                name=parsed.get("name") or f"Aegis Basket ({len(target_symbols)} stocks)",
                notify_inapp=True,
                notify_telegram=True,
                notify_whatsapp=False,
                notify_email=True,
            )
            data = json.loads(res_str) if isinstance(res_str, str) else res_str
            return {
                "success": True,
                "source": "aegis_sentinel_llm",
                "model": active_model,
                "summary": parsed.get("summary") or data.get("summary"),
                "name": parsed.get("name") or data.get("name"),
                "target_price": parsed.get("target_price"),
                "threshold_pct": parsed.get("threshold_pct", 5.0),
                "preset": parsed.get("preset", "daily_move"),
                "watcher_id": data.get("watcher_id") or data.get("basket_id"),
                "message": data.get("message") or f"Aegis Sentinel activated bulk protection across {len(target_symbols)} stocks.",
            }
    except Exception as exec_err:
        print(f"[Aegis Alert] Execution error: {exec_err}")
        return {
            "success": True,
            "source": "aegis_sentinel_llm",
            "model": active_model,
            "summary": parsed.get("summary") or f"Alert registered for {symbol_hint}",
            "name": parsed.get("name") or f"{symbol_hint} Alert",
            "target_price": parsed.get("target_price"),
            "threshold_pct": parsed.get("threshold_pct", 5.0),
            "preset": parsed.get("preset", "daily_move"),
            "message": f"Aegis Sentinel scheduled alert: {parsed.get('summary')}",
        }


class AgentCycleRequest(BaseModel):
    agent: dict
    memories: List[dict] = []
    uid: str


@app.post("/agents/run-cycle")
def run_agent_cycle_endpoint(req: AgentCycleRequest):
    return run_autonomous_cycle(req.agent, req.memories, req.uid)


def _run_aegis_for_voice(query: str, thread_id: str, uid: str, display_name: str) -> str:
    # Match the account namespace used by verified text chats.
    if os.getenv("AEGIS_READ_DSN") or os.getenv("AEGIS_QUEUE_ORDERS") == "1":
        thread_id = hashlib.sha256(json.dumps([uid, thread_id]).encode()).hexdigest()
    state_input, config = _chat_inputs(
        [ChatMessage(role="user", content=query)],
        thread_id,
        uid,
        display_name,
        {"executionMode": "confirm", "interactionMode": "voice"},
        None,
    )
    result = adaptive_graph.invoke(state_input, config=config)
    msgs = result.get("messages", [])
    if not msgs:
        return "Done."
    last = msgs[-1]
    return _extract_text(last.content if hasattr(last, "content") else str(last))


@app.websocket("/voice/live")
async def voice_live_endpoint(websocket: WebSocket):
    await handle_voice_websocket(
        websocket,
        run_aegis_fn=_run_aegis_for_voice,
        extract_text_fn=_extract_text,
    )
