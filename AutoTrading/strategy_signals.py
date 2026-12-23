from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
from indicator_engine.dsl import DSLEvaluator, LogicalCondition
from live import map_condition
import pandas as pd
import json

router = APIRouter()

class RequestSignals(BaseModel):
    buyDsl: dict | str
    sellDsl: dict | str
    candles: dict[str, list[list[float]]]

def _close_only(rule):
    if "conditions" in rule:
        return all(_close_only(child) for child in rule["conditions"])
    allowed = {"CLOSE", "SMA", "EMA", "RSI", "MACD", "BOLLINGER"}
    left = str(rule.get("indicator", "")).upper()
    right = rule.get("value")
    return left in allowed and (not isinstance(right, dict) or str(right.get("indicator", "")).upper() in allowed)

@router.post("/internal/strategy-signals")
def strategy_signals(req: RequestSignals):
    try:
        if len(req.candles) > 50 or any(len(rows) > 120 for rows in req.candles.values()):
            raise ValueError("At most 50 stocks and 120 closed candles per stock are supported")
        buy = map_condition(json.loads(req.buyDsl) if isinstance(req.buyDsl, str) else req.buyDsl)
        sell = map_condition(json.loads(req.sellDsl) if isinstance(req.sellDsl, str) else req.sellDsl)
        if not _close_only(buy) or not _close_only(sell):
            raise ValueError("Linked strategies require close-price indicators")
        buy_rule, sell_rule = LogicalCondition(**buy), LogicalCondition(**sell)
        evaluator = DSLEvaluator()
        results = {}
        for symbol, rows in req.candles.items():
            frame = pd.DataFrame(rows, columns=["time", "close"])
            frame = frame.sort_values("time").drop_duplicates("time", keep="last")
            if len(frame) < 2:
                results[symbol] = {"buy": False, "sell": False, "ready": False}
                continue
            buy_last = evaluator.evaluate(buy_rule, frame).iloc[-1]
            sell_last = evaluator.evaluate(sell_rule, frame).iloc[-1]
            results[symbol] = {"buy": bool(buy_last.signal) if buy_last.valid else False,
                               "sell": bool(sell_last.signal) if sell_last.valid else False,
                               "ready": bool(buy_last.valid and sell_last.valid)}
        return {"results": results}
    except (ValueError, KeyError, TypeError) as exc:
        raise HTTPException(400, str(exc)) from None
