"""Validate the rule tree and convert between engine and Studio units."""
import json
import math
from pathlib import Path

STUDIES = json.loads(Path(__file__).with_name("study_catalog.json").read_text(encoding="utf8"))
from datetime import date, timedelta


_YF_INDEX_ALIASES = {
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


def _normalize_yf_ticker(sym: str) -> str:
    """Normalize a single symbol/index to the exact Yahoo Finance ticker Studio uses."""
    raw = str(sym).strip().upper()
    if not raw:
        return ""
    clean = raw[:-3] if raw.endswith((".NS", ".BO")) else raw
    if clean in _YF_INDEX_ALIASES:
        return _YF_INDEX_ALIASES[clean]
    if raw.startswith("^") or raw.endswith((".NS", ".BO")):
        return raw
    return f"{raw}.NS"


def validated_rules(raw):
    root = json.loads(raw) if isinstance(raw, str) else raw

    def indicator(node):
        if not isinstance(node, dict):
            raise ValueError("Expected an indicator")
        key = str(node.get("indicator", "")).upper()
        if key in STUDIES:
            spec = STUDIES[key]
            params = node.get("params", {})
            if not isinstance(params, dict):
                raise ValueError("Invalid indicator parameters")
            options = {**spec["params"], **params}
            if spec["columns"] and options.pop("column", None) not in spec["columns"]:
                raise ValueError(f"Select a {key} output from {spec['columns']}")
            if options.keys() != spec["params"].keys():
                raise ValueError("Unknown indicator parameters")
            for name, value in options.items():
                if type(value) not in (int, float) or not math.isfinite(value) or value <= 0:
                    raise ValueError("Invalid study parameter")
                if name in ("alpha", "offset", "beta", "accel_step", "accel_max"):
                    valid = value <= 1
                elif name in ("percent", "stddev", "sigma", "coef", "multiple"):
                    valid = value <= 20
                else:
                    valid = (type(value) is int and value <= (500 if name == "period" else 200)
                             and (value >= 2 or name != "period" or key == "LOGRETURN"))
                if not valid:
                    raise ValueError(f"Invalid {key} {name}")
            for names in (("short_period", "medium_period", "long_period"), ("roc1", "roc2", "roc3", "roc4")):
                periods = [options[n] for n in names if n in options]
                if periods != sorted(set(periods)):
                    raise ValueError("Periods must increase")
            if options.get("accel_step", 0) > options.get("accel_max", 1):
                raise ValueError("Invalid acceleration")
            node["indicator"] = key
            return
        if key not in {"EMA", "SMA", "RSI", "MACD", "BOLLINGER", "CLOSE", "OBI"}:
            raise ValueError("Unsupported indicator")
        node["indicator"] = "Close" if key == "CLOSE" else key
        params = node.get("params", {})
        if not isinstance(params, dict):
            raise ValueError("Invalid indicator parameters")
        if key in ("EMA", "SMA", "RSI") or "period" in params:
            period = params.get("period")
            if type(period) is not int or period <= 0:
                raise ValueError("Indicator period must be a positive integer")
        allowed = {"EMA":{"period"}, "SMA":{"period"}, "RSI":{"period"},
                   "MACD":{"fast","slow","signal","column"},
                   "BOLLINGER":{"period","std_dev","column"}, "CLOSE":set(), "OBI":set()}[key]
        if key == "MACD":
            for name in ("fast", "slow", "signal"):
                alias = name + "_period"
                if alias in params:
                    if name in params and params[name] != params[alias]:
                        raise ValueError("Conflicting MACD periods")
                    params[name] = params.pop(alias)
            if params.get("column") == "signal":
                params["column"] = "macd_signal"
        if set(params) - allowed:
            raise ValueError("Unknown indicator parameters")
        if key in ("MACD","BOLLINGER"):
            columns = {"MACD":{"macd","macd_signal","signal","macd_hist"},
                       "BOLLINGER":{"upper","mid","middle","lower","upper_band","middle_band","lower_band"}}[key]
            if params.get("column") not in columns:
                raise ValueError("Specify the indicator output column")
        for period_key in ("fast","slow","signal"):
            if period_key in params and (type(params[period_key]) is not int or params[period_key] <= 0):
                raise ValueError("Indicator period must be a positive integer")
        if key == "MACD" and params.get("fast",12) >= params.get("slow",26):
            raise ValueError("MACD fast period must be below slow period")

    def group(node, depth):
        if (depth > 12 or not isinstance(node, dict) or node.get("operator") not in ("AND", "OR")
                or not isinstance(node.get("conditions"), list) or not node["conditions"]):
            raise ValueError("Each AND/OR group needs at least one valid condition")
        for rule in node["conditions"]:
            if isinstance(rule, dict) and "operator" in rule:
                group(rule, depth + 1)
                continue
            indicator(rule)
            if rule.get("comparison") not in (">", "<", "==", ">=", "<=", "!=", "crosses_above", "crosses_below"):
                raise ValueError("Unsupported comparison")
            value = rule.get("value")
            if isinstance(value, dict):
                indicator(value)
            elif type(value) not in (float, int) or not math.isfinite(value):
                raise ValueError("Comparison needs a number or indicator")

    group(root, 0)
    return root


def studio_config(strategy, ticker=None):
    raw = strategy.get("tickers") or strategy.get("ticker") or strategy.get("symbol") or ticker
    if isinstance(raw, str):
        raw = raw.split(",")
    if not isinstance(raw, list) or not raw or any(not isinstance(t, str) or not t.strip() for t in raw):
        raise ValueError("A stock or index is required")
    tickers = list(dict.fromkeys(_normalize_yf_ticker(t) for t in raw))
    intervals = {v.lower(): v for v in ("1m", "5m", "15m", "1h", "1D", "1W")}
    timeframe = intervals.get(str(strategy.get("timeframe") or "1D").lower())
    if not timeframe:
        raise ValueError("Unsupported timeframe")
    cap = float(strategy.get("capital", strategy.get("initial_capital", 100000)))
    if not math.isfinite(cap) or cap <= 0:
        raise ValueError("Capital must be positive")
    stop = str(strategy.get("stopLossType") or strategy.get("stop_loss_type") or "none").lower()
    pct = float(strategy.get("stopLossPct", strategy.get("stop_loss_pct", 0)))
    if "stopLossPct" not in strategy:
        if not 0 <= pct <= 1:
            raise ValueError("stop_loss_pct uses fractions; use stopLossPct for percentage points")
        pct *= 100
    if stop not in ("fixed", "trailing", "none") or not 0 <= pct <= 100 or (stop != "none" and not pct):
        raise ValueError("Invalid stop loss")
    today = date.today()
    end = date.fromisoformat(strategy.get("endDate") or strategy.get("end_date") or today.isoformat())
    start = date.fromisoformat(strategy.get("startDate") or strategy.get("start_date") or
                               (end - timedelta(days=365)).isoformat())
    if start > end:
        raise ValueError("End date precedes start date")
    return {
        "name": str(strategy.get("name") or "Custom Strategy").strip(),
        "tickers": tickers, "capital": cap, "timeframe": timeframe,
        "startDate": start.isoformat(), "endDate": end.isoformat(),
        "startTime": strategy.get("startTime") or "09:15", "endTime": strategy.get("endTime") or "15:30",
        "stopLossType": stop, "stopLossPct": 0 if stop == "none" else pct,
        "buyDsl": validated_rules(strategy.get("buyDsl") or strategy.get("buy_strategy")),
        "sellDsl": validated_rules(strategy.get("sellDsl") or strategy.get("sell_strategy")),
    }
