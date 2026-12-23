from indicator_engine.studies import STUDIES
from uuid import uuid4
import math
import requests
from indicator_engine.dsl import DSLEvaluator, LogicalCondition
import pandas as pd
import asyncio
import json
import re
import os
from urllib.parse import urlsplit
from datetime import datetime
from pymongo import MongoClient
import websockets
from fastapi import APIRouter, WebSocket, WebSocketDisconnect, Request, HTTPException
from session_auth import session_identity
from redis_tick_feed import redis_tick_stream, resolve_symbol_via_rest, subscribe_symbol_via_rest, lookup_instrument_key_from_upstox
router = APIRouter()
# --- LIVE SERVER LOGIC ---

MONGO_URI = os.getenv("MONGO_URI", "")

def get_latest_strategy(user_id=None, strategy_name=None):
    if not user_id or not MONGO_URI:
        raise ValueError("Authenticated user identity and MONGO_URI are required")
    client = MongoClient(MONGO_URI, serverSelectionTimeoutMS=3000)
    try:
        db = client.get_default_database()
    except Exception:
        db = client.get_database("test")
        
    collection = db['paperbull_strategies']
    
    query = {}
    if user_id:
        query["userId"] = user_id

        
    if strategy_name:
        query["name"] = strategy_name
        
    try:
        return collection.find_one(query, sort=[("createdAt", -1)])
    finally:
        client.close()

def map_condition(db_cond):
    if 'logic' in db_cond or 'operator' in db_cond:
        op = db_cond.get('logic', db_cond.get('operator'))
        return {
            'operator': op,
            'conditions': [map_condition(c) for c in db_cond.get('conditions', [])]
        }
    else:
        ind = db_cond.get('left', db_cond.get('indicator'))
        params = db_cond.get('left_params', db_cond.get('params', {}))
        comp = db_cond.get('op', db_cond.get('comparison'))
        
        if db_cond.get('right_type') == 'indicator':
            val = {
                'indicator': db_cond.get('right'),
                'params': db_cond.get('right_params', {})
            }
        else:
            val = db_cond.get('right_value', db_cond.get('value'))
            
        return {
            'indicator': ind,
            'params': params,
            'comparison': comp,
            'value': val
        }

active_sessions = {}


@router.get("/live/sessions")
async def get_all_active_sessions(request: Request):
    uid = await session_identity(request)
    sessions = []
    for sid, session in active_sessions.items():
        if session.user_id == uid:
            sessions.append(session.to_dict())
    return {"sessions": sessions}

@router.get("/live/sessions/{user_id}")
async def get_active_sessions(user_id: str, request: Request):
    if await session_identity(request) != user_id:
        raise HTTPException(403, "Session belongs to another user")
    sessions = []
    for sid, session in active_sessions.items():
        if session.user_id == user_id:
            sessions.append(session.to_dict())
    return {"sessions": sessions}

from pydantic import BaseModel

class StartSessionRequest(BaseModel):
    symbol: str
    indicators: list = []
    strategyName: str = None
    userId: str = None
    allocatedCapital: float = 0
    mode: str = "upstox"

@router.post("/live/start")
async def start_live_session(req: StartSessionRequest, request: Request):
    uid = await session_identity(request)
    if req.userId and req.userId != uid:
        raise HTTPException(403, "Session identity mismatch")
    req.userId = uid
    if not __import__("math").isfinite(req.allocatedCapital) or req.allocatedCapital <= 0:
        raise HTTPException(400, "Positive session capital required")
    symbol = req.symbol.replace('.NS', '').upper()
    session_id = uuid4().hex
    session = TradingSession(session_id, req.userId, symbol, req.strategyName, req.allocatedCapital, req.mode)
    active_sessions[session_id] = session
    print(f"[HTTP] Starting new session {session_id}")
    session.task = asyncio.create_task(
        connect_data_feed(session_id, symbol, req.indicators, req.userId, req.strategyName, req.allocatedCapital, mode=req.mode)
    )
    return {"success": True, "session_id": session_id}

@router.get("/live/sessions/{session_id}/strategy")
async def get_session_strategy(session_id: str, request: Request):
    uid = await session_identity(request)
    session = active_sessions.get(session_id)
    if not session or session.user_id != uid or session.session_ended:
        raise HTTPException(404, "Active session not found")
    pending = session.pending_strategy
    rules = {"buyDsl": pending[0].model_dump(), "sellDsl": pending[1].model_dump()} if pending else session.active_strategy
    return {**(rules or {}), "pending": bool(pending)}

class UpdateSessionRequest(BaseModel):
    buyDsl: dict
    sellDsl: dict

