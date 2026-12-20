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
