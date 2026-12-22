"""Session authorization checks with identity verification mocked, no external services."""
import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
import pytest
from fastapi import HTTPException
import session_auth
import live

def test_missing_credentials_rejected():
    with pytest.raises(HTTPException) as error:
        asyncio.run(session_auth.session_identity(SimpleNamespace(cookies={},headers={})))
    assert error.value.status_code == 401

def test_session_listing_and_stop_are_user_scoped():
    class Session:
        def __init__(self,uid):self.user_id=uid
        def to_dict(self):return {"user_id":self.user_id}
    with patch.dict(live.active_sessions,{"a":Session("alice"),"b":Session("bob")},clear=True), \
            patch.object(live,"session_identity",new=AsyncMock(return_value="alice")):
        assert asyncio.run(live.get_all_active_sessions(None)) == {"sessions":[{"user_id":"alice"}]}
        with pytest.raises(HTTPException):
            asyncio.run(live.get_active_sessions("bob",None))
        with pytest.raises(HTTPException):
            asyncio.run(live.stop_live_session(live.StopSessionRequest(sessionId="b"),None))

def test_missing_identity_does_not_load_fallback_account():
    with pytest.raises(ValueError):
        live.get_latest_strategy(None,"fixture")

def test_websocket_rejects_before_accept():
    ws=SimpleNamespace(close=AsyncMock(),accept=AsyncMock())
    with patch.object(live,"session_identity",new=AsyncMock(side_effect=HTTPException(401))):
        asyncio.run(live.websocket_endpoint(ws))
    ws.close.assert_awaited_once_with(code=1008)
    ws.accept.assert_not_called()


def test_missing_rejoin_never_creates_a_session():
    import json
    msg = json.dumps(dict(action="subscribe", symbols=["TCS"], sessionId="expired", allocatedCapital=100))
    ws = SimpleNamespace(client=None, accept=AsyncMock(), send_text=AsyncMock(),
                         receive_text=AsyncMock(side_effect=[msg, live.WebSocketDisconnect()]))
    with patch.dict(live.active_sessions, clear=True), patch.object(
        live, "session_identity", new=AsyncMock(return_value="alice")
    ):
        asyncio.run(live.websocket_endpoint(ws))
        assert not live.active_sessions
        assert "error" in json.loads(ws.send_text.await_args.args[0])


def test_paper_fills_and_pending_retry():
    session = live.TradingSession("s", "alice", "TCS", "a", 1000, "simulate")
    def response(side, status, price):
        return SimpleNamespace(ok=True, json=lambda:dict(id=1, status=status, symbol="TCS.NS",
                                                       side=side, price=price, quantity=2))
    async def run():
        with patch.object(live.requests, "post", return_value=SimpleNamespace(status_code=200)) as post, patch.object(
                live.requests, "get", side_effect=[SimpleNamespace(ok=False),response("BUY","EXECUTED",110),
                                                  response("SELL","FAILED",120),response("SELL","EXECUTED",115)]):
            assert await live.paper_order(session,"BUY",2) is None
            assert session.pending and session.current_capital == 1000 and not session.trades
            assert post.call_args.kwargs["json"]["maxCost"] == 1000
            await live.paper_order(session)
            assert post.call_count == 1 and session.current_capital == 780 and session.shares_held == 2
            assert not await live.close_position(session,"stop")
            assert session.current_capital == 780 and session.shares_held == 2
            assert await live.close_position(session,"stop")
            assert session.current_capital == 1010 and session.shares_held == 0 and len(session.trades) == 2
    asyncio.run(run())


def test_buy_resizes_after_quote_rises():
    session = live.TradingSession("s", "alice", "TCS", "a", 1000, "upstox")
    rejected = SimpleNamespace(status_code=409, json=lambda: {"pricePerShare": 105})
    accepted = SimpleNamespace(status_code=200)
    filled = SimpleNamespace(ok=True, json=lambda: dict(id=2, status="EXECUTED",
        symbol="TCS.NS", side="BUY", price=105, quantity=9))
    with patch.object(live.requests, "post", side_effect=[rejected, accepted]) as post, \
         patch.object(live.requests, "get", return_value=filled):
        asyncio.run(live.paper_order(session, "BUY", 10))
    assert [call.kwargs["json"]["quantity"] for call in post.call_args_list] == [10, 9]
    assert post.call_args_list[0].kwargs["json"]["idempotencyKey"] == post.call_args_list[1].kwargs["json"]["idempotencyKey"]
    assert session.current_capital == 55
    assert session.shares_held == 9