@router.put("/live/sessions/{session_id}/strategy")
async def update_session_strategy(session_id: str, req: UpdateSessionRequest, request: Request):
    uid = await session_identity(request)
    session = active_sessions.get(session_id)
    if not session or session.user_id != uid:
        raise HTTPException(404, "Active session not found")
    if session.session_ended:
        raise HTTPException(409, "Session has ended")
    try:
        buy = LogicalCondition(**map_condition(req.buyDsl))
        sell = LogicalCondition(**map_condition(req.sellDsl))
    except Exception as exc:
        raise HTTPException(400, str(exc)) from None
    session.pending_strategy = (buy, sell)
    return {"success": True, "message": "Update scheduled for the next candle close"}

class StopSessionRequest(BaseModel):
    sessionId: str

@router.post("/live/stop")
async def stop_live_session(req: StopSessionRequest, request: Request):
    uid = await session_identity(request)
    if req.sessionId in active_sessions and active_sessions[req.sessionId].user_id != uid:
        raise HTTPException(403, "Session belongs to another user")
    if req.sessionId in active_sessions:
        session = active_sessions[req.sessionId]
        if getattr(session, 'session_ended', False):
            return {"error": "Session already ended"}
            
        session.session_ended = True
        if not await close_position(session, "Session stopped"):
            session.session_ended = False
            return {"error": "Exit not confirmed. Check Orders and retry Stop."}

        stats = session.to_dict()
        try:
            await session.broadcast({"type": "session_ended", "reason": "stopped_by_user"})
        except Exception:
            pass
        if session.task:
            session.task.cancel()
        active_sessions.pop(req.sessionId, None)
        return {"success": True, "stats": stats}
    return {"error": "Session not found"}


def chart_requests(entry, exit_rule, visual):
    """Use the validated strategy parameters, including nested RHS references."""
    specs = {}
    thresholds = {}

    def visit(node):
        if not isinstance(node, dict):
            return
        for child in node.get("conditions", []):
            visit(child)
        name = str(node.get("indicator", "")).upper()
        params = node.get("params") or {}
        if name in ("EMA", "SMA", "RSI"):
            period = params.get("period", 14 if name == "RSI" else 20)
            specs[f"{name}_{period}"] = (name, params)
        elif name in STUDIES or name in ("MACD", "BOLLINGER", "OBI"):
            key = "_".join([name] + [f"{k}{v}" for k, v in sorted(params.items())])
            specs[key] = (name, params)
        rhs = node.get("value")
        if isinstance(rhs, (float, int)):
            thresholds[f"Threshold_{rhs}"] = None
        visit(rhs)

    visit(entry)
    visit(exit_rule)
    for key in visual or []:
        match = re.fullmatch(r"(?:indicator_)?(ema|sma|rsi)_(?:period)?([0-9]+)", str(key), re.I)
        if match:
            name, period = match[1].upper(), int(match[2])
            if 0 < period <= 500:
                specs.setdefault(f"{name}_{period}", (name, {"period": period}))
        elif re.fullmatch(r"Threshold_[0-9]+(?:[.][0-9]+)?", str(key), re.I):
            thresholds[str(key)] = None
    return specs, [*thresholds, *specs]


def chart_columns(registry, frame, specs):
    columns = {}
    for key, (name, params) in specs.items():
        try:
            result = registry.calculate(name, frame, params)
            if isinstance(result, pd.DataFrame):
                column = params["column"]
                result = result["macd_signal" if column == "signal" else column]
            columns[key] = result
        except (KeyError, ValueError, TypeError) as exc:
            print(f"[WARN] Chart series {key}: {exc}")
    return columns


def chart_values(columns, index):
    return {key: float(series.iloc[index]) for key, series in columns.items()
            if math.isfinite(series.iloc[index])}


def align_simulated_history(frame, first_price, first_candle):
    """Seed the simulated stream with minute bars on its own price and clock."""
    if frame.empty:
        return frame
    last_close = float(frame["Close"].iloc[-1])
    if not math.isfinite(last_close) or last_close <= 0:
        return frame.iloc[0:0]
    aligned = frame.copy()
    factor = first_price / last_close
    for column in ("Open", "High", "Low", "Close"):
        aligned[column] = aligned[column].astype(float) * factor
    aligned.index = pd.date_range(end=first_candle - pd.Timedelta(minutes=1),
                                  periods=len(aligned), freq="min", tz="Asia/Kolkata")
    return aligned


def exchange_time(raw):
    if raw is None:
        return pd.Timestamp.now(tz="Asia/Kolkata")
    if isinstance(raw, (int, float)) or str(raw).isdigit():
        ts = pd.to_datetime(int(raw), unit="ms" if int(raw) >= 10**11 else "s", utc=True)
    else:
        ts = pd.Timestamp(raw)
    if pd.isna(ts):
        raise ValueError("Missing timestamp")
    return ts.tz_localize("Asia/Kolkata") if ts.tzinfo is None else ts.tz_convert("Asia/Kolkata")


