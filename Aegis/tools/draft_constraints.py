"""Check explicitly labelled user constraints before accepting a generated draft."""
import re
from tools.strategy_config import _normalize_yf_ticker


def preserve(spec, text):
    # A caller can prepend context on its own line. Later explicit values win.
    def last(pattern):
        matches = re.findall(pattern, text, re.I)
        return matches[-1] if matches else None

    dates = last(r"(\d{4}-\d\d-\d\d)\s*(?:to|through|,\s*endDate\s*=)\s*(\d{4}-\d\d-\d\d)")
    if dates:
        spec["startDate"], spec["endDate"] = dates
    cap = last(r"\b(?:initial_)?capital\s*[:=]?\s*(?:INR|Rs\.?|₹)?\s*(\d+(?:,\d+)*(?:\.\d+)?)(?!\w|\.\d)")
    if cap:
        spec["initial_capital"] = spec["capital"] = float(cap.replace(",", ""))
    tf = last(r"\b(1m|5m|15m|1h|1D|1W|daily|weekly)\b")
    if tf:
        spec["timeframe"] = {"daily":"1D", "weekly":"1W"}.get(tf.lower(),tf)
    symbol = re.search(r"(?m)^([A-Z][A-Z0-9&-]*(?:\.(?:NS|BO))?)(?: daily| weekly| 1D| 1W| 1h| 15m| 5m| 1m)?:", text)
    if symbol and symbol[1] not in ("AND","OR","RSI","MACD"):
        spec["tickers"] = [_normalize_yf_ticker(symbol[1])]
    risk = last(r"(\d+(?:\.\d+)?)\s*(%|bps)\s*(fixed|trailing)\s+stop")
    if risk:
        spec["stopLossPct"] = float(risk[0]) / (100 if risk[1].lower()=="bps" else 1)
        spec["stop_loss_type"] = spec["stopLossType"] = risk[2].lower()
    if re.search(r"\bno stop\b", text, re.I):
        spec.update(stopLossPct=0, stopLossType="none", stop_loss_type="none")
    def walk(n):
        if "operator" in n:
            for child in n["conditions"]:
                yield from walk(child)
        else:
            yield n
            if isinstance(n.get("value"), dict):
                yield n["value"]
    nodes = [n for side in ("buy_strategy","sell_strategy") for n in walk(spec[side])]
    for kind, period in re.findall(r"\b(RSI|EMA|SMA)\s*\(?\s*(\d+)\b", text, re.I):
        if not any(n["indicator"] == kind.upper() and n.get("params",{}).get("period")==int(period) for n in nodes):
            raise ValueError("Requested indicator period was not preserved")
    triple = last(r"\b(\d+)/(\d+)/(\d+)\b")
    if triple and re.search(r"\bMACD\b", text, re.I):
        params = [n["params"] for n in nodes if n["indicator"]=="MACD"]
        if not params or any(tuple(p.get(k) for k in ("fast","slow","signal")) != tuple(map(int,triple)) for p in params):
            raise ValueError("Requested MACD periods were not preserved")
