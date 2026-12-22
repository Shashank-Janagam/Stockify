import asyncio
from datetime import datetime
from unittest.mock import AsyncMock, patch

import pandas as pd

from Simulatedata import IST, MarketClock, UpstoxSimulationServer


def test_clock_rollover_and_rate_change():
    seconds = [0]
    clock = MarketClock(start=datetime(2026, 12, 18, tzinfo=IST), timer=lambda: seconds[0])
    seconds[0] = 1
    assert clock.now().strftime("%H:%M") == "09:16"
    seconds[0] = 374
    assert clock.now().strftime("%H:%M") == "15:29"
    seconds[0] = 375
    assert clock.now() == datetime(2026, 12, 21, 9, 15, tzinfo=IST)
    clock.set_speed(15)
    seconds[0] += 4
    assert clock.now().strftime("%H:%M") == "09:16"


def test_redis_clock_keeps_wall_time_and_closes_minute_candle():
    import live

    seconds = [0]
    server = UpstoxSimulationServer()
    server.clock = MarketClock(start=datetime(2026, 12, 18, tzinfo=IST), timer=lambda: seconds[0])
    session = live.TradingSession("clock", "demo", "INFY", "test", 50000, "upstox")
    strategy = {"timeframe":"1D", "buyDsl":{"operator":"AND", "conditions":[
        {"indicator":"SMA", "params":{"period":1}, "comparison":">", "value":105}
    ]}}
    order = AsyncMock(return_value=None)

    async def ticks(*args):
        for t, price in [(0, 110), (1, 90)]:
            seconds[0] = t
            wall = datetime.now(IST).isoformat()
            tick = {"symbol":"INFY", "timestamp":wall, "ltp":price}
            if t == 1:
                await server._publish_tick(tick)
            else:
                await server._publish_ticks_batch([tick])
            assert tick["timestamp"] == wall
            yield tick
            if t == 0:
                order.assert_not_awaited()
        session.session_ended = True

    with patch.dict(live.active_sessions, clock=session), \
         patch.object(live, "get_latest_strategy", return_value=strategy), \
         patch.object(live, "resolve_symbol_via_rest", return_value="INFY"), \
         patch.object(live, "redis_tick_stream", ticks), \
         patch.object(live, "paper_order", order), \
         patch("yfinance.Ticker.history", return_value=pd.DataFrame()):
        asyncio.run(live.connect_data_feed("clock", "INFY"))
    order.assert_awaited_once()
    assert order.await_args.args[1] == "BUY"
    assert session.last_indicators["SMA_1"] == 110
    assert session.timeframe == "1m"