def to_ist_iso(dt_obj):
    if type(dt_obj) is datetime:
        iso = dt_obj.isoformat()
        return iso if "+" in iso[-6:] or "-" in iso[-6:] else iso + "+05:30"
    elif hasattr(dt_obj, 'date'): # it's a pandas timestamp or python date
        if hasattr(dt_obj, 'hour'):
            iso = dt_obj.isoformat()
            return iso if "+" in iso[-6:] or "-" in iso[-6:] else iso + "+05:30"
        return dt_obj.isoformat() + "T00:00:00+05:30"
    return str(dt_obj)

async def paper_order(session, side=None, qty=0, reason=""):
    """Keep one outstanding order until the wallet worker confirms the fill."""
    base = os.getenv("STOCKIFY_API_URL", "http://127.0.0.1:4000")
    headers = {"x-user-uid": session.user_id}
    if not session.pending:
        if not side or qty <= 0:
            return None
        key = "algo-" + uuid4().hex
        session.pending = (key, side, qty, reason)
        path = "/api/orderExecution/buy" if side == "BUY" else "/api/sellStock/sell"
        try:
            max_cost = min(session.current_capital, session.allocated_capital)
            for _ in range(2):
                result = await asyncio.to_thread(requests.post, base + path, headers=headers, timeout=6,
                    json={"symbol": session.symbol + ".NS", "quantity": qty, "category": "ALGO",
                          "product_type": getattr(session, "product_type", "Delivery"),
                          "idempotencyKey": key, "maxCost": max_cost,
                          "simulated": getattr(session, "simulated_feed", False)})
                if side != "BUY" or result.status_code != 409:
                    break
                try:
                    checked_price = float(result.json().get("pricePerShare"))
                except (ValueError, TypeError, AttributeError):
                    break
                affordable_qty = math.floor(max_cost * .98 / checked_price) if checked_price > 0 else 0
                if affordable_qty <= 0 or affordable_qty >= qty:
                    break
                qty = affordable_qty
                session.pending = (key, side, qty, reason)
            if 400 <= result.status_code < 500:
                session.pending = None
                try:
                    detail = result.json().get("error") or result.json().get("message")
                except (ValueError, AttributeError):
                    detail = None
                await session.broadcast({"order_error": f"{side} rejected ({result.status_code}): {detail or 'Check Orders for details.'}"})
                return None
        except requests.RequestException:
            pass  # A timeout may follow a successful insert. Reconcile by the same key.
    key, side, qty, reason = session.pending
    try:
        for attempt in range(6):
            if attempt:
                await asyncio.sleep(.25)
            response = await asyncio.to_thread(requests.get, base + "/api/algo/session/order/" + key,
                                               headers=headers, timeout=3)
            if not response.ok:
                return None
            row = response.json()
            if row["status"] in ("FAILED", "CANCELLED", "REJECTED"):
                session.pending = None
                await session.broadcast({"order_error": "Paper order failed. Check Orders."})
                return None
            if row["status"] == "EXECUTED":
                break
        else:
            return None
        price = float(row["price"])
        if (not math.isfinite(price) or price <= 0 or int(row["quantity"]) != qty or
                row["side"] != side or row["symbol"].removesuffix(".NS") != session.symbol):
            return None
    except (requests.RequestException, ValueError, TypeError, KeyError):
        return None
    session.pending = None
    pnl = (price - session.buy_price) * qty if side == "SELL" else 0
    session.current_capital = round(session.current_capital + price * qty * (1 if side == "SELL" else -1), 2)
    session.shares_held = qty if side == "BUY" else 0
    session.highest_price = session.buy_price = price if side == "BUY" else 0
    session.trades.append({"orderId": row["id"], "side": side, "quantity": qty, "pricePerShare": price,
                           "createdAtIST": to_ist_iso(pd.Timestamp.now(tz="Asia/Kolkata")),
                           "pnl": pnl, "isAlgo": True, "reason": reason})
    return {"side": side, "price": price, "qty": qty, "capital_remaining": session.current_capital,
            "isAlgo": True, "symbol": session.symbol, "reason": reason}


async def close_position(session, reason):
    async with session.order_lock:
        if session.pending:
            await paper_order(session)
        if session.shares_held and not session.pending:
            await paper_order(session, "SELL", session.shares_held, reason)
        return not session.pending and not session.shares_held


