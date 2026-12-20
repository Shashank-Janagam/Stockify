"""Held-out edge checks in addition to the frozen research cases."""
from datetime import datetime
import asyncio
import pandas as pd
import pytest
from pydantic import ValidationError
from indicator_engine.dsl import DSLEvaluator, ComparisonCondition, LogicalCondition
from indicator_engine.risk import parse_stop_loss
from indicator_engine.candles import candle_bucket
from indicator_engine.registry import registry

def test_crossing_is_event_and_not_persistent():
    values = pd.DataFrame({"close":[9,10,11,12,9,8,11]})
    condition = ComparisonCondition(indicator="Close",comparison="crosses_above",value=10)
    assert DSLEvaluator().evaluate(condition,values)["signal"].tolist()==[False,False,True,False,False,False,True]
    condition = ComparisonCondition(indicator="Close",comparison="crosses_below",value=10)
    assert DSLEvaluator().evaluate(condition,values)["signal"].tolist()==[False,False,False,False,True,False,False]

def test_warmup_never_triggers_inequality():
    condition = ComparisonCondition(indicator="EMA",params={"period":3},comparison="!=",value=0)
    assert DSLEvaluator().evaluate(condition,pd.DataFrame({"close":[1.,2.,3.]}))["signal"].tolist()==[False,False,True]

@pytest.mark.parametrize("points,fraction",[(0.5,.005),(1,.01),(2,.02),(100,1)])
def test_risk_unit_contract(points,fraction):
    assert parse_stop_loss({"stopLossPct":points,"stopLossType":"fixed"}) == (fraction,"fixed")
    assert parse_stop_loss({"stop_loss_pct":fraction,"stop_loss_type":"fixed"}) == (fraction,"fixed")
    with pytest.raises(ValueError):
        parse_stop_loss({"stopLossPct":points,"stop_loss_pct":fraction/2,"stopLossType":"fixed"})

def test_reject_unknown_components_and_parameters():
    for spec in (dict(indicator="MACD"),dict(indicator="BOLLINGER"),
                 dict(indicator="RSI",params={"period":14,"unexpected":2}),
                 dict(indicator="EMA",params={"period":-1})):
        with pytest.raises(ValidationError):
            ComparisonCondition(**spec,comparison=">",value=0)

def test_obi_requires_real_orderbook():
    with pytest.raises(KeyError):
        registry.calculate("OBI",pd.DataFrame({"close":[1],"open":[1],"volume":[100]}),{})

def test_saved_timeframe_buckets():
    tick=datetime(2026,12,17,10,22,59)
    assert candle_bucket(tick,"15m")==datetime(2026,12,17,10,15)
    assert candle_bucket(tick,"1h")==datetime(2026,12,17,10,15)
    assert candle_bucket(tick,"1D")==datetime(2026,12,17)
    assert candle_bucket(tick,"1W")==datetime(2026,12,14)
    with pytest.raises(ValueError):candle_bucket(tick,"unsupported")

def test_no_data_does_not_claim_total_loss(monkeypatch):
    import backtest
    class Request:
        async def json(self):
            rule={"operator":"AND","conditions":[{"indicator":"Close","comparison":">","value":1}]}
            return {"ticker":"TCS.NS","buy_strategy":rule,"sell_strategy":rule,"initial_capital":100000}
    monkeypatch.setattr(backtest.yf,"download",lambda *a,**kw:pd.DataFrame())
    result=asyncio.run(backtest.evaluate_strategy(Request()))
    assert result["success"] is False
    assert "portfolio_summary" not in result


def test_portfolio_drawdown_offsets_and_missing_bars():
    from backtest import portfolio_drawdown
    a = pd.Series({1: 100, 2: 80, 3: 70})
    b = pd.Series({2: 120, 4: 110})
    assert portfolio_drawdown([a, b], 100) == -10
    assert portfolio_drawdown([a, 200 - a], 100) == 0
    assert portfolio_drawdown([a], 100) == -30
