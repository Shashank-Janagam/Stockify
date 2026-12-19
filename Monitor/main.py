"""
main.py
────────
Monitor Service — FastAPI entry point.

Starts on port 8001.
On startup: connects to Redis tick subscriber.
On shutdown: gracefully disconnects.

Run:
    python main.py
  or:
    uvicorn main:app --host 0.0.0.0 --port 8001 --reload
"""

import os
import logging
from contextlib import asynccontextmanager

from dotenv import load_dotenv
load_dotenv()

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from watchers.watcher_manager import manager
from api.watchers import router as watchers_router
from api.signals  import router as signals_router
from api.ws       import router as ws_router

# ── Logging ───────────────────────────────────────────────────────────────────
logging.basicConfig(
    level    = logging.INFO,
    format   = "%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    datefmt  = "%H:%M:%S",
)
log = logging.getLogger("monitor")


# ── Lifespan (startup / shutdown) ─────────────────────────────────────────────

@asynccontextmanager
async def lifespan(app: FastAPI):
    log.info("🚀 Monitor Service starting up…")
    await manager.start()
    log.info("✅ Monitor Service ready. WebSocket: ws://localhost:8001/ws/dashboard")
    yield
    log.info("🛑 Monitor Service shutting down…")
    await manager.stop()


# ── App ───────────────────────────────────────────────────────────────────────

app = FastAPI(
    title       = "Stockify Monitor Service",
    description = "Real-time multi-stock indicator monitoring with live WebSocket dashboard.",
    version     = "1.0.0",
    lifespan    = lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins     = ["*"],
    allow_credentials = True,
    allow_methods     = ["*"],
    allow_headers     = ["*"],
)

app.include_router(watchers_router)
app.include_router(signals_router)
app.include_router(ws_router)


# ── Health check ──────────────────────────────────────────────────────────────

@app.get("/health")
def health():
    return {
        "status":          "MONITOR_RUNNING",
        "watched_symbols": manager.watched_symbols,
        "watcher_count":   len(manager.list_watchers()),
    }


# ── Entrypoint ────────────────────────────────────────────────────────────────

if __name__ == "__main__":
    import uvicorn
    port = int(os.getenv("PORT", 8001))
    uvicorn.run("main:app", host="0.0.0.0", port=port, reload=True)
