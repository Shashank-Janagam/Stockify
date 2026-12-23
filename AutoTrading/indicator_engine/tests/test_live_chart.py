import asyncio
import json
from unittest.mock import AsyncMock, patch

import pandas as pd
import pytest

import live


def test_simulator_warmup_joins_first_tick_on_same_price_and_minute():
    history = pd.DataFrame({
        "Open": [900, 920], "High": [905, 930], "Low": [895, 915],
        "Close": [902, 925], "Volume": [100, 200],
    }, index=pd.date_range("2026-12-20 09:15", periods=2, freq="min", tz="Asia/Kolkata"))
    first_candle = pd.Timestamp("2026-12-25 12:02", tz="Asia/Kolkata")
    aligned = live.align_simulated_history(history, 993.70, first_candle)
    assert aligned.index[-1] == first_candle - pd.Timedelta(minutes=1)
    assert aligned["Close"].iloc[-1] == pytest.approx(993.70)
    assert aligned["Open"].iloc[0] == pytest.approx(900 * 993.70 / 925)
    assert aligned["Volume"].tolist() == [100, 200]


@pytest.mark.parametrize("interval", ["1D", "1W", "1h", "15m", "5m", "1m"])
def test_studio_feed(interval):
    tick = live.exchange_time("2026-12-21T09:50:00Z")
    assert tick == live.exchange_time(str(int(tick.timestamp() * 1000)))
    index = pd.date_range(end=tick.normalize() - pd.Timedelta(days=1), periods=90,
                          freq={"1D":"B", "1W":"W-MON", "1h":"h", "15m":"15min", "5m":"5min", "1m":"min"}[interval])
    prices = [1100 + i % 9 for i in range(len(index))]
    history = pd.DataFrame({k: prices for k in ("Open", "High", "Low", "Close", "Volume")}, index=index)
    strategy = {"timeframe": interval, "buyDsl": {"operator":"AND", "conditions":[
        {"indicator":"RSI", "params":{"period":14}, "comparison":"<", "value":30},
        {"indicator":"EMA", "params":{"period":20}, "comparison":">",
         "value":{"indicator":"EMA", "params":{"period":50}}},
        {"indicator":"MACD", "params":{"column":"macd"}, "comparison":">",
         "value":{"indicator":"MACD", "params":{"column":"signal"}}},
        {"indicator":"Close", "comparison":"<",
         "value":{"indicator":"BOLLINGER", "params":{"period":20, "column":"lower"}}}
    ]}}
    session = live.TradingSession("fixture", "demo", "INFY", "test", 50000, "upstox")
    socket = AsyncMock()
    session.active_websockets.add(socket)

    async def ticks(*args, **kwargs):
        for ts, price in [(tick.isoformat(), 1112), (int(tick.timestamp()*1000)+1000, 1112.9)]:
            yield {"type":"LIVE_TICK", "symbol":"INFY", "timestamp":ts, "ltp":price}
        session.session_ended = True

    with patch.dict(live.active_sessions, fixture=session), \
         patch.object(live, "get_latest_strategy", return_value=strategy), \
         patch.object(live, "resolve_symbol_via_rest", return_value="INFY"), \
         patch.object(live, "redis_tick_stream", ticks), \
         patch.object(live, "paper_order", AsyncMock(return_value=None)), \
         patch("yfinance.Ticker.history", return_value=history):
        asyncio.run(live.connect_data_feed("fixture", "INFY"))
        asyncio.run(session.replay_to(socket))

    frames = [json.loads(call.args[0]) for call in socket.send_text.call_args_list]
    first, last, replay = frames[90], frames[91], frames[-1]
    assert first["timeframe"] == session.timeframe == "1m"
    assert strategy["timeframe"] == interval
    assert first["candle_new"] and not last["candle_new"]
    assert last["ltp"] == replay["ltp"] == 1112.9
    assert last["indicators"] == replay["indicators"] == frames[89]["indicators"]
    assert len(last["indicators"]) == 6
    assert last["indicators"]["EMA_50"] == history.Close.ewm(span=50, adjust=False).mean().iloc[-1]
    assert "Threshold_30" in last["visual_indicators"]
    assert sum("EMA_50" in f["indicators"] for f in frames[:90]) == 41
    json.dumps(frames, allow_nan=False)


def test_no_history_still_streams_prices_without_orders():
    session = live.TradingSession("empty", "demo", "INFY", "test", 50000, "upstox")
    strategy = {"timeframe":"1D", "buyDsl":{"operator":"AND", "conditions":[
        {"indicator":"SMA", "params":{"period":20}, "comparison":">", "value":0}
    ]}}

    async def ticks(*args, **kwargs):
        yield {"symbol":"INFY", "timestamp":"2026-12-21T09:50:00Z", "ltp":1112.9}
        session.session_ended = True

    with patch.dict(live.active_sessions, empty=session), \
         patch.object(live, "get_latest_strategy", return_value=strategy), \
         patch.object(live, "resolve_symbol_via_rest", return_value="INFY"), \
         patch.object(live, "redis_tick_stream", ticks), \
         patch.object(live, "paper_order", AsyncMock()) as order, \
         patch("yfinance.Ticker.history", return_value=pd.DataFrame()):
        asyncio.run(live.connect_data_feed("empty", "INFY"))
    order.assert_not_awaited()
    assert session.candle_cache[0]["ltp"] == 1112.9
    assert session.candle_cache[0]["indicators"] == {}


@pytest.mark.parametrize("live_update", [False, True])
def test_daily_setup_buys_only_after_minute_closes(live_update):
    session = live.TradingSession("minute", "demo", "INFY", "test", 50000, "upstox")
    strategy = {"timeframe": "1D", "buyDsl": {"operator": "AND", "conditions": [
        {"indicator": "RSI", "params": {"period": 14}, "comparison": "<", "value": 50}
    ]}}
    index = pd.date_range("2026-12-21 09:15", periods=30, freq="min", tz="Asia/Kolkata")
    prices = [100 + i % 2 for i in range(30)]
    history = pd.DataFrame({key: prices for key in ("Open", "High", "Low", "Close", "Volume")}, index=index)
    order = AsyncMock(return_value=None)
    replacement = live.LogicalCondition(**strategy["buyDsl"])
    if live_update:
        strategy["buyDsl"]["conditions"][0]["value"] = -1

    async def ticks(*args, **kwargs):
        for time, price in [("45:00", 101), ("45:59", 90), ("46:01", 95), ("46:02", 96)]:
            if time == "46:01":
                order.assert_not_awaited()
                if live_update:
                    session.pending_strategy = (replacement, replacement)
            yield {"symbol": "INFY", "timestamp": "2026-12-21T09:" + time + "+05:30", "ltp": price}
        session.session_ended = True

    with (patch.dict(live.active_sessions, minute=session),
          patch.object(live, "get_latest_strategy", return_value=strategy),
          patch.object(live, "resolve_symbol_via_rest", return_value="INFY"),
          patch.object(live, "redis_tick_stream", ticks),
          patch.object(live, "paper_order", order),
          patch("yfinance.Ticker.history", return_value=history) as loader):
        asyncio.run(live.connect_data_feed("minute", "INFY"))
    assert loader.call_args.kwargs["interval"] == "1m"
    order.assert_awaited_once()
    assert order.await_args.args[1] == "BUY"
    assert session.candle_cache[-1]["closed_price"] == 90
    assert session.candle_cache[-1]["indicators"]["RSI_14"] < 50
