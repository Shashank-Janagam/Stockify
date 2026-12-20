from fastapi import FastAPI, APIRouter, Request
from pydantic import BaseModel
from fastapi.middleware.cors import CORSMiddleware
import yfinance as yf
import pandas as pd
from indicator_engine.dsl import DSLEvaluator, LogicalCondition
from typing import Dict, Any, List, Optional, Union
import json
from datetime import datetime, timedelta

router = APIRouter()


def portfolio_drawdown(curves, allocation):
    """Mark all legs at each timestamp, carrying cash until their first bar."""
    equity = pd.concat(curves, axis=1).sort_index().ffill().fillna(allocation).sum(axis=1)
    peak = equity.cummax().clip(lower=allocation * len(curves))
    return round(float(((equity / peak - 1) * 100).min()), 2)


DEFAULT_BUY_STRATEGY = {
    "operator": "AND",
    "conditions": [
        {
            "indicator": "EMA",
            "params": {"period": 20},
            "comparison": ">",
            "value": {
                "indicator": "EMA",
                "params": {"period": 50}
            }
        }
    ]
}

DEFAULT_SELL_STRATEGY = {
    "operator": "OR",
    "conditions": [
        {
            "indicator": "EMA",
            "params": {"period": 20},
            "comparison": "<",
            "value": {
                "indicator": "EMA",
                "params": {"period": 50}
            }
        }
    ]
}

def normalize_condition_tree(cond, default_strategy=None):
    """Normalize aliases only. Invalid rules never become another strategy."""
    if isinstance(cond, str):
        cond = json.loads(cond)
    if isinstance(cond, list):
        cond = {"operator": "AND", "conditions": cond}
    return normalize_single_node(cond)


def normalize_single_node(node, fallback=None):
    if not isinstance(node, dict) or not node:
        raise ValueError("A nonempty strategy rule is required")
    if any(k in node for k in ("operator", "logic", "conditions")):
        op = node.get("operator", node.get("logic"))
        children = node.get("conditions")
        if op not in ("AND", "OR") or not isinstance(children, list) or not children:
            raise ValueError("AND/OR groups require nonempty conditions")
        result = {"operator": op, "conditions": [normalize_single_node(c) for c in children]}
        LogicalCondition(**result)
        return result
    result = {"indicator": node.get("indicator", node.get("left")),
              "params": node.get("params", node.get("left_params", {})),
              "comparison": node.get("comparison", node.get("op")),
              "value": node.get("value", node.get("right_value"))}
    if node.get("right_type") == "indicator":
        result["value"] = {"indicator": node.get("right"), "params": node.get("right_params", {})}
    from indicator_engine.dsl.models import ComparisonCondition
    ComparisonCondition(**result)
    return result


YF_INDEX_ALIASES = {
    "^NSEI": "^NSEI",
    "NIFTY": "^NSEI",
    "NIFTY 50": "^NSEI",
    "NIFTY50": "^NSEI",
    "NIFTY_50": "^NSEI",
    "NSE": "^NSEI",
    "^NSEBANK": "^NSEBANK",
    "BANKNIFTY": "^NSEBANK",
    "BANK NIFTY": "^NSEBANK",
    "NIFTY BANK": "^NSEBANK",
    "NIFTY_BANK": "^NSEBANK",
    "^BSESN": "^BSESN",
    "SENSEX": "^BSESN",
    "BSE SENSEX": "^BSESN",
    "BSESN": "^BSESN",
    "^CNXFIN": "^CNXFIN",
    "FINNIFTY": "^CNXFIN",
    "NIFTY FIN SERVICE": "^CNXFIN",
    "NIFTY_FIN_SERVICE": "^CNXFIN",
    "^CNXIT": "^CNXIT",
    "NIFTY IT": "^CNXIT",
    "NIFTY_IT": "^CNXIT",
    "NIFTYIT": "^CNXIT",
    "CNXIT": "^CNXIT",
    "MIDCPNIFTY": "NIFTY_MIDCAP_100.NS",
    "NIFTY MIDCAP 100": "NIFTY_MIDCAP_100.NS",
    "NIFTY_MIDCAP_100": "NIFTY_MIDCAP_100.NS",
    "ZOMATO": "ETERNAL.NS",
    "ZOMOTO": "ETERNAL.NS",
    "TATAMOTORS": "TMPV.NS",
}