class TradingSession:
    def __init__(self, session_id, user_id, symbol, strategy_name, allocated_capital, mode):
        self.session_id = session_id
        self.user_id = user_id
        self.symbol = symbol
        self.strategy_name = strategy_name
        self.allocated_capital = float(allocated_capital)
        self.current_capital = float(allocated_capital)
        self.order_lock = asyncio.Lock()
        self.active_strategy = None
        self.pending_strategy = None
        self.pending = None
        self.session_ended = False
        self.shares_held = 0
        self.last_price = 0.0
        self.mode = mode
        self.buy_price = 0.0
        self.highest_price = 0.0
        self.active_websockets = set()
        self.task = None
        self.trades = []
        self.candle_cache = []  # bounded candle history for replay on rejoin
        self.created_at = datetime.now().isoformat()
        # Strategy config — set by connect_data_feed after parsing
        self.sl_pct = None          # e.g. 0.02 for 2%
        self.sl_type = 'fixed'      # 'fixed' | 'trailing'
        self.last_indicators = {}
        self.timeframe = None
        self.visual_indicators = [] # e.g. ["indicator_ema_period20"]

    @property
    def live_pnl(self):
        current_value = self.current_capital + (self.shares_held * self.last_price)
        return current_value - self.allocated_capital

    def to_dict(self):
        exit_price = self.last_price if self.last_price > 0 else self.buy_price
        open_pos_val = self.shares_held * exit_price
        total_equity = self.current_capital + open_pos_val
        return {
            "session_id": self.session_id,
            "symbol": self.symbol,
            "strategy_name": self.strategy_name,
            "allocated_capital": self.allocated_capital,
            "current_capital": self.current_capital,
            "shares_held": self.shares_held,
            "last_price": self.last_price,
            "live_pnl": self.live_pnl,
            "total_returned_capital": total_equity,
            "trades": list(self.trades),
            "mode": self.mode,
            "sl_pct": (self.sl_pct * 100) if self.sl_pct is not None else 0,
            "sl_type": self.sl_type,
            "visual_indicators": self.visual_indicators,
            "timeframe": self.timeframe,
            "created_at": self.created_at,
        }

    async def broadcast(self, payload_dict):
        # Cache for replay — keep recent candles, skip high-frequency duplicates
        if payload_dict.get('candle_new') or payload_dict.get('trade_executed'):
            self.candle_cache.append(payload_dict)
            if len(self.candle_cache) > 2000:
                self.candle_cache = self.candle_cache[-2000:]

        if not self.active_websockets:
            return
        
        import json
        try:
            msg = json.dumps(payload_dict)
        except Exception as e:
            print(f"[ERROR] Serialization error: {e}")
            return

        disconnected = []
        for ws in list(self.active_websockets):
            try:
                await ws.send_text(msg)
            except Exception:
                disconnected.append(ws)
                
        for ws in disconnected:
            self.active_websockets.discard(ws)

    async def replay_to(self, websocket):
        """Send cached candle history to a newly connected client."""
        import json
        for payload in list(self.candle_cache):
            try:
                await websocket.send_text(json.dumps(payload))
            except Exception:
                break
        # Also send current state snapshot so the dashboard populates immediately
        if self.last_price > 0:
            last_ts = to_ist_iso(datetime.now())
            if self.candle_cache:
                last_cached = self.candle_cache[-1]
                if "candle_minute_ts" in last_cached:
                    last_ts = last_cached["candle_minute_ts"]
                elif "timestamp" in last_cached:
                    last_ts = last_cached["timestamp"]

            try:
                await websocket.send_text(json.dumps({
                    "symbol": self.symbol,
                    "ltp": self.last_price,
                    "price": self.last_price,
                    "timestamp": getattr(self, "last_tick_ts", last_ts),
                    "market_speed": getattr(self, "market_speed", None),
                    "candle_minute_ts": last_ts,
                    "signals": {"BUY": False, "SELL": False},
                    "indicators": self.last_indicators,
                    "timeframe": self.timeframe,
                    "visual_indicators": self.visual_indicators,
                    "session_state": {
                        "current_capital": self.current_capital,
                        "shares_held": self.shares_held,
                        "live_pnl": self.live_pnl
                    }
                }))
            except Exception:
                pass


# --- MODE CONFIGURATION ---
# "simulate" -> connects to ws://localhost:8765  (paper trading simulator)
# "upstox"   -> connects to ws://localhost:4141  (live Upstox data feed)
DATA_SOURCE_URLS = {
    "simulate": "ws://localhost:8765",
    # Set UPSTOX_WS_URL in deployment (for Docker: ws://upstox-backend:4141).
    "upstox":   os.getenv("UPSTOX_WS_URL", "ws://localhost:4141"),
}


def get_upstox_api_base():
    """Return the HTTP API host matching the configured Upstox WebSocket host."""
    configured = os.getenv("UPSTOX_API_BASE_URL")
    if configured:
        return configured.rstrip("/")

    parsed = urlsplit(DATA_SOURCE_URLS["upstox"])
    scheme = "https" if parsed.scheme == "wss" else "http"
    return f"{scheme}://{parsed.netloc}" if parsed.netloc else "http://localhost:4141"

