from fastapi.testclient import TestClient
from algoTrading import app


def test_linked_strategy_uses_closed_series_and_rejects_unsupported_data():
    client = TestClient(app)
    buy = {"operator": "AND", "conditions": [{"indicator": "SMA", "params": {"period": 2},
            "comparison": ">", "value": 11}]}
    sell = {"operator": "AND", "conditions": [{"indicator": "SMA", "params": {"period": 2},
             "comparison": "<", "value": 11}]}
    response = client.post("/internal/strategy-signals", json={"buyDsl": buy, "sellDsl": sell,
        "candles": {"TCS": [[1, 10], [2, 12], [3, 14]], "INFY": [[1, 10]]}})
    assert response.status_code == 200
    assert response.json()["results"]["TCS"] == {"buy": True, "sell": False, "ready": True}
    assert response.json()["results"]["INFY"]["ready"] is False
    buy["conditions"][0]["indicator"] = "OBI"
    rejected = client.post("/internal/strategy-signals", json={"buyDsl": buy, "sellDsl": sell,
        "candles": {"TCS": [[1, 10], [2, 12]]}})
    assert rejected.status_code == 400