def normalize_yf_ticker(symbol: str) -> str:
    raw = str(symbol or "").strip().upper()
    if not raw:
        return ""
    clean = raw[:-3] if raw.endswith((".NS", ".BO")) else raw
    if clean in YF_INDEX_ALIASES:
        return YF_INDEX_ALIASES[clean]
    if raw.startswith("^") or raw.endswith((".NS", ".BO")):
        return raw
    return f"{raw}.NS"


@router.get("/health")
def health_check():
    return {"status": "AutoTrading Python Engine is LIVE!"}


@router.post("/indicator")
async def calculate_indicator(request: Request):
    """Calculate a technical indicator using AutoTrading's indicator_engine so Aegis and Studio match 1:1."""
    try:
        req_data = await request.json()
    except Exception:
        req_data = {}
    if not isinstance(req_data, dict):
        req_data = {}

    raw_symbol = req_data.get("symbol") or req_data.get("ticker") or ""
    if not str(raw_symbol).strip():
        return {"success": False, "error": "Missing 'symbol' parameter."}

    yf_sym = normalize_yf_ticker(raw_symbol)
    ind_raw = str(req_data.get("indicator") or req_data.get("indicator_type") or "RSI").strip().upper()
    ind = "BOLLINGER" if ind_raw == "BB" else ind_raw

    try:
        period = int(req_data.get("period", 14))
    except (ValueError, TypeError):
        period = 14

    timeframe = str(req_data.get("timeframe") or req_data.get("interval") or "1D").strip().upper()
    tf_map = {"1M": "1m", "5M": "5m", "15M": "15m", "1H": "1h", "1D": "1d", "1W": "1wk"}
    yf_interval = tf_map.get(timeframe, "1d")

    try:
        lookback_days = int(req_data.get("lookback_days", 730))
    except (ValueError, TypeError):
        lookback_days = 730

    end_dt = datetime.now() + timedelta(days=1)
    start_dt = end_dt - timedelta(days=lookback_days)

    try:
        df = yf.download(
            yf_sym,
            start=start_dt.strftime("%Y-%m-%d"),
            end=end_dt.strftime("%Y-%m-%d"),
            interval=yf_interval,
            progress=False,
        )
        if df.empty:
            return {"success": False, "error": f"No historical data available for {yf_sym}."}

        if isinstance(df.columns, pd.MultiIndex):
            df.columns = df.columns.get_level_values(0)
        df.columns = [str(c).lower() for c in df.columns]
        df = df.ffill().dropna(subset=["close"])
        if df.empty:
            return {"success": False, "error": f"No valid close data available for {yf_sym}."}

        def safe_float(val):
            if val is None or pd.isna(val):
                return None
            return float(round(val, 2))

        current_price = safe_float(df["close"].iloc[-1])
        evaluator = DSLEvaluator()
        params = {} if ind == "MACD" else {"period": period}
        res = evaluator.registry.calculate(ind, df, params=params)

        result = {
            "success": True,
            "symbol": str(raw_symbol).strip().upper(),
            "yf_symbol": yf_sym,
            "indicator": ind_raw,
            "period": period,
            "timeframe": timeframe,
            "current_price": current_price,
        }

        if isinstance(res, pd.Series):
            result["value"] = safe_float(res.iloc[-1])
        elif isinstance(res, pd.DataFrame):
            if ind == "MACD":
                result["macd"] = safe_float(res["macd"].iloc[-1])
                sig_col = res.get("macd_signal") if "macd_signal" in res else res.get("signal")
                result["signal"] = safe_float(sig_col.iloc[-1]) if sig_col is not None else None
            elif ind == "BOLLINGER":
                result["upper"] = safe_float(res["upper"].iloc[-1])
                result["lower"] = safe_float(res["lower"].iloc[-1])
                if "middle" in res:
                    result["middle"] = safe_float(res["middle"].iloc[-1])
            else:
                result["value"] = {k: safe_float(v) for k, v in res.iloc[-1].to_dict().items()}
        elif isinstance(res, tuple):
            if ind == "MACD":
                result["macd"] = safe_float(res[0].iloc[-1])
                result["signal"] = safe_float(res[1].iloc[-1])
            elif ind == "BOLLINGER":
                result["upper"] = safe_float(res[0].iloc[-1])
                result["lower"] = safe_float(res[1].iloc[-1])

        return result
    except Exception as e:
        return {"success": False, "error": str(e)}

