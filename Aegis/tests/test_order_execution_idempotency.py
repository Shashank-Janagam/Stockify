"""
Regression & integration tests for AEGIS order status handling, proposal lifecycle,
atomic consumption, and end-to-end idempotency.

Run with:
    python -m unittest discover -s tests -p "test_*.py"
or:
    pytest tests/test_order_execution_idempotency.py
"""

import json
import os
import sys
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import MagicMock, patch

import requests

AEGIS_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if AEGIS_ROOT not in sys.path:
    sys.path.insert(0, AEGIS_ROOT)

from execution.proposals import ProposalStore
import execution.nodes as exec_nodes
import tools.trading_tools as trading_tools


class TestAegisOrderExecutionAndIdempotency(unittest.TestCase):
    def test_replanned_tools_share_one_key_per_turn_side_and_stock(self):
        def submit(turn, symbol, tool=trading_tools.buy_stock):
            with patch.object(trading_tools, "_submit_order_request", return_value="{}") as send:
                tool.invoke({"symbol": symbol, "quantity": 5, "idempotency_key": symbol},
                            config={"configurable": {"uid": "fixture", "order_turn": turn}})
                return send.call_args.args[-1]

        first = submit("one", "DMART")
        self.assertEqual(first, submit("one", "dmart.NS"))
        self.assertNotEqual(first, submit("two", "DMART"))
        self.assertNotEqual(first, submit("one", "TCS"))
        self.assertNotEqual(first, submit("one", "DMART", trading_tools.sell_stock))

    def setUp(self):
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.db_path = os.path.join(self.tmp_dir.name, "test_proposals.db")
        self.store = ProposalStore(db_path=self.db_path)
        self.patcher_store = patch.object(exec_nodes, "get_proposal_store", return_value=self.store)
        self.patcher_store.start()

    def tearDown(self):
        self.patcher_store.stop()
        self.tmp_dir.cleanup()

    def _config(self, uid="test_user_a", thread_id="thread_1"):
        return {"configurable": {"uid": uid, "thread_id": thread_id}}

    def _propose_buy(self, uid="test_user_a", thread_id="thread_1", symbol="RELIANCE.NS", quantity=5):
        state = {
            "user_id": uid,
            "intent": {"action": {"kind": "buy", "symbol": symbol, "quantity": quantity}},
        }
        return exec_nodes.propose(state, config=self._config(uid, thread_id))

    # 1. Pending orders are never reported as executed
    def test_01_pending_order_never_reported_as_executed(self):
        out = self._propose_buy()
        pending = out["pending_action"]
        self.assertNotEqual(pending["action_id"], "act_1")
        self.assertTrue(pending["proposal_id"].startswith("prop_"))

        mock_resp = json.dumps({
            "status": "PENDING",
            "orderId": 101,
            "side": "BUY",
            "symbol": "RELIANCE.NS",
            "quantity": 5,
        })
        mock_buy = MagicMock()
        mock_buy.invoke.return_value = mock_resp
        with patch.object(exec_nodes, "buy_stock", mock_buy):
            res = exec_nodes.execute(
                {"pending_action": pending, "user_id": "test_user_a"},
                config=self._config("test_user_a", "thread_1"),
            )

        self.assertEqual(mock_buy.invoke.call_count, 1)
        msg_text = res["messages"][0].content
        self.assertIn('"status": "order_pending"', msg_text)
        self.assertIn('"orderStatus": "PENDING"', msg_text)
        self.assertNotIn('"status": "trade_executed"', msg_text)
        self.assertIn("PENDING", msg_text)

    # 2. Executed orders retain their correct status
    def test_02_executed_order_retains_executed_status(self):
        pending = self._propose_buy()["pending_action"]
        mock_resp = json.dumps({
            "status": "EXECUTED",
            "orderId": 102,
            "side": "BUY",
            "symbol": "RELIANCE.NS",
            "quantity": 5,
        })
        mock_buy = MagicMock()
        mock_buy.invoke.return_value = mock_resp
        with patch.object(exec_nodes, "buy_stock", mock_buy):
            res = exec_nodes.execute(
                {"pending_action": pending, "user_id": "test_user_a"},
                config=self._config("test_user_a", "thread_1"),
            )

        msg_text = res["messages"][0].content
        self.assertIn('"status": "trade_executed"', msg_text)
        self.assertIn('"orderStatus": "EXECUTED"', msg_text)

    # 3. Repeated confirmation of the same proposal
    def test_03_repeated_confirmation_same_proposal_executes_once(self):
        pending = self._propose_buy()["pending_action"]
        mock_resp = json.dumps({"status": "PENDING", "orderId": 103, "side": "BUY", "symbol": "RELIANCE.NS", "quantity": 5})

        mock_buy = MagicMock()
        mock_buy.invoke.return_value = mock_resp
        with patch.object(exec_nodes, "buy_stock", mock_buy):
            res1 = exec_nodes.execute(
                {"pending_action": pending, "user_id": "test_user_a"},
                config=self._config("test_user_a", "thread_1"),
            )
            res2 = exec_nodes.execute(
                {"pending_action": pending, "user_id": "test_user_a"},
                config=self._config("test_user_a", "thread_1"),
            )

        self.assertEqual(mock_buy.invoke.call_count, 1)
        self.assertIn("order_pending", res1["messages"][0].content)
        self.assertIn("already confirmed", res2["messages"][0].content.lower())

    # 4. Concurrent confirmation of the same proposal
    def test_04_concurrent_confirmation_atomic_single_execution(self):
        pending = self._propose_buy()["pending_action"]
        call_count = 0
        lock = threading.Lock()

        def slow_buy(*args, **kwargs):
            nonlocal call_count
            time.sleep(0.05)
            with lock:
                call_count += 1
            return json.dumps({"status": "PENDING", "orderId": 104, "side": "BUY", "symbol": "RELIANCE.NS", "quantity": 5})

        mock_buy = MagicMock()
        mock_buy.invoke.side_effect = slow_buy
        with patch.object(exec_nodes, "buy_stock", mock_buy):
            with ThreadPoolExecutor(max_workers=8) as pool:
                futures = [
                    pool.submit(
                        exec_nodes.execute,
                        {"pending_action": pending, "user_id": "test_user_a"},
                        self._config("test_user_a", "thread_1"),
                    )
                    for _ in range(8)
                ]
                results = [f.result() for f in futures]

        self.assertEqual(call_count, 1)
        pending_msgs = [r["messages"][0].content for r in results if "order_pending" in r["messages"][0].content]
        self.assertEqual(len(pending_msgs), 1)

    # 5. Replaying an expired or consumed proposal
    def test_05_expired_and_discarded_proposals_rejected(self):
        expired = self.store.create_proposal(
            user_id="test_user_a",
            thread_id="thread_1",
            kind="buy",
            params={"symbol": "INFY.NS", "quantity": 2},
            ttl_seconds=-1,
        )
        mock_buy = MagicMock()
        with patch.object(exec_nodes, "buy_stock", mock_buy):
            res_exp = exec_nodes.execute(
                {"pending_action": expired, "user_id": "test_user_a"},
                config=self._config("test_user_a", "thread_1"),
            )
        self.assertEqual(mock_buy.invoke.call_count, 0)
        self.assertIn("expired", res_exp["messages"][0].content.lower())

        discarded = self._propose_buy()["pending_action"]
        exec_nodes.discard(
            {"pending_action": discarded, "user_id": "test_user_a"},
            config=self._config("test_user_a", "thread_1"),
        )
        mock_buy2 = MagicMock()
        with patch.object(exec_nodes, "buy_stock", mock_buy2):
            res_disc = exec_nodes.execute(
                {"pending_action": discarded, "user_id": "test_user_a"},
                config=self._config("test_user_a", "thread_1"),
            )
        self.assertEqual(mock_buy2.invoke.call_count, 0)
        self.assertIn("cancelled", res_disc["messages"][0].content.lower())

    # 7. Network timeout followed by a retry (reuses same idempotency_key)
    def test_07_timeout_then_idempotent_retry(self):
        ok_response = MagicMock()
        ok_response.status_code = 200
        ok_response.json.return_value = {
            "status": "PENDING",
            "orderId": 777,
            "symbol": "RELIANCE.NS",
            "quantity": 5,
            "idempotentReplay": True,
        }

        with patch.object(
            trading_tools.requests,
            "post",
            side_effect=[requests.exceptions.Timeout("read timed out"), ok_response],
        ) as mock_post:
            raw = trading_tools.buy_stock.invoke(
                {"symbol": "RELIANCE", "quantity": 5, "idempotency_key": "aegis_prop_timeout_1"},
                config=self._config("test_user_a", "thread_1"),
            )

        self.assertEqual(mock_post.call_count, 2)
        for call in mock_post.call_args_list:
            self.assertEqual(call.kwargs["json"]["idempotency_key"], "aegis_prop_timeout_1")
            self.assertEqual(call.kwargs["headers"]["X-Idempotency-Key"], "aegis_prop_timeout_1")

        parsed = json.loads(raw)
        self.assertEqual(parsed["orderId"], 777)
        self.assertEqual(parsed["status"], "PENDING")

    # 8. Cross-user proposal access
    def test_08_cross_user_proposal_access_blocked(self):
        pending = self._propose_buy(uid="test_user_a", thread_id="thread_a")["pending_action"]
        mock_buy = MagicMock()
        with patch.object(exec_nodes, "buy_stock", mock_buy):
            res_b = exec_nodes.execute(
                {"pending_action": pending, "user_id": "test_user_b"},
                config=self._config("test_user_b", "thread_a"),
            )
        self.assertEqual(mock_buy.invoke.call_count, 0)
        self.assertIn("not authorized", res_b["messages"][0].content.lower())

        # Original user A can still execute their unconsumed proposal
        mock_buy_a = MagicMock()
        mock_buy_a.invoke.return_value = json.dumps({"status": "PENDING", "orderId": 808, "side": "BUY", "symbol": "RELIANCE.NS", "quantity": 5})
        with patch.object(exec_nodes, "buy_stock", mock_buy_a):
            res_a = exec_nodes.execute(
                {"pending_action": pending, "user_id": "test_user_a"},
                config=self._config("test_user_a", "thread_a"),
            )
        self.assertEqual(mock_buy_a.invoke.call_count, 1)
        self.assertIn("order_pending", res_a["messages"][0].content)

    # 9. Two intentionally separate identical orders
    def test_09_two_separate_identical_orders_get_distinct_keys(self):
        p1 = self._propose_buy(symbol="TCS.NS", quantity=3)["pending_action"]
        p2 = self._propose_buy(symbol="TCS.NS", quantity=3)["pending_action"]

        self.assertNotEqual(p1["proposal_id"], p2["proposal_id"])
        self.assertNotEqual(p1["idempotency_key"], p2["idempotency_key"])

        seen_keys = []

        def fake_buy(inp, config=None):
            seen_keys.append(inp["idempotency_key"])
            return json.dumps({
                "status": "PENDING",
                "orderId": 900 + len(seen_keys),
                "side": "BUY",
                "symbol": "TCS.NS",
                "quantity": 3,
            })

        mock_buy = MagicMock()
        mock_buy.invoke.side_effect = fake_buy
        with patch.object(exec_nodes, "buy_stock", mock_buy):
            r1 = exec_nodes.execute({"pending_action": p1, "user_id": "test_user_a"}, config=self._config())
            r2 = exec_nodes.execute({"pending_action": p2, "user_id": "test_user_a"}, config=self._config())

        self.assertEqual(len(seen_keys), 2)
        self.assertNotEqual(seen_keys[0], seen_keys[1])
        self.assertIn("order_pending", r1["messages"][0].content)
        self.assertIn("order_pending", r2["messages"][0].content)

    # 10. Failed, rejected, and cancelled order handling
    def test_10_failed_rejected_cancelled_statuses_preserved(self):
        for backend_status, expected_ui in [
            ("FAILED", "order_failed"),
            ("REJECTED", "order_rejected"),
            ("CANCELLED", "order_cancelled"),
        ]:
            pending = self._propose_buy()["pending_action"]
            mock_resp = json.dumps({
                "status": backend_status,
                "orderId": 1000,
                "side": "BUY",
                "symbol": "RELIANCE.NS",
                "quantity": 5,
            })
            mock_buy = MagicMock()
            mock_buy.invoke.return_value = mock_resp
            with patch.object(exec_nodes, "buy_stock", mock_buy):
                res = exec_nodes.execute(
                    {"pending_action": pending, "user_id": "test_user_a"},
                    config=self._config("test_user_a", "thread_1"),
                )
            msg = res["messages"][0].content
            self.assertIn(f'"status": "{expected_ui}"', msg)
            self.assertIn(f'"orderStatus": "{backend_status}"', msg)


if __name__ == "__main__":
    unittest.main()
