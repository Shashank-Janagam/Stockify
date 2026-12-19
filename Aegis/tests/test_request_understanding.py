import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from langchain_core.messages import HumanMessage, AIMessage
from tools.request_period import apply_period
from graphs.strategy_read import studio_read
from models.schemas import Intent


class RequestUnderstanding(unittest.TestCase):
    def test_periods_preserve_settings_and_month_boundaries(self):
        original = dict(endDate="2026-03-31", startDate="2025-03-31", timeframe="1D", capital=100000)
        for request in ("backtest on one month data", "modify from 1y to 1m"):
            result = apply_period(original, request)
            self.assertEqual(result["startDate"], "2026-02-28")
            self.assertEqual(result["timeframe"], "1D")
            self.assertEqual(result["capital"], 100000)
        self.assertEqual(original["startDate"], "2025-03-31")
        self.assertEqual(apply_period(original,"use 1m candles"), original)

    def test_unresolved_request_requires_clarification(self):
        from parsers.intentParser import parse_intent
        with patch("parsers.intentParser.get_llm") as model:
            model.return_value.with_structured_output.return_value.invoke.return_value = Intent(
                agent="execution", goal="Transfer funds", unresolved=["destination account"])
            result = parse_intent([HumanMessage(content="send it there")])
            self.assertTrue(result.needs_clarification)
            self.assertEqual(result.request_text,"send it there")

    def test_explicit_period_overrides_saved_dates(self):
        from tools import strategy_tools
        spec = dict(name="Fixture", startDate="2025-12-17",endDate="2026-12-17",timeframe="1D")
        with patch.object(strategy_tools,"_load_saved_strategy",return_value=spec), \
                patch.object(strategy_tools,"_run_backtest",return_value=(None,"fixture")) as run:
            strategy_tools.submit_strategy_for_backtest.invoke(
                {"strategy_name":"Fixture","period":"1mo"},config={"configurable":{"uid":"fixture"}})
            self.assertEqual(run.call_args.args[0]["startDate"],"2026-11-17")
            self.assertEqual(spec["startDate"],"2025-12-17")

    def test_backtest_this_uses_latest_draft(self):
        from test_strategy_flow import sample, CONFIG
        payload = {"status":"strategy_draft","config":sample()}
        payload["config"]["startDate"] = "2025-02-01"
        state = {"user_id":"fixture","messages":[
            AIMessage(content="```json\n"+json.dumps(payload)+"\n```"),
            HumanMessage(content="back test this")]}
        with patch("tools.strategy_tools.submit_strategy_for_backtest") as submit:
            submit.invoke.return_value = "fixture"
            studio_read(state,CONFIG)
            sent=json.loads(submit.invoke.call_args.args[0]["strategy_json"])
            self.assertEqual(sent["startDate"],"2025-02-01")