@router.post("/evaluate")
async def evaluate_strategy(request: Request):
    try:
        try:
            req_data = await request.json()
        except Exception:
            req_data = {}
        if not isinstance(req_data, dict):
            req_data = {}

        # 1. Parse Tickers / Symbols
        ticker_val = (
            req_data.get("ticker")
            or req_data.get("symbol")
            or req_data.get("tickers")
            or req_data.get("symbols")
        )
        if isinstance(ticker_val, list):
            tickers = [normalize_yf_ticker(t) for t in ticker_val if str(t).strip()]
        else:
            tickers = [normalize_yf_ticker(t) for t in str(ticker_val).split(',') if t.strip()]
        tickers = [t for t in tickers if t]
        if not ticker_val or not tickers:
            raise ValueError("Specify at least one ticker")

        # 2. Parse Dates
        end_date = req_data.get("end_date") or req_data.get("endDate")
        if not end_date or not str(end_date).strip():
            end_date = datetime.now().strftime("%Y-%m-%d")
        else:
            end_date = str(end_date).strip()

        start_date = req_data.get("start_date") or req_data.get("startDate")
        if not start_date or not str(start_date).strip():
            try:
                end_dt = datetime.strptime(end_date, "%Y-%m-%d")
                start_date = (end_dt - timedelta(days=365)).strftime("%Y-%m-%d")
            except Exception:
                start_date = "2023-01-01"
        else:
            start_date = str(start_date).strip()

        start_dt = datetime.strptime(start_date, "%Y-%m-%d")
        end_dt = datetime.strptime(end_date, "%Y-%m-%d")
        if start_dt > end_dt:
            raise ValueError("Start date is after end date")

        # 3. Capital
        cap_val = req_data.get("initial_capital") if req_data.get("initial_capital") is not None else req_data.get("initialCapital")
        if cap_val is None:
            cap_val = req_data.get("capital", 100000.0)
        try:
            total_initial_capital = float(cap_val)
        except (ValueError, TypeError) as exc:
            raise ValueError("Invalid capital") from exc

        if not __import__("math").isfinite(total_initial_capital) or total_initial_capital <= 0:
            raise ValueError("Capital must be positive and finite")
        from indicator_engine.risk import parse_stop_loss
        stop_loss_pct, stop_loss_type = parse_stop_loss(req_data)

        # 5. Timeframe
        timeframe = str(req_data.get("timeframe") or req_data.get("interval") or "1D").upper()
        if timeframe not in {"1M","5M","15M","1H","1D","1W"}:
            raise ValueError("Unsupported timeframe")

        # 6. Strategies
        raw_buy = (
            req_data.get("buy_strategy")
            or req_data.get("buyStrategy")
            or req_data.get("entry_conditions")
            or req_data.get("entryConditions")
            or req_data.get("buyDsl")
        )
        raw_sell = (
            req_data.get("sell_strategy")
            or req_data.get("sellStrategy")
            or req_data.get("exit_conditions")
            or req_data.get("exitConditions")
            or req_data.get("sellDsl")
        )

        norm_buy = normalize_condition_tree(raw_buy, DEFAULT_BUY_STRATEGY)
        norm_sell = normalize_condition_tree(raw_sell, DEFAULT_SELL_STRATEGY)

        buy_cond = LogicalCondition(**norm_buy)
        sell_cond = LogicalCondition(**norm_sell)

        evaluator = DSLEvaluator()

        capital_per_ticker = total_initial_capital / len(tickers)
        total_final_capital = 0
        total_trades_count = 0
        stock_reports = []
        curves = []

        for idx, ticker in enumerate(tickers):
            tf_map = {"1M": "1m", "5M": "5m", "15M": "15m", "1H": "1h", "1D": "1d", "1W": "1wk"}
            yf_interval = tf_map.get(timeframe, "1d")

            yf_end = end_date
            try:
                end_dt = datetime.strptime(end_date, "%Y-%m-%d")
                yf_end = (end_dt + timedelta(days=1)).strftime("%Y-%m-%d")
            except Exception:
                pass

            df = yf.download(ticker, start=start_date, end=yf_end, interval=yf_interval, progress=False)
            if df.empty:
                raise ValueError(f"No market data for {ticker}")

            if isinstance(df.columns, pd.MultiIndex):
                df.columns = df.columns.get_level_values(0)
            df.columns = [str(c).lower() for c in df.columns]

            df.dropna(subset=['close'], inplace=True)
            if df.empty:
                raise ValueError(f"No usable market data for {ticker}")

            # Extract indicators and thresholds to attach to frontend
            used_indicators = {}
            def extract_indicators(cond_dict):
                if not isinstance(cond_dict, dict):
                    return
                if 'operator' in cond_dict and 'conditions' in cond_dict:
                    for c in cond_dict.get('conditions', []):
                        extract_indicators(c)
                elif 'indicator' in cond_dict:
                    ind = cond_dict.get('indicator')
                    params = cond_dict.get('params', {}) or {}
                    if ind and ind != 'Close':
                        key = f"{ind}_{'_'.join(f'{k}{v}' for k,v in params.items())}"
                        try:
                            res = evaluator.registry.calculate(ind, df, params)
                            if isinstance(res, pd.DataFrame):
                                for col in res.columns:
                                    used_indicators[f"{key}_{col}"] = res[col]
                            else:
                                used_indicators[key] = res
                        except Exception:
                            pass

                    val = cond_dict.get('value')
                    if isinstance(val, dict) and 'indicator' in val:
                        extract_indicators(val)
                    elif isinstance(val, (int, float)):
                        key = f"Threshold_{val}"
                        used_indicators[key] = float(val)

            extract_indicators(norm_buy)
            extract_indicators(norm_sell)

            for k, v in used_indicators.items():
                df[k] = v

            try:
                buy_eval = evaluator.evaluate(buy_cond, df)
                sell_eval = evaluator.evaluate(sell_cond, df)
                if not buy_eval['valid'].any() or not sell_eval['valid'].any():
                    raise ValueError("Insufficient indicator warm-up data")
                df['buy_signal'] = buy_eval['signal'].fillna(False).astype(bool)
                df['buy_reason'] = buy_eval['reason'].fillna('')
                df['sell_signal'] = sell_eval['signal'].fillna(False).astype(bool)
                df['sell_reason'] = sell_eval['reason'].fillna('')
            except Exception as exc:
                raise ValueError(f"Signal evaluation failed for {ticker}: {exc}") from exc

            capital = capital_per_ticker
            shares_held = 0
            buy_price = 0.0
            highest_price = 0.0
            trades = 0
            peak_equity = capital_per_ticker
            max_drawdown_pct = 0.0

            trade_log = []
            price_history = []
            equity_curve = {}

            for date, row in df.iterrows():
                current_price = float(row['close'])
                if pd.isna(current_price):
                    continue
                date_str = str(date)

                point = {"date": date_str, "price": round(current_price, 2)}
                for k in used_indicators.keys():
                    val = row.get(k)
                    if not pd.isna(val):
                        point[k] = round(float(val), 2)

                price_history.append(point)

                # Track mark-to-market drawdown
                bar_equity = capital + (shares_held * current_price)
                equity_curve[date] = bar_equity
                if bar_equity > peak_equity:
                    peak_equity = bar_equity
                if peak_equity > 0:
                    dd_pct = ((bar_equity - peak_equity) / peak_equity) * 100.0
                    if dd_pct < max_drawdown_pct:
                        max_drawdown_pct = dd_pct

                # 0. Update Trailing High
                if shares_held > 0:
                    highest_price = max(highest_price, current_price)

                # 1. Stop Loss (only when enabled)
                if shares_held > 0 and stop_loss_type != 'none' and stop_loss_pct > 0:
                    sl_price = highest_price * (1 - stop_loss_pct) if stop_loss_type == 'trailing' else buy_price * (1 - stop_loss_pct)
                    if current_price <= sl_price:
                        sell_value = shares_held * current_price
                        trade_pnl = sell_value - (shares_held * buy_price)
                        capital += sell_value
                        trades += 1
                        sl_name = "Trailing Stop" if stop_loss_type == 'trailing' else "Stop Loss"
                        trade_log.append({
                            "ticker": ticker,
                            "type": "STOP_LOSS",
                            "date": date_str,
                            "price": round(current_price, 2),
                            "shares": shares_held,
                            "pnl": round(trade_pnl, 2),
                            "capital": round(capital, 2),
                            "reason": f"{sl_name} Hit (-{round(stop_loss_pct*100, 2)}%)"
                        })
                        shares_held = 0
                        buy_price = 0.0
                        highest_price = 0.0
                        continue

                # 2. Buy Signal
                if row['buy_signal'] and shares_held == 0:
                    shares_held = int(capital // current_price)
                    if shares_held > 0:
                        cost = shares_held * current_price
                        capital -= cost
                        buy_price = current_price
                        highest_price = current_price
                        reason_str = row.get('buy_reason', 'Strategy BUY Condition Met')
                        trade_log.append({
                            "ticker": ticker,
                            "type": "BUY",
                            "date": date_str,
                            "price": round(buy_price, 2),
                            "shares": shares_held,
                            "cost": round(cost, 2),
                            "reason": reason_str
                        })

                # 3. Sell Signal
                elif row['sell_signal'] and shares_held > 0:
                    sell_value = shares_held * current_price
                    trade_pnl = sell_value - (shares_held * buy_price)
                    capital += sell_value
                    trades += 1
                    reason_str = row.get('sell_reason', 'Strategy SELL Condition Met')
                    trade_log.append({
                        "ticker": ticker,
                        "type": "SELL",
                        "date": date_str,
                        "price": round(current_price, 2),
                        "shares": shares_held,
                        "pnl": round(trade_pnl, 2),
                        "capital": round(capital, 2),
                        "reason": reason_str
                    })
                    shares_held = 0
                    buy_price = 0.0
                    highest_price = 0.0

                # 4. Intraday Square Off (15:15)
                elif hasattr(date, 'hour') and date.hour == 15 and date.minute >= 15 and shares_held > 0:
                    sell_value = shares_held * current_price
                    trade_pnl = sell_value - (shares_held * buy_price)
                    capital += sell_value
                    trades += 1
                    trade_log.append({
                        "ticker": ticker,
                        "type": "SELL",
                        "date": date_str,
                        "price": round(current_price, 2),
                        "shares": shares_held,
                        "pnl": round(trade_pnl, 2),
                        "capital": round(capital, 2),
                        "reason": "Intraday Square Off (15:15)"
                    })
                    shares_held = 0
                    buy_price = 0.0
                    highest_price = 0.0

            if shares_held > 0:
                current_price = float(df.iloc[-1]['close'])
                sell_value = shares_held * current_price
                trade_pnl = sell_value - (shares_held * buy_price)
                capital += sell_value
                trades += 1
                trade_log.append({
                    "ticker": ticker,
                    "type": "AUTO_CLOSE",
                    "date": str(df.index[-1]),
                    "price": round(current_price, 2),
                    "shares": shares_held,
                    "pnl": round(trade_pnl, 2),
                    "capital": round(capital, 2),
                    "reason": "Backtest Period Ended"
                })

            total_final_capital += capital
            total_trades_count += trades

            if capital > peak_equity:
                peak_equity = capital
            if peak_equity > 0:
                dd_pct = ((capital - peak_equity) / peak_equity) * 100.0
                if dd_pct < max_drawdown_pct:
                    max_drawdown_pct = dd_pct

            stock_pnl = capital - capital_per_ticker
            stock_roi = (stock_pnl / capital_per_ticker) * 100 if capital_per_ticker > 0 else 0

            curves.append(pd.Series(equity_curve))
            stock_reports.append({
                "ticker": ticker,
                "summary": {
                    "trades": trades,
                    "initial_capital": round(capital_per_ticker, 2),
                    "final_capital": round(capital, 2),
                    "total_pnl": round(stock_pnl, 2),
                    "roi": round(stock_roi, 2),
                    "max_drawdown": round(max_drawdown_pct, 2)
                },
                "trade_log": trade_log,
                "price_history": price_history
            })

        total_pnl = total_final_capital - total_initial_capital
        roi = (total_pnl / total_initial_capital) * 100 if total_initial_capital > 0 else 0
        portfolio_max_dd = portfolio_drawdown(curves, capital_per_ticker)

        return {
            "success": True,
            "portfolio_summary": {
                "tickers": ",".join(tickers),
                "trades": total_trades_count,
                "initial_capital": round(total_initial_capital, 2),
                "final_capital": round(total_final_capital, 2),
                "total_pnl": round(total_pnl, 2),
                "roi": round(roi, 2),
                "max_drawdown": portfolio_max_dd
            },
            "stock_reports": stock_reports
        }

    except Exception as e:
        return {"success": False, "error": str(e), "status": "invalid_or_insufficient_data"}


