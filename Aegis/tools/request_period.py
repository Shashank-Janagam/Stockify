"""Separate historical duration from candle interval."""
import calendar
import re
from datetime import date, timedelta


def period_in(text):
    text = text.lower()
    pattern = r"\b(?:one|two|three|six|twelve|[1-9]\d{0,2})\s*(?:months?|mo|years?|y|weeks?|w|days?|d)\b"
    matches = list(re.finditer(pattern, text))
    if not matches:
        return None
    value = matches[-1].group()
    amount = re.match(r"(one|two|three|six|twelve|\d+)", value).group()
    number = {"one":1, "two":2, "three":3, "six":6, "twelve":12}.get(amount)
    number = number or int(amount)
    unit = value[len(amount):].strip()
    return number, ("month" if unit.startswith("mo") else "year" if unit.startswith("y")
                    else "week" if unit.startswith("w") else "day")


def apply_period(strategy, text):
    found = period_in(text)
    # '1m' alone is a candle interval. A transition from 1y is a duration correction.
    if re.search(r"\bfrom\s+\d+y\s+to\s+(\d+)m\b", text, re.I):
        found = int(re.search(r"\bto\s+(\d+)m\b", text, re.I)[1]), "month"
    if not found:
        return dict(strategy)
    amount, unit = found
    end = date.fromisoformat(strategy.get("endDate") or strategy.get("end_date") or date.today().isoformat())
    if unit in ("month", "year"):
        month = end.year * 12 + end.month - 1 - amount * (12 if unit == "year" else 1)
        year, month = divmod(month, 12)
        start = date(year, month + 1, min(end.day, calendar.monthrange(year, month + 1)[1]))
    else:
        start = end - timedelta(days=amount * (7 if unit == "week" else 1))
    result = dict(strategy)
    result.pop("start_date", None)
    result.pop("end_date", None)
    result.update(startDate=start.isoformat(), endDate=end.isoformat())
    return result