async def connect_data_feed(session_id, symbol, visual_indicators=None, user_id=None, strategy_name=None, allocated_capital=0, mode="upstox"):
    session = active_sessions.get(session_id)
    if not session:
        return
    if visual_indicators is None:
        visual_indicators = []
        
    strategy = get_latest_strategy(user_id, strategy_name)
    if not strategy:
        print(f"[ERROR] No strategy found in MongoDB for user {user_id} and name {strategy_name}.")
        return

    try:
        # Check new schema first (buyDsl/sellDsl as stringified JSON)
        if 'buyDsl' in strategy:
            import json
            entry_cond = json.loads(strategy['buyDsl']) if isinstance(strategy['buyDsl'], str) else strategy['buyDsl']
            exit_cond = json.loads(strategy['sellDsl']) if isinstance(strategy.get('sellDsl'), str) else strategy.get('sellDsl', {})
        else:
            # Fallback for old schema
            entry_cond = strategy.get('config', {}).get('entry', {})
            exit_cond = strategy.get('config', {}).get('exit', {})
        
        mapped_entry = map_condition(entry_cond) if entry_cond else {'operator': 'AND', 'conditions': []}
        mapped_exit = map_condition(exit_cond) if exit_cond else {'operator': 'AND', 'conditions': []}

        buy_cond = LogicalCondition(**mapped_entry) if mapped_entry.get('conditions') else None
        sell_cond = LogicalCondition(**mapped_exit) if mapped_exit.get('conditions') else None

        if buy_cond is None and sell_cond is None:
            print(f"[ERROR] Strategy '{strategy_name}' has no buy or sell conditions configured.")
            return
    except Exception as e:
        print(f"[ERROR] Failed to parse strategy: {e}")
        return

    session.active_strategy = {"buyDsl": mapped_entry, "sellDsl": mapped_exit}
    evaluator = DSLEvaluator()
    
    from indicator_engine.risk import parse_stop_loss
    sl_pct, sl_type = parse_stop_loss(strategy)

    # Store parsed stop-loss settings on session for frontend replay
    session.sl_pct = sl_pct
    session.sl_type = sl_type
    session.product_type = strategy.get("productType", "Delivery")
    from indicator_engine.candles import candle_bucket
    timeframe = "1m"  # Live only. Saved timeframes belong to backtesting.
    candle_bucket(datetime.now(), timeframe)  # Validate before starting the feed.
    chart_specs, labels = chart_requests(mapped_entry, mapped_exit, visual_indicators)
    session.visual_indicators = labels
    session.timeframe = timeframe

    print(f"[INFO] Started Live AutoTrading for {symbol} | Mode: {mode.upper()} | Strategy ID: {strategy.get('_id')}")

    # --- UPSTOX MODE: resolve symbol via Redis feed service REST API ---
    upstox_resolved_key = resolve_symbol_via_rest(symbol)
    if upstox_resolved_key:
        print(f"[UPSTOX/REDIS] Resolved {symbol} → {upstox_resolved_key}")
    else:
        print(f"[UPSTOX/REDIS] {symbol} not in feed registry — looking up Upstox CDN…")
        result = lookup_instrument_key_from_upstox(symbol)
        if result:
            upstox_resolved_key, inst_name = result
            subscribe_symbol_via_rest(symbol, upstox_resolved_key, inst_name)
            print(f"[UPSTOX/REDIS] ✅ Dynamically registered {symbol} → {upstox_resolved_key}")
        else:
            print(f"[UPSTOX/REDIS] ⚠️ Could not resolve {symbol}. Will attempt anyway.")

    # ── Build the async tick iterator (always Redis pub/sub from upstox-feed/Simulatedata.py) ──
    needs_full_feed = any(name == "OBI" or (name in STUDIES and "volume" in STUDIES[name][0])
                          for name, _ in chart_specs.values())

    async def _tick_iterator():
        """Yields tick dicts directly from Redis pub/sub (no upstream WebSocket)."""
        options = {"full": True}
        async for tick in redis_tick_stream(symbol, session_id, upstox_resolved_key, **options):
            yield tick

    try:
        previous_volume = None
        history = []
        current_candle = None
        warmed_up = False
        hist_df_warmed = None

        # Load history after the first tick so simulator sessions use minute bars.
        def load_history(interval):
            import yfinance as yf
            s_up = symbol.upper().replace(".NS", "").replace(".BO", "").strip()
            if symbol.startswith("^"):
                fetch_sym = symbol.replace(".NS", "").replace(".BO", "")
            elif s_up in ["NIFTY 50", "NIFTY50", "NIFTY", "NIFTY_50"]:
                fetch_sym = "^NSEI"
            elif s_up in ["BANKNIFTY", "NIFTY BANK", "NIFTYBANK"]:
                fetch_sym = "^NSEBANK"
            elif s_up in ["SENSEX", "BSE SENSEX", "BSESN"]:
                fetch_sym = "^BSESN"
            elif s_up in ["FINNIFTY", "NIFTY FIN SERVICE"]:
                fetch_sym = "^CNXFIN"
            else:
                fetch_sym = f"{symbol}.NS" if not symbol.endswith(".NS") and not symbol.endswith(".BO") else symbol
            ticker = yf.Ticker(fetch_sym)
            intervals={"1m":"1m","5m":"5m","15m":"15m","1h":"1h","1d":"1d","1w":"1wk"}
            hist_df = ticker.history(period={"1m":"5d", "5m":"1mo", "15m":"1mo", "1w":"10y"}.get(interval.lower(), "1y"),
                                     interval=intervals[interval.lower()])
            if not hist_df.empty:
                prepared = hist_df.dropna(subset=["Close"]).sort_index()
                index = prepared.index
                prepared.index = (index.tz_localize("Asia/Kolkata") if index.tz is None
                                        else index.tz_convert("Asia/Kolkata"))
                return prepared
            return None

        async for data in _tick_iterator():
            # --- Symbol matching ---
            # Redis ticks: { "type": "LIVE_TICK", "symbol": "RELIANCE", "ltp": ..., ... }
            # Simulate WS: { "symbol": "RELIANCE", "ltp": ..., ... }
            tick_symbol_raw = data.get('symbol', '')
            tick_symbol = tick_symbol_raw.upper().replace('.NS', '')
            target_symbol = symbol.upper().replace('.NS', '')

            symbol_match = (
                tick_symbol == target_symbol
                or data.get('symbolNS', '').upper().replace('.NS', '') == target_symbol
                or (mode == 'upstox' and data.get('type') == 'LIVE_TICK' and tick_symbol == target_symbol)
            )

            if symbol_match:
                try:
                    tick_price = float(data.get('ltp', data.get('price', 0)))
                    # Simulatedata replaces Upstox on the same Redis channel.
                    # Only tagged simulator ticks may override the candle clock.
                    simulated = data.get("source") == "paperbull_simulator"
                    tick_dt = exchange_time(data["market_timestamp"] if simulated else data.get("timestamp"))
                except (KeyError, ValueError, TypeError, OverflowError):
                    continue
                if not math.isfinite(tick_price) or tick_price <= 0:
                    continue
                session.simulated_feed = simulated
                if not warmed_up:
                    try:
                        hist_df_warmed = await asyncio.to_thread(load_history, timeframe)
                    except Exception as e:
                        print(f"[WARN] Could not fetch warmup data: {e}")
                tick_dt_parsed = tick_dt.tz_localize(None)
                candle_minute = candle_bucket(tick_dt_parsed, timeframe)
                if current_candle and candle_minute < current_candle["date"]:
                    continue
                session.last_price = tick_price
                session.last_tick_ts = to_ist_iso(tick_dt)
                session.market_speed = data.get("market_speed") if simulated else None

                if not warmed_up:
                    warmed_up = True
                    if hist_df_warmed is not None:
                        try:
                            boundary = candle_minute.tz_localize("Asia/Kolkata")
                            valid_hist = (hist_df_warmed.iloc[-375:] if simulated else
                                          hist_df_warmed[hist_df_warmed.index < boundary].iloc[-375:])
                            if simulated:
                                valid_hist = align_simulated_history(valid_hist, tick_price, boundary)
                            for idx, row in valid_hist.iterrows():
                                dt_val = idx.to_pydatetime() if hasattr(idx, 'to_pydatetime') else idx
                                if getattr(dt_val, 'tzinfo', None):
                                    dt_val = dt_val.replace(tzinfo=None)
                                history.append({
                                    'date': dt_val,
                                    'open': row['Open'],
                                    'high': row['High'],
                                    'low': row['Low'],
                                    'close': row['Close'],
                                    'volume': row['Volume']
                                })
                            print(f"[INFO] Warmed up live feed with {len(history)} historical candles.")

                            if history:
                                hist_df_send = pd.DataFrame(history).set_index("date")
                                columns = chart_columns(evaluator.registry, hist_df_send, chart_specs)
                                for i, (dt_idx, hist_row) in enumerate(hist_df_send.iterrows()):
                                    hist_indicators = chart_values(columns, i)
                                    payload = {
                                        "symbol": symbol,
                                        "timestamp": to_ist_iso(dt_idx),
                                        "ltp": float(hist_row['close']),
                                        "price": float(hist_row['close']),
                                        "indicators": hist_indicators,
                                        "timeframe": timeframe,
                                        "visual_indicators": session.visual_indicators,
                                        "historical": True,
                                        "candle_minute_ts": to_ist_iso(dt_idx),
                                        "candle_new": True,
                                        "signals": {"BUY": False, "SELL": False}
                                    }
                                    await session.broadcast(payload)
                        except Exception as e:
                            print(f"[WARN] Warmup truncation error: {e}")

                candle_minute_ts = to_ist_iso(candle_minute)
                total = data.get("volume")
                # First snapshot is a baseline. Its partial minute cannot be a complete volume bar.
                volume = float("nan")
                if isinstance(total, (float, int)) and math.isfinite(total) and total >= 0:
                    if previous_volume is not None and total >= previous_volume:
                        volume = total - previous_volume
                    previous_volume = total
                else:
                    previous_volume = None

                if current_candle is None or current_candle['date'] != candle_minute:
                    if current_candle is not None:
                        history.append(current_candle)
                        if len(history) > 2000:
                            history.pop(0)
                    current_candle = {
                        'date': candle_minute,
                        'open': float(tick_price),
                        'high': float(tick_price),
                        'low': float(tick_price),
                        'close': float(tick_price),
                        'volume': volume
                    }
                    candle_new = True
                else:
                    current_candle['high'] = max(current_candle['high'], float(tick_price))
                    current_candle['low'] = min(current_candle['low'], float(tick_price))
                    current_candle['close'] = float(tick_price)
                    current_candle['volume'] += volume
                    candle_new = False

                if "OBI" in chart_specs:
                    depth = data.get("depth") or {}
                    current_candle["bid_volume"] = depth.get("totalBuyQuantity", float("nan"))
                    current_candle["ask_volume"] = depth.get("totalSellQuantity", float("nan"))

                latest_buy = latest_sell = False
                if candle_new and history:
                    if session.pending_strategy:
                        buy_cond, sell_cond = session.pending_strategy
                        session.active_strategy = {"buyDsl": buy_cond.model_dump(), "sellDsl": sell_cond.model_dump()}
                        session.pending_strategy = None
                        chart_specs, labels = chart_requests(buy_cond.model_dump(), sell_cond.model_dump(), [])
                        session.visual_indicators = labels
                        needs_full_feed = any(name == "OBI" or (name in STUDIES and "volume" in STUDIES[name][0])
                                              for name, _ in chart_specs.values())
                        await session.broadcast({"type": "strategy_updated", "visual_indicators": labels, **session.active_strategy})
                    # Signals and displayed strategy values use completed bars only.
                    df = pd.DataFrame(history).set_index("date")
                    session.last_indicators = chart_values(chart_columns(evaluator.registry, df, chart_specs), -1)
                    try:
                        buy_eval = evaluator.evaluate(buy_cond, df) if buy_cond else None
                        sell_eval = evaluator.evaluate(sell_cond, df) if sell_cond else None
                        latest_buy = bool(candle_new and buy_eval is not None and bool(buy_eval['signal'].iloc[-1]))
                        latest_sell = bool(candle_new and sell_eval is not None and bool(sell_eval['signal'].iloc[-1]))

                        buy_str = "YES" if latest_buy else "NO"
                        sell_str = "YES" if latest_sell else "NO"
                        print(f"[{datetime.now().strftime('%H:%M:%S')}] {symbol} LTP: {tick_price} | BUY: {buy_str} | SELL: {sell_str}")
                    except Exception as e:
                        print(f"[DEBUG] Eval error: {e}")

                indicators = session.last_indicators

                try:
                    trade_executed = None
                    sl_triggered = False

                    if session.shares_held > 0 and sl_pct is not None and sl_pct > 0:
                        if sl_type == 'trailing':
                            if tick_price > session.highest_price:
                                session.highest_price = tick_price
                            if tick_price <= session.highest_price * (1 - sl_pct):
                                sl_triggered = True
                        else:
                            if tick_price <= session.buy_price * (1 - sl_pct):
                                sl_triggered = True

                    square_off = (session.product_type == "Intraday" and
                                  (tick_dt_parsed.hour, tick_dt_parsed.minute) >= (15, 15))
                    async with session.order_lock:
                        if session.session_ended:
                            continue
                        if session.pending:
                            trade_executed = await paper_order(session)
                        elif session.shares_held and (sl_triggered or latest_sell or square_off):
                            reason = (f"{sl_type.title()} SL Hit" if sl_triggered else
                                      "Intraday Square Off" if square_off else "Strategy SELL Condition Met")
                            trade_executed = await paper_order(session, "SELL", session.shares_held, reason)
                        elif latest_buy and not session.shares_held and not square_off:
                            budget = min(session.current_capital, session.allocated_capital)
                            # Allow for a quote moving between the tick and order check.
                            qty = math.floor(budget * .98 / tick_price)
                            trade_executed = await paper_order(session, "BUY", qty, "Strategy BUY Condition Met")

                    payload = {
                        "symbol": symbol,
                        "timestamp": to_ist_iso(tick_dt),
                        "market_speed": session.market_speed,
                        "timeframe": timeframe,
                        "visual_indicators": session.visual_indicators,
                        "ltp": tick_price,
                        "price": tick_price,
                        "candle_minute_ts": candle_minute_ts,
                        "candle_new": candle_new,
                        "closed_price": float(history[-1]["close"]) if candle_new and history else None,
                        "signals": {"BUY": latest_buy, "SELL": latest_sell},
                        "indicators": indicators
                    }
                    if trade_executed:
                        payload["trade_executed"] = trade_executed
                    await session.broadcast(payload)
                except TypeError as te:
                    print(f"[ERROR] JSON Serialization failed: {te}")
                except Exception:
                    raise
                        
        if not session.session_ended:
            raise ConnectionError("Feed finished")
    except asyncio.CancelledError:
        print(f"Stopped trading for {symbol}")
    except (websockets.exceptions.ConnectionClosed, asyncio.TimeoutError, Exception) as e:
        print(f"Data stream ended for {symbol} due to {type(e).__name__}: {e}")
        closed = await close_position(session, "Stream ended")
        if not closed:
            await session.broadcast({"order_error": "Stream ended with an unconfirmed exit. Retry Stop."})
        else:
            await session.broadcast({"type": "session_ended", "reason": "stream_ended"})
    finally:
        if session_id in active_sessions and not (session.pending or session.shares_held):
            del active_sessions[session_id]
            print(f"[CLEANUP] Removed {session_id} from active sessions.")


