"""Offline tests for the Jarvis-style voice assistant relay."""
import asyncio
import json
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

import voice_live
from trading_context import trading_headers


class _FakeGeminiWS:
    def __init__(self, setup_reply='{"setupComplete":{}}', messages=None, on_send=None):
        self.setup_reply = setup_reply
        self._messages = list(messages or [])
        self._on_send = on_send
        self.sent = []
        self._wait_close = asyncio.Event()

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    async def send(self, payload):
        self.sent.append(json.loads(payload))
        if self._on_send:
            await self._on_send(json.loads(payload), self)

    async def recv(self):
        return self.setup_reply

    async def close(self):
        self._wait_close.set()

    def __aiter__(self):
        self._iter = self._gen()
        return self._iter

    async def _gen(self):
        for item in self._messages:
            if callable(item):
                val = await item()
                if val is not None:
                    yield val
            else:
                yield item
        await self._wait_close.wait()


class AssistantVoiceSession(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.client = MagicMock()
        self.client.cookies = {"session": "test-token"}
        self.client.headers = {"origin": "http://localhost:5173"}
        self.client.query_params = {"thread_id": "chat"}
        self.client.accept = AsyncMock()
        self.client.send_json = AsyncMock()
        self.client.send_bytes = AsyncMock()
        self.client.close = AsyncMock()
        self.client.receive = AsyncMock(return_value={"type": "websocket.disconnect"})

        def stub(target, **kwargs):
            m = patch(target, **kwargs)
            self.addCleanup(m.stop)
            return m.start()

        self.login = stub("voice_live.requests.get")
        self.login.return_value.status_code = 200
        self.login.return_value.json.return_value = {
            "status": "active",
            "user": {"uid": "account", "name": "Trader"},
        }
        stub("voice_live.gemini_keys", return_value=["key-1", "key-2"])
        stub("voice_live.next_gemini_key", return_value="key-1")
        self.connect = stub("voice_live.websockets.connect", new_callable=AsyncMock)

    async def run_call(self, tool=None):
        await asyncio.wait_for(
            voice_live.handle_voice_websocket(
                self.client,
                run_aegis_fn=tool or (lambda *a: "ok"),
                extract_text_fn=str,
            ),
            timeout=5,
        )

    def client_events(self):
        return [c.args[0] for c in self.client.send_json.await_args_list]

    async def test_fast_vad_setup_without_taara_or_forced_greeting(self):
        gws = _FakeGeminiWS()
        self.connect.return_value = gws
        await self.run_call()
        self.assertEqual(len(gws.sent), 1)
        setup = gws.sent[0]["setup"]
        self.assertIn("realtimeInputConfig", setup)
        sys_text = setup["systemInstruction"]["parts"][0]["text"]
        self.assertNotIn("Taara", sys_text)
        self.assertNotIn("Jarvis", sys_text)
        self.assertIn("SCREEN-FIRST, BACKGROUND-FALLBACK POLICY", sys_text)
        self.assertIn("/user/balance", sys_text)
        self.assertIn("/algo-backtest/studio", sys_text)
        self.assertEqual(self.client_events()[0]["type"], "ready")

    async def test_fast_vad_falls_back_to_default_vad(self):
        fallback = _FakeGeminiWS()
        bad = _FakeGeminiWS()

        async def reject_vad(payload, _):
            if "realtimeInputConfig" in payload.get("setup", {}):
                raise RuntimeError("Unknown field realtimeInputConfig")

        bad._on_send = reject_vad
        self.connect.side_effect = [bad, fallback]
        await self.run_call()
        self.assertEqual(self.connect.await_count, 2)
        self.assertNotIn("realtimeInputConfig", fallback.sent[0]["setup"])
        self.assertEqual(self.client_events()[0]["type"], "ready")

    async def test_key_failover_uses_second_key(self):
        good = _FakeGeminiWS()
        self.connect.side_effect = [RuntimeError("503 temporary"), good]
        await self.run_call()
        self.assertIn("key-1", self.connect.await_args_list[0].args[0])
        self.assertIn("key-2", self.connect.await_args_list[1].args[0])
        self.assertEqual(self.client_events()[0]["type"], "ready")

    async def test_signed_out_or_wrong_origin(self):
        self.client.cookies = {}
        await self.run_call()
        self.client.headers = {"origin": "https://example.com"}
        self.client.cookies = {"session": "test-token"}
        await self.run_call()
        self.login.assert_not_called()
        self.connect.assert_not_called()

    async def test_tool_navigate_and_end_call(self):
        received = []
        done = asyncio.Event()

        def tool(query, thread, uid, name):
            received.append((query, thread, uid, name, trading_headers(uid)))
            return "TCS is 3912"

        async def on_send(payload, ws):
            if "toolResponse" in payload:
                resps = payload["toolResponse"]["functionResponses"]
                if any(r["name"] == "end_call" for r in resps):
                    done.set()

        gws = _FakeGeminiWS(
            messages=[
                json.dumps({
                    "toolCall": {
                        "functionCalls": [
                            {"id": "1", "name": "ask_aegis", "args": {"query": "TCS price"}},
                            {"id": "2", "name": "navigate_app", "args": {"path": "/dashboard", "label": "Holdings", "tab": "Holdings"}},
                            {"id": "2b", "name": "navigate_app", "args": {"path": "/stocks/TCS.NS", "label": "TCS"}},
                            {"id": "3", "name": "navigate_app", "args": {"path": "https://evil.test"}},
                            {"id": "4", "name": "end_call", "args": {}},
                        ]
                    }
                })
            ],
            on_send=on_send,
        )
        self.connect.return_value = gws

        async def wait_disconnect():
            await done.wait()
            return {"type": "websocket.disconnect"}

        self.client.receive.side_effect = wait_disconnect
        await self.run_call(tool)
        self.assertEqual(received, [("TCS price", "chat", "account", "Trader", {"Cookie": "session=test-token"})])
        events = self.client_events()
        self.assertTrue(any(e.get("type") == "tool_start" and e.get("status") == "Fetching live price…" and e.get("show_caption") is True for e in events))
        self.assertTrue(any(e.get("type") == "tool_start" and e.get("status") == "Opening Holdings…" and e.get("show_caption") is False for e in events))
        self.assertEqual(voice_live._describe_tool_action("ask_aegis", {"query": "save my strategy"}), "Saving your strategy…")
        self.assertEqual(voice_live._describe_tool_action("ask_aegis", {"query": "get my balance"}), "Getting your balance…")
        self.assertTrue(any(e.get("type") == "navigate" and e.get("path") == "/dashboard" and e.get("tab") == "Holdings" for e in events))
        self.assertTrue(any(e.get("type") == "navigate" and e.get("path") == "/stocks/TCS.NS" for e in events))
        self.assertFalse(any(e.get("path") == "https://evil.test" for e in events))
        self.assertTrue(any(e.get("type") == "end_call" for e in events))

    async def test_streamed_reply_and_duplicate_suppression(self):
        done = asyncio.Event()

        async def wait_disconnect():
            await done.wait()
            return {"type": "websocket.disconnect"}

        async def finish_later():
            await asyncio.sleep(0.05)
            done.set()
            return None

        gws = _FakeGeminiWS(messages=[
            json.dumps({"serverContent": {"outputTranscription": {"text": "Opened your portfolio."}}}),
            json.dumps({"serverContent": {"turnComplete": True}}),
            json.dumps({"serverContent": {"outputTranscription": {"text": "Opened your portfolio."}}}),
            json.dumps({"serverContent": {"turnComplete": True}}),
            finish_later,
        ])
        self.connect.return_value = gws
        self.client.receive.side_effect = wait_disconnect
        await self.run_call()
        replies = [e for e in self.client_events() if e.get("type") == "reply"]
        self.assertEqual(
            replies,
            [
                {"type": "reply", "text": "Opened your portfolio.", "done": False},
                {"type": "reply", "text": "Opened your portfolio.", "done": True},
            ],
        )

    async def test_dom_rpc_roundtrip_and_tools_declared(self):
        done = asyncio.Event()
        sent_dom_req = asyncio.Event()
        req_id_holder = {}
        orig_send_json = self.client.send_json.side_effect

        async def capture_send_json(payload):
            if payload.get("type") == "dom_action":
                req_id_holder["id"] = payload["req_id"]
                req_id_holder["action"] = payload["action"]
                req_id_holder["args"] = payload["args"]
                sent_dom_req.set()
            if orig_send_json:
                return await orig_send_json(payload)

        self.client.send_json.side_effect = capture_send_json

        receive_step = {"n": 0}

        async def client_recv():
            receive_step["n"] += 1
            if receive_step["n"] == 1:
                await sent_dom_req.wait()
                return {
                    "type": "websocket.receive",
                    "text": json.dumps({
                        "type": "dom_result",
                        "req_id": req_id_holder["id"],
                        "result": {"ok": True, "clicked": "1W"},
                    }),
                }
            await done.wait()
            return {"type": "websocket.disconnect"}

        async def on_send(payload, _ws):
            if "toolResponse" in payload:
                resps = payload["toolResponse"]["functionResponses"]
                self.assertEqual(resps[0]["response"]["result"], {"ok": True, "clicked": "1W"})
                done.set()

        gws = _FakeGeminiWS(
            messages=[
                json.dumps({
                    "toolCall": {
                        "functionCalls": [
                            {"id": "d1", "name": "dom_click", "args": {"target": "1W"}},
                        ]
                    }
                })
            ],
            on_send=on_send,
        )
        self.connect.return_value = gws
        self.client.receive.side_effect = client_recv
        await self.run_call()

        decls = {d["name"] for d in gws.sent[0]["setup"]["tools"][0]["functionDeclarations"]}
        self.assertTrue({"dom_snapshot", "dom_click", "dom_type", "dom_select", "dom_scroll"}.issubset(decls))
        self.assertEqual(req_id_holder["action"], "dom_click")
        self.assertEqual(req_id_holder["args"], {"target": "1W"})

    async def test_route_normalization(self):
        self.assertEqual(voice_live._normalize_route("/portfolio/"), "/portfolio")
        self.assertEqual(voice_live._normalize_route("/stocks/RELIANCE.NS?tab=1"), "/stocks/RELIANCE.NS")
        self.assertEqual(voice_live._normalize_route("/stocks/^NSEI"), "/stocks/^NSEI")
        self.assertIsNone(voice_live._normalize_route("https://example.com"))
        self.assertIsNone(voice_live._normalize_route("/admin/secrets"))
        self.assertIsNone(voice_live._normalize_route("/stocks/../../etc/passwd"))


class VoiceTradeConfirmation(unittest.TestCase):
    def test_sell_by_voice_and_cancel_or_confirm(self):
        import tempfile
        from pathlib import Path
        from langchain_core.messages import HumanMessage
        from graphs.builder import build_graph
        from models.schemas import ActionRequest, Intent
        from execution.proposals import ProposalStore

        intent = Intent(
            agent="execution",
            goal="Sell five TCS shares",
            action=ActionRequest(kind="sell", symbol="TCS", quantity=5),
        )
        with tempfile.TemporaryDirectory() as tmp, patch.dict("os.environ", {"AEGIS_QUEUE_ORDERS": "0"}), patch(
            "graphs.nodes.do_parse_intent", return_value=intent
        ), patch(
            "execution.nodes.get_proposal_store",
            return_value=ProposalStore(db_path=str(Path(tmp) / "voice.db")),
        ), patch("execution.nodes.sell_stock") as sell:
            sell.invoke.return_value = json.dumps({
                "orderStatus": "EXECUTED", "side": "SELL", "symbol": "TCS", "quantity": 5
            })
            graph = build_graph(adaptive=True)
            config = {"configurable": {"uid": "voice-test", "thread_id": "test"}}

            def say(text):
                return graph.invoke({
                    "user_id": "voice-test",
                    "preferences": {"interactionMode": "voice", "executionMode": "confirm"},
                    "messages": [HumanMessage(content=text)],
                }, config)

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
