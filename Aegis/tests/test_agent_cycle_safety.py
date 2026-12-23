from unittest.mock import patch
import time
from agents.autonomous import agent_runner as runner


def test_hold_and_model_failure_never_become_buys():
    state = {"agent":{"status":"running","autonomyLevel":"autonomous"},
             "market_snapshot":[{"symbol":"TCS.NS","price":100,"changePct":10}]}
    with patch.object(runner,"get_llm") as llm:
        llm.return_value.invoke.return_value.content = '{"action":"HOLD"}'
        assert runner.reasoning_node(state)["reasoning_output"]["action"] == "HOLD"
        llm.side_effect = TimeoutError()
        assert runner.reasoning_node(state)["reasoning_output"]["action"] == "HOLD"


def test_quote_age_and_daily_loss():
    assert runner.fresh_quote(100,time.time())
    assert not runner.fresh_quote(100,time.time()-61)
    assert not runner.fresh_quote(100,None)
    state = {"agent":{"virtualCapital":1000,"cashBalance":1000,"walletAvailable":1000},
             "planned_order":{"symbol":"TCS.NS","quantity":1,"price":100,"side":"BUY"}}
    assert not runner.validation_node(state)["validation_ok"]
    state["agent"]["dailyPnl"] = -20
    assert not runner.validation_node(state)["validation_ok"]
    state["agent"]["dailyPnl"] = 0
    assert runner.validation_node(state)["validation_ok"]
    state["planned_order"]["side"] = "SELL"
    state["agent"]["dailyPnl"] = None
    assert runner.validation_node(state)["validation_ok"]
