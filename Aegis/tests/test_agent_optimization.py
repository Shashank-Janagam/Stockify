import time
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from agents.autonomous import agent_runner as runner


class AgentCycle(unittest.TestCase):
    def setUp(self):
        self.agent = dict(id="a", status="running", autonomyLevel="autonomous",
                          virtualCapital=10000, cashBalance=10000, walletAvailable=10000, dailyPnl=0,
                          quotes=[dict(symbol="TCS.NS", price=100, changePct=1, timestamp=time.time())])
        self.indicators = dict(TCS=dict(rsi14=45, ema9=100, ema21=102, sma50=102, macdHist=0.2))
        for name, value in [("_fetch_monitor_signals", []), ("_get_cached_news_headlines", []),
                            ("_fetch_monitor_analysis", (self.indicators, ""))]:
            stub = patch.object(runner, name, return_value=value)
            stub.start()
            self.addCleanup(stub.stop)

    def run_agent(self):
        return runner.run_autonomous_cycle(self.agent, [], "u")

    @patch.object(runner.time, "sleep")
    @patch.object(runner, "get_llm")
    def test_retry_and_modes(self, model, sleep):
        buy = SimpleNamespace(content=[{"text": '{"action":"BUY","symbol":"TCS"}'}])
        model.return_value.invoke.side_effect = [TimeoutError(), buy, buy, buy]
        result = self.run_agent()
        self.assertEqual(result["orderRequest"]["quantity"], 18)
        sleep.assert_called_once()
        self.agent["autonomyLevel"] = "user_approval"
        result = self.run_agent()
        self.assertIsNone(result["orderRequest"])
        self.assertEqual(result["pendingApproval"]["side"], "BUY")
        self.agent["autonomyLevel"] = "research_only"
        self.assertIsNone(self.run_agent()["orderRequest"])

    @patch.object(runner, "get_llm")
    def test_wallet_sizing(self, model):
        model.return_value.invoke.return_value.content = '{"action":"BUY","symbol":"TCS"}'
        self.agent["walletAvailable"] = 250
        result = self.run_agent()
        self.assertEqual(result["orderRequest"]["quantity"], 2)
        self.agent["walletAvailable"] = 0
        self.assertIsNone(self.run_agent()["orderRequest"])
        self.assertEqual(model.return_value.invoke.call_count, 1)

    @patch.object(runner, "get_llm")
    def test_missing_data_and_risk(self, model):
        self.agent["dailyPnl"] = -250
        self.assertIsNone(self.run_agent()["orderRequest"])
        self.agent["dailyPnl"] = 0
        self.indicators.clear()
        self.assertIsNone(self.run_agent()["orderRequest"])
        model.assert_not_called()

    @patch.object(runner, "get_llm")
    def test_bad_symbol_and_timeout(self, model):
        model.return_value.invoke.return_value.content = '{"action":"BUY","symbol":"OTHER"}'
        self.assertEqual(self.run_agent()["decision"]["error"], "ValueError")
        model.return_value.invoke.side_effect = TimeoutError()
        with patch.object(runner.time, "sleep"):
            self.assertEqual(self.run_agent()["decision"]["error"], "TimeoutError")
        # Invalid symbol once, then two primary attempts and one fallback attempt.
        self.assertEqual(model.return_value.invoke.call_count, 4)

    @patch.object(runner, "get_llm")
    def test_entry_filter_and_cap(self, model):
        model.return_value.invoke.return_value.content = '{"action":"BUY","symbol":"TCS"}'
        self.agent.update(entryFilter="emaBullish", confirmationBars=2, maxOrderAmount=250)
        result = self.run_agent()
        self.assertIsNone(result["orderRequest"])
        self.assertIn("confirmation", result["validationReason"])
        self.indicators["TCS"].update(ema9=102, ema21=100, series=[dict(ema9=102, ema21=100)] * 2)
        result = self.run_agent()
        self.assertEqual(result["orderRequest"]["quantity"], 2)
        self.assertEqual(result["sizing"]["orderLimit"], 250)
        self.assertEqual(result["indicators"]["ema9"], 102)
        self.agent["entryBlocked"] = "Paused"
        self.assertIsNone(self.run_agent()["orderRequest"])

    def test_independent_exit_policy(self):
        self.agent.update(dailyLossLimitPct=8, stopLossPct=4, entryBlocked="Paused",
                          positions=[dict(symbol="TCS.NS", avgPrice=103, quantity=2,
                                          exitPolicy=dict(stopLossPct=2, takeProfitPct=5))])
        self.assertEqual(self.run_agent()["orderRequest"]["side"], "SELL")
        self.agent["autonomyLevel"] = "user_approval"
        self.assertEqual(self.run_agent()["pendingApproval"]["side"], "SELL")

    def test_gemini_deadline(self):
        from models import llm_factory
        with patch.object(llm_factory, "next_gemini_key", return_value="test"), \
             patch.object(llm_factory, "ChatGoogleGenerativeAI") as provider:
            llm_factory.get_llm(model="gemini-3.5-flash-lite", agent_cycle=True)
            self.assertGreaterEqual(provider.call_args.kwargs["timeout"], 10)
            self.assertEqual(provider.call_args.kwargs["model"], "gemini-3.5-flash-lite")


if __name__ == "__main__":
    unittest.main()
