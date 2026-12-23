import numpy as np
import pandas as pd
import pytest

from indicator_engine.registry import registry
from indicator_engine.studies import STUDIES, _spec
from indicator_engine.dsl.models import ComparisonCondition


def bars():
    x = np.arange(320)
    c = 100 + np.sin(x / 4) + np.cos(x / 7) + x / 20
    return pd.DataFrame(dict(open=c-.1, high=c+.5, low=c-.5, close=c, volume=100+x%31))


@pytest.mark.parametrize("name", sorted(STUDIES))
def test_extended_study(name):
    frame = bars()
    for col in _spec["components"].get(name.lower(), [None]):
        params = {**STUDIES[name][1]}
        if col:
            params["column"] = col
        ComparisonCondition(indicator=name, params=params, comparison=">", value=1)
        result = registry.calculate(name, frame, params)
        assert result.index.equals(frame.index)
        assert np.isfinite(result.iloc[-1]), (name, col)


def test_study_inputs():
    with pytest.raises(ValueError):
        registry.validate("STOCH", {"column": "unknown"})
    with pytest.raises(ValueError):
        registry.validate("ATR", {"period": -1})
    frame = bars()
    frame.loc[319, "volume"] = np.nan
    assert pd.isna(registry.calculate("VWAP", frame, {}).iloc[-1])
    assert registry.calculate("RANGE", frame, {}).iloc[-1] == pytest.approx(1)


def test_full_feed_indicators_on_closed_minutes():
    import asyncio
    from unittest.mock import AsyncMock, patch
    import live

    session = live.TradingSession("book", "demo", "INFY", "test", 50000, "upstox")
    strategy = {"buyDsl": {"operator": "AND", "conditions": [
        {"indicator": "OBI", "comparison": ">", "value": 0.2},
        {"indicator": "RELATIVEVOLUME", "params": {"period": 2}, "comparison": ">", "value": 1.1}
    ]}}
    order = AsyncMock(return_value=None)

    async def ticks(*args, full):
        assert full
        for minute, total in enumerate([50000, 50010, 50020, 50050, 50051], start=15):
            order.assert_not_awaited()
            yield {"symbol": "INFY", "timestamp": f"2026-12-21T09:{minute}:00+05:30",
                   "ltp": 100, "volume": total, "depth": {"totalBuyQuantity": 90, "totalSellQuantity": 30}}
        session.session_ended = True

    with (patch.dict(live.active_sessions, book=session),
          patch.object(live, "get_latest_strategy", return_value=strategy),
          patch.object(live, "resolve_symbol_via_rest", return_value="INFY"),
          patch.object(live, "redis_tick_stream", ticks),
          patch.object(live, "paper_order", order),
          patch("yfinance.Ticker.history", return_value=pd.DataFrame())):
        asyncio.run(live.connect_data_feed("book", "INFY"))
    order.assert_awaited_once()
    assert session.candle_cache[-1]["indicators"]["OBI"] == 0.5
    assert session.candle_cache[-1]["indicators"]["RELATIVEVOLUME_period2"] == 1.5
