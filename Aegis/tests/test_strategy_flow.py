import json
import asyncio
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from langchain_core.messages import HumanMessage, AIMessage, ToolMessage
from tools import strategy_tools as tools
from tools.strategy_config import studio_config
from graphs.strategy_read import CARD, studio_read

CONFIG = {"configurable": {"uid": "fixture", "thread_id": "test-strategy", "model": "fixture"}}


def sample():
    def group(op, value):
        return {"operator": "AND", "conditions": [
            {"indicator": "RSI", "params": {"period": 14}, "comparison": op, "value": value}]}
    return {"name": "Sample RSI", "tickers": ["TCS"], "timeframe": "15m", "initial_capital": 45000,
            "startDate": "2025-01-01", "endDate": "2025-03-01", "stop_loss_type": "fixed",
            "startTime": "10:00", "endTime": "14:00", "stopLossPct": 0.5,
            "buy_strategy": group("<", 25), "sell_strategy": group(">", 75)}


def draft(text):
    return json.loads(text.split("```json")[1].split("```")[0])


class StrategyFlow(unittest.TestCase):
    def test_polite_creation_and_specialist_fallback(self):
        from agents.strategyAgent import run_strategy
        from graphs.strategy_read import strategy_request
        for question in ("Can you generate a strategy for IT stocks?",
                         "I want you to create a strategy with a trailing stop",
                         "Develop two strategies for TCS"):
            self.assertTrue(strategy_request({"user_id":"fixture",
                "messages":[HumanMessage(content=question)]}))
            with patch.object(tools, "prepare_strategy_draft") as prepare, \
                    patch("agents.base.create_react_agent") as agent, \
                    patch.object(tools, "run_adhoc_backtest") as backtest:
                prepare.invoke.return_value = "draft fixture"
                result = run_strategy({"user_id":"fixture",
                    "messages":[HumanMessage(content=question)],
                    "task":{"goal":"Generate and backtest a strategy"}})
                self.assertEqual(result["results"]["t0"]["data"]["prepare_strategy_draft"], "draft fixture")
                agent.assert_not_called()
                backtest.invoke.assert_not_called()

    def test_save_has_no_backtest_tools(self):
        from agents.strategyAgent import run_strategy
        with patch("agents.base.create_react_agent") as agent:
            agent.return_value.invoke.return_value = {"messages":[
                ToolMessage(name="save_strategy",tool_call_id="1",content='{"success":true}')]}
            run_strategy({"user_id":"fixture", "messages":[HumanMessage(content="Save my strategy")],
                          "task":{"goal":"Save and backtest"}})
            names = {t.name for t in agent.call_args.kwargs["tools"]}
            self.assertIn("save_strategy",names)
            self.assertNotIn("run_adhoc_backtest",names)
            self.assertNotIn("submit_strategy_for_backtest",names)

    def test_streamed_draft(self):
        import server
        async def stream():
            return [json.loads(event.removeprefix("data: ")) async for event in server._stream_graph(
                [server.ChatMessage(role="user",content="Build a TCS strategy using RSI")],
                "draft-fixture", "fixture")]
        with patch("models.llm_factory.get_llm") as llm, patch.object(tools,"_fetch_all_saved_strategies") as db:
            llm.return_value.invoke.return_value = AIMessage(content=json.dumps(sample()))
            events = asyncio.run(stream())
            tokens = [e["text"] for e in events if e["type"] == "token"]
            self.assertEqual(len(tokens),1)
            self.assertEqual(draft(tokens[0])["config"]["capital"],45000)
            db.assert_not_called()

    def test_save_does_not_backtest(self):
        from agents.strategyAgent import run_strategy
        history = [HumanMessage(content="Save Sample RSI")]
        with patch("agents.base.create_react_agent") as agent, patch.object(tools,"_fetch_all_saved_strategies") as db:
            agent.return_value.invoke.return_value = {"messages": history + [
                ToolMessage(name="save_strategy", tool_call_id="1", content='{"success":true}'),
                AIMessage(content="Saved")]}
            result = run_strategy({"user_id":"fixture", "messages":history, "task":{"goal":"Save Sample RSI"}})
            self.assertTrue(result["results"]["t0"]["data"]["save_strategy"]["success"])
            db.assert_not_called()

    def test_save_requires_acknowledgement(self):
        with patch.object(tools.requests,"post") as post:
            post.return_value.status_code = 200
            post.return_value.json.return_value = {"success":False}
            result = tools.save_strategy.invoke({"name":"Sample RSI","strategy_json":json.dumps(sample())},config=CONFIG)
            self.assertIn("error",json.loads(result))

    def test_create(self):
        from graphs.builder import build_graph
        with patch("models.llm_factory.get_llm") as llm, patch.object(tools,"_fetch_all_saved_strategies") as db, \
                patch("graphs.nodes.do_parse_intent") as parser:
            llm.return_value.invoke.return_value = AIMessage(content=json.dumps(sample()))
            result = build_graph(adaptive=True).invoke({"user_id":"fixture", "model":"fixture",
                "messages":[HumanMessage(content="Create a strategy using RSI on TCS")]}, CONFIG)
            config = draft(result["messages"][-1].content)["config"]
            self.assertEqual(config["stopLossPct"], 0.5)
            self.assertEqual(config["tickers"], ["TCS.NS"])
            llm.return_value.invoke.assert_called_once()
            db.assert_not_called()
            parser.assert_not_called()

    def test_save_reload_edit_and_backtest(self):
        with patch("models.llm_factory.get_llm") as llm, patch.object(tools.requests,"post") as post:
            llm.return_value.invoke.return_value = AIMessage(content=json.dumps(sample()))
            post.return_value.status_code = 201
            post.return_value.json.return_value = {"success":True,"id":"123"}
            saved = tools.save_strategy.invoke({"name":"Sample RSI","description":"RSI on TCS"}, config=CONFIG)
            self.assertTrue(json.loads(saved)["success"])
            record = dict(post.call_args.kwargs["json"], _id="123")
            self.assertIsInstance(record["buyDsl"], str)
            self.assertEqual(record["stopLossPct"], 0.5)
            with patch.object(tools,"_fetch_all_saved_strategies",return_value=[record]) as db:
                text = tools.prepare_strategy_draft.invoke({"description":"Edit Sample RSI strategy"},config=CONFIG)
                card = draft(text)
                self.assertEqual(card["strategyId"],"123")
                spec = card["config"]
                self.assertEqual(spec,studio_config(sample()))
                spec["buyDsl"]["conditions"][0]["value"] = 21
                post.return_value.json.return_value = {"success":False,"error":"fixture"}
                studio_read({"user_id":"fixture", "messages":[HumanMessage(content=CARD+json.dumps(spec))]},CONFIG)
                payload = post.call_args.kwargs["json"]
                self.assertEqual(payload["buy_strategy"]["conditions"][0]["value"],21)
                self.assertEqual(payload["stop_loss_pct"],0.005)
                db.assert_called_once()
                llm.return_value.invoke.assert_called_once()

    def test_bad_config_and_missing_identity(self):
        for bad in ({"capital":0},{"stopLossPct":101},{"buy_strategy":{}},{"tickers":[]},
                    {"sell_strategy":{"operator":"AND","conditions":[]}}):
            with self.assertRaises(ValueError):
                studio_config({**sample(),**bad})
        with patch.object(tools.requests,"get") as get, patch.object(tools,"_get_mongo_strategies",return_value=[]):
            self.assertEqual(tools._fetch_all_saved_strategies(None),[])
            self.assertEqual(tools._fetch_all_saved_strategies(CONFIG),[])
            get.assert_not_called()
