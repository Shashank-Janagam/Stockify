import asyncio
import json
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from langchain_core.messages import HumanMessage, AIMessage
from graphs import adaptive_router as ar

def state(text, **extra):
    return {"messages": [HumanMessage(content=text)], **extra}

def quote(**extra):
    return {"symbol": "TCS", "yf_symbol": "TCS.NS", "currency": "INR",
            "current_price": 1234.0, "regularMarketPreviousClose": 1200.0, **extra}

class AdaptiveRoutingTests(unittest.TestCase):
    def test_narrow_reads(self):
        for prompt in ("What is the current price of TCS?", "TCS stock price", "get quote for TCS.NS"):
            self.assertEqual(ar.choose_read(state(prompt))["symbol"], "TCS")
        self.assertEqual(ar.choose_read(state("RSI(14) of TCS on 1D"))["period"], 14)
        self.assertEqual(ar.choose_read(state("EMA 50 for TCS on 1W"))["timeframe"], "1W")
    def test_unsafe_or_ambiguous_go_to_original(self):
        for prompt in ("Buy TCS", "price of TCS then buy 5", "price of TCS and INFY",
                       "what is the price of my holdings", "create a strategy for TCS",
                       "RSI of TCS", "price of UNKNOWN", "price of nan",
                       "EMA 500 for TCS", "confirm", "sell all", "create alert for TCS",
                       "price of TCS and execute trade", "my balance", "deploy strategy"):
            self.assertEqual(ar.route_entry(state(prompt)), "parse_intent", prompt)
        self.assertEqual(ar.route_entry(state("price of TCS", pending_action={"id":"1"})), "parse_intent")
        self.assertEqual(ar.route_entry({"messages":[HumanMessage(content="Buy TCS"),AIMessage(content="Confirm?"),HumanMessage(content="price of TCS")]}), "parse_intent")
    def test_quote_validation(self):
        sel=ar.choose_read(state("price of TCS"))
        s=ar.format_quote(quote(),sel)
        self.assertIn("1,234.00",s);self.assertIn("UNKNOWN",s);self.assertIn("live_stock_chart",s)
        for data in (quote(current_price=float("nan")),quote(current_price=False),quote(current_price=0),quote(symbol="INFY"),
                     quote(currency="USD"),quote(yf_symbol="INFY.NS"),{"error":"missing"}):
            with self.assertRaises(ValueError):ar.format_quote(data,sel)
        self.assertIn("Previous close/day change unavailable",ar.format_quote(quote(regularMarketPreviousClose=None),sel))
        self.assertNotIn("live_stock_chart", ar.format_quote(quote(source="simulator_feed"),sel))
        with self.assertRaises(ValueError):ar.format_quote(quote(yf_symbol="TCS.BO"),ar.choose_read(state("price of TCS.NS")))
    def test_indicator_validation(self):
        sel=ar.choose_read(state("RSI 14 for TCS on 1D"))
        data={"success":True,"symbol":"TCS","yf_symbol":"TCS.NS","indicator":"RSI","period":14,"timeframe":"1D","value":52.5}
        self.assertIn("52.50",ar.format_indicator(data,sel))
        for extra in ({"period":15},{"value":None},{"value":101},{"timeframe":"1W"},{"indicator":"EMA"}):
            with self.assertRaises(ValueError):ar.format_indicator({**data,**extra},sel)
    def test_direct_read_calls_only_named_read_tool(self):
        with patch("tools.market_tools.get_stock_quote") as q, patch("tools.market_tools.get_technicals") as tech:
            q.invoke.return_value=json.dumps(quote())
            result=ar.direct_read(state("price of TCS"),{"configurable":{"thread_id":"unit"}})
            self.assertIn("1,234.00",result["messages"][0].content)
            q.invoke.assert_called_once();tech.invoke.assert_not_called()
            q.invoke.side_effect=RuntimeError("provider failed")
            self.assertIn("couldn't verify",ar.direct_read(state("price of TCS"),{})["messages"][0].content)
            with self.assertRaises(ValueError):ar.direct_read(state("buy TCS"),{})
    def test_compiled_graph_keeps_original_and_checkpoint_state(self):
        from graphs.builder import build_graph
        from graphs.market_graph import market_graph
        from graphs.adaptive_graph import adaptive_graph
        self.assertIs(adaptive_graph.checkpointer,market_graph.checkpointer)
        self.assertNotIn("direct_read",build_graph().get_graph().nodes)
        self.assertIn("direct_read",build_graph(adaptive=True).get_graph().nodes)
        g=build_graph(adaptive=True)
        cfg={"configurable":{"thread_id":"adaptive-unit-quote"}}
        with patch("tools.market_tools.get_stock_quote") as q:
            q.invoke.return_value=json.dumps(quote())
            result=g.invoke(state("price of TCS"),config=cfg)
        self.assertIn("1,234.00",result["messages"][-1].content)
        self.assertEqual(len(g.get_state(cfg).values["messages"]),2)
    def test_server_selection_and_sse(self):
        import server
        with patch.dict(os.environ,{"AEGIS_ADAPTIVE_ENABLED":"true"}):
            self.assertIs(server.select_chat_graph("deep"),server.adaptive_graph)
            self.assertIs(server.select_chat_graph("fast"),server.adaptive_graph)
            self.assertIs(server.select_chat_graph("original"),server.market_graph)
            with patch("tools.market_tools.get_stock_quote") as q:
                q.invoke.return_value=json.dumps(quote())
                async def stream():
                    return [x async for x in server._stream_graph([server.ChatMessage(role="user",content="price of TCS")],"adaptive-unit-sse")]
                events=[json.loads(x.removeprefix("data: ")) for x in asyncio.run(stream())]
                self.assertTrue(any(x["type"]=="token" and "1,234.00" in x["text"] for x in events))
                self.assertEqual(events[-1]["type"],"done")
                self.assertFalse(any(x["type"]=="error" for x in events))
        with patch.dict(os.environ,{"AEGIS_ADAPTIVE_ENABLED":"false"}):
            self.assertIs(server.select_chat_graph("deep"),server.market_graph)

    def test_sync_endpoint_uses_adaptive_path(self):
        import server
        with patch.dict(os.environ,{"AEGIS_ADAPTIVE_ENABLED":"true"}), patch("tools.market_tools.get_stock_quote") as q:
            q.invoke.return_value=json.dumps(quote())
            req=server.ChatRequest(messages=[server.ChatMessage(role="user",content="price of TCS")],thread_id="adaptive-unit-sync")
            result=asyncio.run(server.chat_sync(req))
            self.assertIn("1,234.00",result["response"])
            q.invoke.assert_called_once()