from fastapi import WebSocket, WebSocketDisconnect
import asyncio
import json

@router.websocket("/live")
async def websocket_endpoint(websocket: WebSocket):
    try:
        principal = await session_identity(websocket)
    except HTTPException:
        await websocket.close(code=1008)
        return
    await websocket.accept()
    client_ip = websocket.client.host if websocket.client else "Unknown"
    print(f"[FRONTEND] Client connected: {client_ip}")
    joined_sessions = set()
    
    try:
        while True:
            message = await websocket.receive_text()
            try:
                data = json.loads(message)
                action = data.get("action")
                
                if action == "subscribe":
                    symbols = data.get("symbols", [])
                    requested_inds = data.get("indicators", [])
                    strategy_name = data.get("strategyName")
                    user_id = principal
                    allocated_capital = data.get("allocatedCapital", 0)
                    data_mode = data.get("mode", "simulate")
                    # Explicit session ID sent from sidebar card (rejoin path)
                    explicit_session_id = data.get("sessionId")
                    if data_mode not in ("simulate", "upstox"):
                        data_mode = "simulate"
                        
                    if symbols:
                        symbol = symbols[0].replace('.NS', '').upper()

                        # --- REJOIN PATH: explicit session_id from sidebar card ---
                        if explicit_session_id is not None:
                            existing = active_sessions.get(explicit_session_id)
                            if not existing or existing.user_id != principal:
                                await websocket.send_text(json.dumps({"error": "Session unavailable. Check active deployments before restarting."}))
                                continue
                            existing.active_websockets.add(websocket)
                            joined_sessions.add(explicit_session_id)
                            print(f"[FRONTEND] Rejoining session by ID: {explicit_session_id}")
                            await websocket.send_text(json.dumps({"type": "session_info", "session_id": explicit_session_id}))
                            await existing.replay_to(websocket)
                        else:
                            if not __import__("math").isfinite(float(allocated_capital)) or float(allocated_capital) <= 0:
                                await websocket.send_text(json.dumps({"error":"Positive session capital required"}))
                                continue
                            session_id = uuid4().hex
                            session = TradingSession(session_id, user_id, symbol, strategy_name, allocated_capital, data_mode)
                            active_sessions[session_id] = session
                            session.active_websockets.add(websocket)
                            joined_sessions.add(session_id)
                            print(f"[FRONTEND] Starting new session {session_id}")
                            await websocket.send_text(json.dumps({"type": "session_info", "session_id": session_id}))
                            session.task = asyncio.create_task(
                                connect_data_feed(session_id, symbol, requested_inds, user_id, strategy_name, allocated_capital, mode=data_mode)
                            )
                            
                elif action == "stop":
                    explicit_stop_id = data.get("sessionId")
                    if explicit_stop_id and explicit_stop_id in active_sessions and active_sessions[explicit_stop_id].user_id == principal:
                        print(f"[FRONTEND] Stopping session {explicit_stop_id}")
                        session = active_sessions[explicit_stop_id]
                        if await close_position(session, "Session stopped"):
                            session.session_ended = True
                            if session.task:
                                session.task.cancel()
                            active_sessions.pop(explicit_stop_id, None)
                        else:
                            await websocket.send_json({"order_error": "Exit pending. Retry Stop."})
                    else:
                        print(f"[FRONTEND] Failed to stop: unknown sessionId {explicit_stop_id}")
                            
            except json.JSONDecodeError:
                pass
    except WebSocketDisconnect:
        pass
    except Exception as e:
        print(f"[FRONTEND] WS Error: {e}")
    finally:
        # Remove the disconnected websocket from any sessions it joined
        for session_id in joined_sessions:
            if session_id in active_sessions:
                active_sessions[session_id].active_websockets.discard(websocket)
        print(f"[FRONTEND] Client disconnected: {client_ip}")
