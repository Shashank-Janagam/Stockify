import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from langchain_core.messages import HumanMessage
from execution import queued_orders as queue
from execution.proposals import ProposalStore


@patch.dict(os.environ, {"AEGIS_QUEUE_ORDERS": "1", "AEGIS_ORDER_SIGNING_KEY": "s"*48})
class QueuedOrders(unittest.TestCase):
    def test_adaptive_confirmation(self):
        from graphs.builder import build_graph
        with tempfile.TemporaryDirectory() as tmp, patch("execution.nodes.get_proposal_store",
                return_value=ProposalStore(db_path=str(Path(tmp)/"orders.db"))), patch.object(
                queue, "producer") as broker, patch.object(queue, "read_account",
                return_value=[{"available_balance": 400}]), patch("execution.nodes.buy_stock") as legacy:
            graph = build_graph(adaptive=True)
            config = {"configurable": {"uid":"alice", "thread_id":"queued"}}
            def say(text):
                return graph.invoke({"user_id":"alice", "messages":[HumanMessage(content=text)]},config)
            first = say("Buy 2 shares of TCS")
            self.assertTrue(first["pending_action"])
            self.assertTrue(say("yes but change to 4")["pending_action"])
            broker.assert_not_called()
            def sent(*args, **kwargs):
                kwargs["on_delivery"](None, None)
            broker.return_value.produce.side_effect = sent
            result = say("yes")
            self.assertIn("order_pending", result["messages"][-1].content)
            self.assertIsNone(result["pending_action"])
            legacy.invoke.assert_not_called()
            broker.return_value.produce.assert_called_once()
            raw = broker.return_value.produce.call_args.kwargs["value"]
            self.assertEqual(json.loads(json.loads(raw)["body"])["quantity"], 2)
            script = """import {verify} from './OrderExecution/services/aegisOrders.js';
import {readFileSync} from 'node:fs';
const result=verify(JSON.parse(readFileSync(0,'utf8')), 'alice', 's'.repeat(48));
if(result.quantity!==2 || result.symbol!=='TCS.NS') process.exit(1);"""
            subprocess.run(["node","--input-type=module","-e",script],input=raw,text=True,
                           cwd=Path(__file__).resolve().parents[2],check=True)
            self.assertTrue(say("buy 1 TCS")["pending_action"])
            self.assertIsNone(say("no")["pending_action"])
            broker.return_value.produce.assert_called_once()

    def test_declined_sale(self):
        with patch.object(queue, "read_account", return_value=[{"qty":1}]), patch.object(queue,"producer") as broker:
            state={"user_id":"alice","messages":[HumanMessage(content="sell 2 TCS")]}
            result=queue.queued_order(state,{"configurable":{"uid":"alice","thread_id":"1"}})
            self.assertNotIn("pending_action",result)
            broker.assert_not_called()

    def test_ambiguous_delivery(self):
        consumed=dict(kind="sell",user_id="alice",idempotency_key="aegis_prop_"+"a"*32,
                      expires_at=2000,params=dict(symbol="TCS",quantity=1,product_type="Delivery",transport=queue.TOPIC))
        with patch.object(queue,"producer") as broker, patch.object(queue.time,"time",return_value=1900):
            broker.return_value.produce.side_effect=lambda *a,**kw: kw["on_delivery"]("timeout",None)
            self.assertEqual(json.loads(queue.submit(consumed))["status"],"UNCERTAIN")
            broker.return_value.produce.assert_called_once()
            with self.assertRaises(ValueError):
                queue.envelope(consumed,2001)
