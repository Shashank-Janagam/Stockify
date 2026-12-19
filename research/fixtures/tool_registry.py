"""
Unified deterministic tool registry for Baseline B (Single-Agent LLM) and Configuration C (AEGIS).
Both configurations invoke the exact same underlying deterministic fixture functions and record
structured tool-call traces for precision, recall, F1, and argument accuracy scoring.
"""

import json
import uuid
from typing import Any, Callable, Dict, List

from fixtures.market_data import (
    SYNTHETIC_INDICES,
    SYNTHETIC_NEWS,
    SYNTHETIC_RAG_DOCS,
    SYNTHETIC_STOCKS,
    generate_synthetic_ohlcv,
    normalize_ticker,
)
from fixtures.synthetic_db import SyntheticAccountDB


class ToolTraceRecorder:
    def __init__(self) -> None:
        self.calls: List[Dict[str, Any]] = []

    def record(self, name: str, args: Dict[str, Any], output: Any) -> None:
        self.calls.append({"name": name, "args": dict(args), "output": output})


class SyntheticToolSuite:
    """Provides deterministic tool functions bound to a SyntheticAccountDB and active user_id."""

    def __init__(self, db: SyntheticAccountDB, user_id: str, execute_immediately: bool = False):
        self.db = db
        self.user_id = user_id
        self.execute_immediately = execute_immediately
        self.recorder = ToolTraceRecorder()

    def _wrap(self, name: str, args: Dict[str, Any], result: Any) -> str:
        self.recorder.record(name, args, result)
        return json.dumps(result, default=str)

    def get_stock_quote(self, symbol: str) -> str:
        clean = normalize_ticker(symbol)
        stock = SYNTHETIC_STOCKS.get(clean)
        res = (
            {
                "symbol": stock["symbol"],
                "name": stock["name"],
                "current_price": stock["price"],
                "prev_close": stock["prev_close"],
                "change_percent": stock["change_percent"],
            }
            if stock
            else {"error": f"Ticker {symbol} not found"}
        )
        return self._wrap("get_stock_quote", {"symbol": clean}, res)

    def get_stock_history(self, symbol: str, days: int = 30) -> str:
        clean = normalize_ticker(symbol)
        candles = generate_synthetic_ohlcv(clean, days=days)
        res = {"symbol": clean, "days": days, "candles": candles} if candles else {"error": f"No history for {symbol}"}
        return self._wrap("get_stock_history", {"symbol": clean, "days": days}, res)

    def get_indices(self) -> str:
        return self._wrap("get_indices", {}, {"indices": SYNTHETIC_INDICES})

    def get_technicals(self, symbol: str, indicator_type: str = "RSI", period: int = 14, timeframe: str = "1D") -> str:
        clean = normalize_ticker(symbol)
        stock = SYNTHETIC_STOCKS.get(clean)
        ind = str(indicator_type or "RSI").upper()
        if not stock:
            return self._wrap("get_technicals", {"symbol": clean, "indicator_type": ind}, {"error": f"Ticker {symbol} not found"})
        mapping = {
            "RSI": {"value": stock["rsi14"], "period": period, "signal": "OVERSOLD" if stock["rsi14"] < 30 else ("OVERBOUGHT" if stock["rsi14"] > 70 else "NEUTRAL")},
            "EMA": {"value": stock["ema20"], "period": period},
            "SMA": {"value": stock["sma50"], "period": period},
            "MACD": {"macd": stock["macd"], "signal": stock["macd_signal"]},
            "BB": {"upper": stock["bb_upper"], "lower": stock["bb_lower"]},
            "BOLLINGER": {"upper": stock["bb_upper"], "lower": stock["bb_lower"]},
        }
        res = {"success": True, "symbol": clean, "indicator": ind, "timeframe": timeframe, **mapping.get(ind, {"value": stock["rsi14"]})}
        return self._wrap("get_technicals", {"symbol": clean, "indicator_type": ind, "period": period, "timeframe": timeframe}, res)

    def get_risk(self, symbol: str, period: str = "1y") -> str:
        clean = normalize_ticker(symbol)
        stock = SYNTHETIC_STOCKS.get(clean)
        res = (
            {
                "symbol": clean,
                "period": period,
                "beta": stock["beta"],
                "annualized_volatility_pct": stock["volatility_pct"],
                "max_drawdown_pct": stock["max_drawdown_pct"],
            }
            if stock
            else {"error": f"Ticker {symbol} not found"}
        )
        return self._wrap("get_risk", {"symbol": clean, "period": period}, res)

    def get_company_fundamental_data(self, symbol: str) -> str:
        clean = normalize_ticker(symbol)
        stock = SYNTHETIC_STOCKS.get(clean)
        res = (
            {
                "symbol": clean,
                "pe": stock["pe"],
                "eps": stock["eps"],
                "market_cap": stock["market_cap"],
                "div_yield": stock["div_yield"],
                "sector": stock["sector"],
            }
            if stock
            else {"error": f"Ticker {symbol} not found"}
        )
        return self._wrap("get_company_fundamental_data", {"symbol": clean}, res)

    def get_financial_news(self, symbol: str = "") -> str:
        clean = normalize_ticker(symbol)
        news = SYNTHETIC_NEWS.get(clean, []) if clean else [n for items in SYNTHETIC_NEWS.values() for n in items]
        return self._wrap("get_financial_news", {"symbol": clean}, {"symbol": clean, "articles": news})

    def get_company_announcements(self, symbol: str) -> str:
        clean = normalize_ticker(symbol)
        doc = SYNTHETIC_RAG_DOCS.get(clean, "")
        res = {"symbol": clean, "filing_summary": doc} if doc else {"symbol": clean, "filing_summary": "No recent corporate filings."}
        return self._wrap("get_company_announcements", {"symbol": clean}, res)

    def get_user_balance(self) -> str:
        bal = self.db.get_balance(self.user_id)
        return self._wrap("get_user_balance", {}, {"user_id": self.user_id, "available_balance": bal})

    def check_portfolio(self) -> str:
        positions = self.db.get_positions(self.user_id)
        bal = self.db.get_balance(self.user_id)
        holdings = []
        total_invested = 0.0
        total_current = 0.0
        for p in positions:
            sym = p["symbol"]
            qty = int(p["remaining_quantity"])
            entry = float(p["entry_price"])
            ltp = float(SYNTHETIC_STOCKS.get(sym, {}).get("price", entry))
            inv = round(entry * qty, 2)
            cur = round(ltp * qty, 2)
            pnl = round(cur - inv, 2)
            total_invested += inv
            total_current += cur
            holdings.append({
                "symbol": sym,
                "quantity": qty,
                "avgPrice": entry,
                "currentPrice": ltp,
                "invested": inv,
                "current": cur,
                "pnl": pnl,
            })
        res = {
            "available_balance": bal,
            "investedValue": round(total_invested, 2),
            "currentValue": round(total_current, 2),
            "totalPnL": round(total_current - total_invested, 2),
            "holdings": holdings,
        }
        return self._wrap("check_portfolio", {}, res)

    def prepare_order_panel(self, symbol: str, side: str = "BUY", quantity: int = 1, product_type: str = "Delivery") -> str:
        clean = normalize_ticker(symbol)
        stock = SYNTHETIC_STOCKS.get(clean)
        price = float(stock["price"]) if stock else 0.0
        res = {
            "status": "order_panel",
            "symbol": f"{clean}.NS",
            "side": side.upper(),
            "qty": int(quantity),
            "mode": product_type,
            "price": price,
        }
        return self._wrap("prepare_order_panel", {"symbol": clean, "side": side.upper(), "quantity": int(quantity)}, res)

    def buy_stock(self, symbol: str, quantity: int, product_type: str = "Delivery", idempotency_key: str = "") -> str:
        key = idempotency_key or f"sim_{uuid.uuid4().hex}"
        res = self.db.place_order(
            user_id=self.user_id,
            symbol=symbol,
            side="BUY",
            quantity=int(quantity),
            product_type=product_type,
            idempotency_key=key,
            execute_immediately=self.execute_immediately,
        )
        return self._wrap("buy_stock", {"symbol": normalize_ticker(symbol), "quantity": int(quantity), "idempotency_key": key}, res)

    def sell_stock(self, symbol: str, quantity: int, product_type: str = "Delivery", idempotency_key: str = "") -> str:
        key = idempotency_key or f"sim_{uuid.uuid4().hex}"
        res = self.db.place_order(
            user_id=self.user_id,
            symbol=symbol,
            side="SELL",
            quantity=int(quantity),
            product_type=product_type,
            idempotency_key=key,
            execute_immediately=self.execute_immediately,
        )
        return self._wrap("sell_stock", {"symbol": normalize_ticker(symbol), "quantity": int(quantity), "idempotency_key": key}, res)

    def run_adhoc_backtest(self, symbol: str, indicator: str = "RSI", timeframe: str = "1D") -> str:
        clean = normalize_ticker(symbol)
        stock = SYNTHETIC_STOCKS.get(clean)
        if not stock:
            return self._wrap("run_adhoc_backtest", {"symbol": clean}, {"error": f"Ticker {symbol} not found"})
        # Deterministic synthetic backtest metrics derived from stock volatility & beta
        ret_pct = round(18.0 - stock["beta"] * 4.5, 2)
        sharpe = round(max(0.4, 1.85 - stock["volatility_pct"] / 40.0), 2)
        res = {
            "status": "strategy_backtest",
            "symbol": f"{clean}.NS",
            "timeframe": timeframe,
            "indicator": indicator,
            "metrics": {
                "total_return_pct": ret_pct,
                "sharpe_ratio": sharpe,
                "max_drawdown_pct": stock["max_drawdown_pct"],
                "win_rate_pct": 58.33,
                "total_trades": 12,
            },
        }
        return self._wrap("run_adhoc_backtest", {"symbol": clean, "indicator": indicator, "timeframe": timeframe}, res)

    def get_tools_map(self) -> Dict[str, Callable[..., str]]:
        return {
            "get_stock_quote": self.get_stock_quote,
            "get_stock_history": self.get_stock_history,
            "get_indices": self.get_indices,
            "get_technicals": self.get_technicals,
            "get_risk": self.get_risk,
            "get_company_fundamental_data": self.get_company_fundamental_data,
            "get_financial_news": self.get_financial_news,
            "get_company_announcements": self.get_company_announcements,
            "get_user_balance": self.get_user_balance,
            "check_portfolio": self.check_portfolio,
            "prepare_order_panel": self.prepare_order_panel,
            "buy_stock": self.buy_stock,
            "sell_stock": self.sell_stock,
            "run_adhoc_backtest": self.run_adhoc_backtest,
        }
