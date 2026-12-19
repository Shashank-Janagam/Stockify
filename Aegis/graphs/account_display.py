"""Format account values and compute subtotals without an additional model call."""
import re
from decimal import Decimal, InvalidOperation
from collections import defaultdict

from tools.read_sql import LIMIT


def label(key):
    key = key.replace("PnL", "Pnl").replace("PnlPercent", "Pnl_percent")
    words = re.sub(r"([a-z])([A-Z])", r"\1 \2", key.replace("_", " ")).lower()
    return words.capitalize().replace("pnl", "P&L").replace("Pnl", "P&L")


def value(key, raw):
    if raw is None:
        return "—"
    text = str(raw).replace("\n", " ").replace("|", r"\|").replace("<", "&lt;").replace(">", "&gt;")
    if not re.fullmatch(r"-?\d+(?:\.\d+)?", text):
        return text
    field = label(key).lower()
    number = Decimal(text)
    if "percent" in field or "pct" in field:
        return f"{number:,.2f}%"
    if re.search(r"\b(count|qty|quantity|shares|ratio|rate|id)\b", field):
        return text
    if field == "current" or re.search(r"\b(cash|balance|price|cost|amount|invested|value|p&l|profits?|loss|returns|credits?|debits?|turnover|inr)\b", field):
        whole, fraction = f"{abs(number):.2f}".split(".")
        prefix = re.sub(r"(\d)(?=(\d{2})+$)", r"\1,", whole[:-3])
        return ("-" if number < 0 else "") + "₹" + (prefix + "," if prefix else "") + whole[-3:] + "." + fraction
    return text


def render(data, columns=None):
    if isinstance(data, dict) and "portfolio_summary" in data:
        portfolio = data["portfolio_summary"]
        summary = portfolio.get("summary") or data.get("live_stats") or {}
        holdings = portfolio.get("holdings") or []
        fields = ("currentValue", "currentInvested", "currentReturnsPercent", "realizedPnL",
                  "monthlyRealizedPnL", "dayReturns")
        metrics = {k: summary[k] for k in fields if k in summary}
        columns = ("symbol", "quantity", "currentPrice", "current", "pnl")
        return render(metrics or summary) + f"\n\n**Holdings ({len(holdings)})**\n\n" + render(holdings, columns)
    if isinstance(data, list):
        if not data:
            return "No matching records."
        keys = [k for k in columns if k in data[0]] if columns else list(data[0])
        if len(data) == 1 and len(keys) <= 6:
            return render({k: data[0][k] for k in keys})
        if "balance_after" in keys and "title" in keys:
            keys = ["created_at", "title", "type", "amount", "balance_after"]
        def line(items):
            return "| " + " | ".join(items) + " |"
        return "\n".join([line(map(label, keys)), line(["---"] * len(keys)),
                          *[line(value(k, row.get(k)) for k in keys) for row in data[:LIMIT]]])
    if isinstance(data, dict):
        return "\n".join(f"- **{label(k)}** {value(k, v)}" for k, v in data.items()
                         if not isinstance(v, (dict, list)))
    raise ValueError("Unexpected account response")


def subtotals(rows):
    """The history endpoint returns at most the latest 100 entries."""
    groups = defaultdict(lambda: {"CREDIT": Decimal(0), "DEBIT": Decimal(0), "entries": 0})
    for row in rows:
        if not isinstance(row, dict) or row.get("type") not in ("CREDIT", "DEBIT"):
            return None
        month = str(row.get("created_at", ""))[:7]
        if not re.fullmatch(r"\d{4}-\d{2}", month):
            return None
        try:
            amount = Decimal(str(row.get("amount")))
        except InvalidOperation:
            return None
        if not amount.is_finite():
            return None
        groups[month][row["type"]] += abs(amount)
        groups[month]["entries"] += 1
    for group in groups.values():
        group["net_cash_flow"] = group["CREDIT"] - group["DEBIT"]
    return {"monthly_cash_flow": dict(groups), "history_may_be_truncated": len(rows) >= 100,
            "oldest_month_may_be_partial": min(groups) if groups and len(rows) >= 100 else None}

