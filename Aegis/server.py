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

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from typing import List, Optional
from dotenv import load_dotenv

load_dotenv(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env"))

from langchain_core.messages import HumanMessage, AIMessage
from graphs.market_graph import market_graph
from graphs.fast_graph import fast_graph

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
    role: str   # "user" | "assistant"
    content: str

class ChatRequest(BaseModel):
    messages: List[ChatMessage]
    thread_id: Optional[str] = None  # for conversation memory
    uid: Optional[str] = None        # Firebase UID for trading auth
    displayName: Optional[str] = None # User's display name
    preferences: Optional[dict] = None # User's trading preferences
    mode: Optional[str] = "deep"     # "fast" or "deep"
    model: Optional[str] = None      # Selected LLM model (e.g. gemini-2.5-flash)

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
        # Convert to LangChain messages
        lc_messages = []
        for m in messages:
            if m.role in ("user", "human"):
                lc_messages.append(HumanMessage(content=m.content))
            else:
                lc_messages.append(AIMessage(content=m.content))

        if model:
            os.environ["AEGIS_MODEL"] = model

        config = {"configurable": {"thread_id": thread_id, "uid": uid, "model": model}}
        
        # Inject user_id and displayName into the root state directly if needed, but it's passed via config
        state_input = {"messages": lc_messages, "user_id": uid, "displayName": displayName, "preferences": preferences, "model": model}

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
            "check_portfolio": "Reading secure portfolio logs",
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
        print(f"\n=======================================================")
        print(f"⚡ [AEGIS SERVER] Serving Chat Request")
        print(f"   • Selected Model: '{active_model_name}'")
        print(f"   • Thread ID:      '{thread_id}'")
        print(f"   • User ID:        '{uid}'")
        print(f"=======================================================\n")
        yield sse({"type": "model", "model": active_model_name})

        # Choose the graph based on mode
        graph_to_use = fast_graph if mode == "fast" else market_graph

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
                            if friendly_names:
                                status_text = f"Plan established: Delegating to {' + '.join(friendly_names)}..."
                                yield sse({"type": "status", "text": status_text})

                    # --- Tool Executions ---
                    elif kind == "on_tool_start":
                        tool_name = event["name"]
                        tools_used.append(tool_name)
                        friendly_tool = TOOL_SYNONYMS.get(tool_name, f"Executing {tool_name}")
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
                            if node_name == "parse_intent":
                                yield sse({"type": "status", "text": "Analyzing request & extracting financial context..."})
                            elif node_name == "planner":
                                yield sse({"type": "status", "text": "Formulating multi-agent execution strategy..."})
                            elif node_name == "evaluate":
                                yield sse({"type": "status", "text": "Validating specialist findings & data accuracy..."})
                            elif node_name == "respond":
                                yield sse({"type": "status", "text": "Synthesizing deep agentic insights & preparing response..."})
                            elif node_name in AGENT_SYNONYMS:
                                yield sse({"type": "status", "text": f"Activating {AGENT_SYNONYMS[node_name]}..."})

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
                    elif kind == "on_chain_end" and node_name in ("respond", "clarify", "propose", "execute", "discard", "no_pending"):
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

                    # --- Tool end feedback ---
                    elif kind == "on_tool_end":
                        tool_name = event["name"]
                        friendly_tool = TOOL_SYNONYMS.get(tool_name, tool_name)
                        status_text = f"Finished {friendly_tool.lower()}..."
                        if status_text != last_status:
                            yield sse({"type": "status", "text": status_text})
                            last_status = status_text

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


@app.post("/chat")
async def chat_stream(req: ChatRequest):
    """
    POST /chat
    Body: { "messages": [{"role":"user","content":"..."}], "thread_id": "optional-uuid", "uid": "..." }
    Returns: text/event-stream  SSE
    """
    if not req.messages:
        raise HTTPException(status_code=400, detail="messages array is required")

    thread_id = req.thread_id or str(uuid.uuid4())

    return StreamingResponse(
        _stream_graph(req.messages, thread_id, req.uid, req.displayName, req.preferences, req.mode, req.model),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        }
    )


# ── Simple non-streaming chat (for testing) ──────────────────────────────────

@app.post("/chat/sync")
async def chat_sync(req: ChatRequest):
    """Returns a single JSON response (non-streaming). Useful for quick tests."""
    if not req.messages:
        raise HTTPException(status_code=400, detail="messages array is required")

    thread_id = req.thread_id or str(uuid.uuid4())
    lc_messages = [
        HumanMessage(content=m.content) if m.role in ("user","human") else AIMessage(content=m.content)
        for m in req.messages
    ]
    config = {"configurable": {"thread_id": thread_id, "uid": req.uid}}

    loop = asyncio.get_event_loop()
    result = await loop.run_in_executor(
        None,
        lambda: market_graph.invoke({"messages": lc_messages}, config=config)
    )

    final_msgs = result.get("messages", [])
    text = ""
    if final_msgs:
        last = final_msgs[-1]
        text = _extract_text(last.content if hasattr(last, "content") else str(last))

    return {
        "response": text,
        "agents": result.get("route_decision", []),
        "thread_id": thread_id,
    }
