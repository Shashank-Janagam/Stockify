"""
api/ws.py
─────────
WebSocket endpoint for the live monitor dashboard.

Connect:  ws://localhost:8001/ws/dashboard

On connection:
  → Sends a "connected" message with currently active watchers.

On every tick:
  → Receives TICK events from all watchers (live price updates).

On candle close:
  → Receives INDICATORS events (RSI, EMA, MACD etc. computed fresh).

On signal trigger:
  → Receives a prominent SIGNAL event with the reason string.

The client can send:
  { "type": "PING" }  → server replies { "type": "PONG" }
"""

import asyncio
import logging
import json

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from watchers.watcher_manager import manager

router = APIRouter(tags=["WebSocket"])
log = logging.getLogger(__name__)


@router.websocket("/ws/dashboard")
async def dashboard_ws(ws: WebSocket):
    await ws.accept()
    manager.add_ws_client(ws)

    try:
        # Send current watcher list on connect
        await ws.send_json({
            "type":     "connected",
            "watchers": manager.list_watchers(),
        })

        # Keep the connection alive; handle client pings
        while True:
            try:
                raw = await asyncio.wait_for(ws.receive_text(), timeout=30)
                msg = json.loads(raw)
                if msg.get("type") == "PING":
                    await ws.send_json({"type": "PONG"})
            except asyncio.TimeoutError:
                # Send a keepalive ping
                await ws.send_json({"type": "PING"})

    except WebSocketDisconnect:
        log.info("[WS] Dashboard client disconnected.")
    except Exception as e:
        log.warning(f"[WS] Dashboard client error: {e}")
    finally:
        manager.remove_ws_client(ws)
