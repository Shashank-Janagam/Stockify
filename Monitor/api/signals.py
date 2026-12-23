"""
api/signals.py
──────────────
REST API endpoints to query triggered indicator signals and historical logs.
"""

from fastapi import APIRouter, Query
from pydantic import BaseModel
from typing import Optional, List

from actions.signal_logger import signal_logger
import time
from core.agent_analysis import AgentAnalysis

analysis = AgentAnalysis()

router = APIRouter(prefix="/api/signals", tags=["Signals"])


class AnalyzeRequest(BaseModel):
    symbols: List[str]
    candles: dict[str, list[tuple[int, float]]] = {}
    cutoff: Optional[int] = None


@router.post("/analyze")
async def analyze_stocks(req: AnalyzeRequest):
    """Compute live technical indicators (RSI, EMA, SMA, MACD, Bollinger) for AEGIS agents without triggering notifications."""
    now = int(time.time() // 60) * 60
    results = await analysis.analyze(req.symbols, req.candles, min(now, req.cutoff or now))
    return {"count": len(results), "results": results}


@router.get("/")
def get_signals(
    symbol: Optional[str] = Query(None, description="Filter signals by symbol, e.g. TCS"),
    watcher_id: Optional[str] = Query(None, description="Filter signals by watcher ID"),
    limit: int = Query(50, ge=1, le=500, description="Number of results to return"),
):
    """Retrieve historical signals, newest first."""
    results = signal_logger.get_signals(symbol=symbol, watcher_id=watcher_id, limit=limit)
    return {
        "count": len(results),
        "signals": results,
    }


@router.get("/latest")
def get_latest_signals(limit: int = Query(10, ge=1, le=50)):
    """Quick snapshot of the most recent triggered signals."""
    results = signal_logger.get_signals(limit=limit)
    return {
        "signals": results,
    }


@router.delete("/clear")
def clear_signals():
    """Clear all recorded signals from history."""
    signal_logger.clear()
    return {"success": True, "message": "Signal history cleared."}
