"""Offline tests for voice setup, greeting and authenticated tool calls."""
import asyncio
import json
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

import voice_live
from trading_context import trading_headers


class VoiceSession(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.client = MagicMock()
        self.client.cookies = {"session": "test-token"}
        self.client.headers = {"origin": "http://localhost:5173"}
        self.client.query_params = {"voice": "Kore", "uid": "spoof", "thread_id": "chat"}
        self.client.accept = AsyncMock()
        self.client.send_json = AsyncMock()
        self.client.close = AsyncMock()
        self.client.receive = AsyncMock(return_value={"type": "websocket.disconnect"})

        def stub(target, **kwargs):
            mock = patch(target, **kwargs)
            self.addCleanup(mock.stop)
            return mock.start()

        self.login = stub("voice_live.requests.get")
        self.login.return_value.status_code = 200
        self.login.return_value.json.return_value = {
            "status": "active", "user": {"uid": "account", "name": "Trader"}
        }
        stub("voice_live.gemini_keys", return_value=["test"])
        stub("voice_live.next_gemini_key", return_value="test")
        self.connect = stub("voice_live.websockets.connect")
        self.gemini = self.connect.return_value.__aenter__.return_value
        self.gemini.recv = AsyncMock(return_value='{"setupComplete":{}}')
        self.gemini.send = AsyncMock()

    async def run_call(self, tool=None):
        await asyncio.wait_for(voice_live.handle_voice_websocket(
            self.client, run_aegis_fn=tool, extract_text_fn=str
        ), timeout=3)
        return [json.loads(call.args[0]) for call in self.gemini.send.await_args_list]

    async def test_greeting_after_voice_setup(self):
        setup, greeting = await self.run_call()
        config = setup["setup"]["generationConfig"]["speechConfig"]
        self.assertEqual(config["voiceConfig"]["prebuiltVoiceConfig"]["voiceName"], "Kore")
        self.assertIn("Taara", greeting["realtimeInput"]["text"])
        self.assertEqual(self.client.send_json.await_args.args[0]["type"], "ready")

    async def test_no_second_greeting_on_voice_change(self):
        self.client.query_params.update(voice="Puck", greet="0")
        setup, = await self.run_call()
        self.assertIn("Puck", str(setup))

    async def test_failed_setup_never_greets(self):
        self.gemini.recv.return_value = "{}"
        self.assertEqual(len(await self.run_call()), 1)
        self.assertEqual(self.client.send_json.await_args.args[0]["type"], "error")

    async def test_signed_out_or_wrong_origin(self):
        self.client.cookies = {}
        await self.run_call()
        self.client.headers = {"origin": "https://example.com"}
        self.client.cookies = {"session": "test-token"}
        await self.run_call()
        self.login.assert_not_called()
        self.connect.assert_not_called()

    async def test_tool_uses_verified_account_and_login(self):
        received = []
        complete = asyncio.Event()

        def tool(query, thread, uid, name):
            received.append((query, thread, uid, name, trading_headers(uid)))
            return "ok"

        async def relay():
            yield json.dumps({"toolCall": {"functionCalls": [
                {"name": "ask_aegis", "args": {"query": "holdings"}}
            ]}})
            await complete.wait()

        async def send(message):
            if "toolResponse" in json.loads(message):
                complete.set()

        async def disconnect():
            await complete.wait()
            return {"type": "websocket.disconnect"}

        self.client.receive.side_effect = disconnect
        self.gemini.__aiter__.side_effect = relay
        self.gemini.send.side_effect = send
        await self.run_call(tool)
        self.assertEqual(received, [("holdings", "chat", "account", "Trader", {"Cookie": "session=test-token"})])


class VoiceTradeConfirmation(unittest.TestCase):
    def test_sell_by_voice_and_cancel_or_confirm(self):
        import tempfile
        from pathlib import Path
        from langchain_core.messages import HumanMessage
        from graphs.builder import build_graph
        from models.schemas import Intent, ActionRequest
        from execution.proposals import ProposalStore

        intent = Intent(agent="execution", goal="Sell five TCS shares",
                        action=ActionRequest(kind="sell", symbol="TCS", quantity=5))
        with tempfile.TemporaryDirectory() as tmp, patch.dict("os.environ", {"AEGIS_QUEUE_ORDERS": "0"}), patch(
            "graphs.nodes.do_parse_intent", return_value=intent
        ), patch("execution.nodes.get_proposal_store", return_value=ProposalStore(db_path=str(Path(tmp)/"voice.db"))), patch(
            "execution.nodes.sell_stock"
        ) as sell:
            sell.invoke.return_value = json.dumps({"orderStatus": "EXECUTED", "side": "SELL", "symbol": "TCS", "quantity": 5})
            graph = build_graph(adaptive=True)
            config = {"configurable": {"uid": "voice-test", "thread_id": "test"}}
            def say(text):
                return graph.invoke({"user_id": "voice-test", "preferences": {"interactionMode": "voice", "executionMode": "confirm"},
                                     "messages": [HumanMessage(content=text)]}, config)
            proposed = say("Sell five shares of Tata Consultancy Services")
            self.assertIn("market sell order for 5 shares of TCS", proposed["messages"][-1].content)
            sell.invoke.assert_not_called()
            self.assertTrue(say("yes but change it to 10")["pending_action"])
            sell.invoke.assert_not_called()
            self.assertIsNone(say("no")["pending_action"])
            sell.invoke.assert_not_called()
            say("Sell five shares of Tata Consultancy Services")
            result = say("yes")
            self.assertIsNone(result["pending_action"])
            self.assertIn("trade_executed", result["messages"][-1].content)
            sell.invoke.assert_called_once()
            self.assertEqual(sell.invoke.call_args.args[0]["quantity"], 5)
