import json
import os
import sys
import unittest
from pathlib import Path
from threading import Barrier
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from langchain_core.messages import HumanMessage
from graphs import analytics as a
from tools.read_sql import compile_query


def state(text):
    return {"messages": [HumanMessage(content=text)], "user_id": "alice"}


CFG = {"configurable": {"uid": "alice"}}


class Display(unittest.TestCase):
    def test_shared_row_cap(self):
        from graphs.account_display import render
        from tools.read_sql import LIMIT
        rows = [{"symbol": f"S{i}", "quantity": 2} for i in range(LIMIT + 1)]
        for data in (rows, {"portfolio_summary": {"holdings": rows}}):
            result = render(data)
            self.assertIn(f"| S{LIMIT - 1} |", result)
            self.assertNotIn(f"| S{LIMIT} |", result)

    def test_holdings(self):
        from graphs.account_display import render
        text = render({"portfolio_summary": {"summary": {"currentValue": 1050831.98,
                       "monthlyRealizedPnL": -2057.58}, "holdings": []}})
        self.assertIn("₹10,50,831.98", text)
        self.assertIn("-₹2,057.58", text)
        self.assertNotIn("json", text)

    def test_monthly(self):
        from graphs.account_display import subtotals
        rows = [{"created_at": "2026-12-01", "type": "DEBIT", "amount": 10},
                {"created_at": "2026-12-02", "type": "CREDIT", "amount": 15}]
        self.assertEqual(subtotals(rows)["monthly_cash_flow"]["2026-12"]["net_cash_flow"], 5)
        self.assertEqual(subtotals(rows * 50)["oldest_month_may_be_partial"], "2026-12")
        self.assertIsNone(subtotals([{}]))


class Compiler(unittest.TestCase):
    def test_reject(self):
        for query in [
            "DELETE FROM trades", "SELECT price FROM trades; DROP TABLE trades",
            "SELECT * FROM trades", "SELECT user_id FROM trades", "SELECT uid FROM users",
            "SELECT price FROM public.trades", "SELECT price INTO stolen FROM trades",
            "SELECT price FROM trades FOR UPDATE", "SELECT price FROM trades, orders",
            "SELECT pg_sleep(1) FROM orders", "SELECT set_config('aegis.uid','x',true) FROM orders",
            "SELECT price FROM trades WHERE price=(SELECT price FROM orders)",
            "SELECT price FROM trades UNION SELECT price FROM orders",
            "WITH t AS (DELETE FROM orders RETURNING *) SELECT price FROM trades",
            'SELECT price AS "x;drop table t" FROM trades',
        ]:
            with self.subTest(query=query), self.assertRaises(Exception):
                compile_query(query)

    def test_bind(self):
        sql, args = compile_query("SELECT symbol, SUM(price * quantity) AS total FROM trades "
                                  "WHERE side='BUY' GROUP BY symbol ORDER BY total DESC LIMIT 5000")
        self.assertEqual(args, ["BUY", 50])
        self.assertNotIn("BUY", sql)
        self.assertIn("analytics.trades", sql)


@patch.dict(os.environ, {"AEGIS_READ_DSN": "fixture"})
class Routing(unittest.TestCase):
    def test_guard(self):
        for text in ("Buy 5 shares and show portfolio", "sell all holdings", "cancel my orders",
                     "withdraw my wallet balance", "set an alert on my portfolio", "confirm"):
            self.assertIsNone(a.selection(state(text)))
        self.assertIsNone(a.selection(dict(state("my portfolio"), pending_action={"id": 1})))
        with self.assertRaises(ValueError):
            a.account_read(state("my balance"), {"configurable": {"uid": "bob"}})

    def test_parallel_direct(self):
        barrier = Barrier(2)
        def read(name, uid):
            barrier.wait(timeout=3)
            return {"name": name}
        with patch.object(a, "read_tool", side_effect=read), patch.object(a, "get_llm") as model:
            result = a.account_read(state("Show my balance and holdings"), CFG)
            self.assertIn("check_portfolio", result["messages"][0].content)
            model.assert_not_called()

    def test_invalid_batch_does_not_execute(self):
        with patch.object(a, "get_llm") as model, patch.object(a, "execute") as db:
            invoke = model.return_value.with_structured_output.return_value.invoke
            invoke.return_value = a.Batch(queries=["SELECT price FROM trades", "DELETE FROM trades"])
            result = a.account_read(state("Total of my trades"), CFG)
            self.assertIn("unavailable", result["messages"][0].content)
            db.assert_not_called()

    def test_proxy(self):
        import server
        req = server.ChatRequest(messages=[server.ChatMessage(role="user", content="my balance")],
                                 uid="alice", thread_id="same")
        with patch.dict(os.environ, {"AEGIS_CHAT_KEY": "k"*32}):
            with self.assertRaises(server.HTTPException):
                server.chat_thread(req, None)
            first = server.chat_thread(req, "k"*32)
            req.uid = "bob"
            self.assertNotEqual(first, server.chat_thread(req, "k"*32))

    def test_unsupported_returns_to_intent(self):
        from graphs.builder import build_graph
        from models.schemas import Intent
        with patch.object(a, "get_llm") as model, patch("graphs.nodes.do_parse_intent") as parser:
            parser.return_value = Intent(agent="portfolio", goal="clarify", needs_clarification=True,
                                         clarification_question="Which period?")
            model.return_value.with_structured_output.return_value.invoke.return_value = a.Batch(queries=[])
            result = build_graph(adaptive=True).invoke(state("Compare my trades"),
                {"configurable": {"thread_id": "unsupported", "uid": "alice"}})
            self.assertEqual(result["messages"][-1].content, "Which period?")
            parser.assert_called_once()

    def test_sse(self):
        import asyncio
        import server
        async def replay():
            return [json.loads(x.removeprefix("data: ")) async for x in server._stream_graph(
                [server.ChatMessage(role="user", content="Show my wallet balance")],
                "account-sse", "alice")]
        with patch.object(a, "read_tool", return_value={"cash": 317}):
            events = asyncio.run(replay())
            self.assertEqual([e["text"] for e in events if e["type"] == "token"], ["- **Cash** ₹317.00"])


if __name__ == "__main__":
    unittest.main()
