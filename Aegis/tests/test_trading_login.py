import asyncio
import json
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from langgraph.graph import StateGraph, START, END
from trading_context import trading_login, trading_headers
from tools.algo_tools import start_algo_session, get_active_algo_sessions, stop_algo_session


class TradingLoginTests(unittest.IsolatedAsyncioTestCase):
    async def test_isolation(self):
        graph = StateGraph(dict)
        graph.add_node("read", lambda state: trading_headers(state["uid"]))
        graph.add_edge(START, "read")
        graph.add_edge("read", END)
        app = graph.compile()

        async def run(uid, cookies, headers):
            with trading_login(SimpleNamespace(cookies=cookies, headers=headers), uid):
                with self.assertRaises(PermissionError):
                    trading_headers("other")
                return await app.ainvoke({"uid": uid})

        results = await asyncio.gather(
            run("a", {"session": "fake.a", "other": "ignored"}, {}),
            run("b", {}, {"authorization": "Bearer fake.b"}))
        self.assertEqual(results, [{"Cookie": "session=fake.a"}, {"Authorization": "Bearer fake.b"}])
        with self.assertRaises(PermissionError):
            trading_headers("a")

    def test_session_calls(self):
        cfg = {"configurable": {"uid": "a"}}
        with patch("tools.algo_tools.requests") as http, trading_login(
                SimpleNamespace(cookies={"session": "fake.a"}, headers={}), "a"):
            http.post.return_value.status_code = 200
            http.post.return_value.json.return_value = {"success": True}
            args = {"strategy": "December MACD", "symbol": "INFY", "capital": 1000}
            self.assertTrue(json.loads(start_algo_session.invoke(args, cfg))["success"])
            stop_algo_session.invoke({"session_id": "fixture"}, cfg)
            http.get.return_value.status_code = 401
            self.assertIn("PaperBull", get_active_algo_sessions.invoke({}, cfg))
            for call in [http.post.call_args_list[1], http.post.call_args_list[2], http.get.call_args]:
                self.assertEqual(call.kwargs["headers"], {"Cookie": "session=fake.a"})
                self.assertFalse(call.kwargs["allow_redirects"])
