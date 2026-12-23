import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
import pytest
import live
from fastapi import HTTPException

rule = {"operator": "AND", "conditions": [{"indicator":"RSI","params":{"period":14},"comparison":"<","value":30}]}

def test_update_requires_owner_running_session_and_valid_rules():
    session = live.TradingSession("update", "owner", "INFY", "test", 50000, "upstox")
    request = SimpleNamespace()
    payload = live.UpdateSessionRequest(buyDsl=rule, sellDsl=rule)
    async def run():
        with patch.dict(live.active_sessions, update=session):
            with patch.object(live, "session_identity", AsyncMock(return_value="other")):
                with pytest.raises(HTTPException) as error:
                    await live.update_session_strategy("update", payload, request)
                assert error.value.status_code == 404
            with patch.object(live, "session_identity", AsyncMock(return_value="owner")):
                assert (await live.update_session_strategy("update", payload, request))["success"]
                assert session.pending_strategy[0].conditions[0].indicator == "RSI"
                assert session.current_capital == 50000
                preview = await live.get_session_strategy("update", request)
                assert preview["pending"] is True
                assert preview["buyDsl"] == session.pending_strategy[0].model_dump()
                assert session.active_strategy is None
                invalid = live.UpdateSessionRequest(buyDsl={"operator":"AND","conditions":[]}, sellDsl=rule)
                with pytest.raises(HTTPException):
                    await live.update_session_strategy("update", invalid, request)
                session.session_ended = True
                with pytest.raises(HTTPException) as error:
                    await live.update_session_strategy("update", payload, request)
                assert error.value.status_code == 409
    asyncio.run(run())
