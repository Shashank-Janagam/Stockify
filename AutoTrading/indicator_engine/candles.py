"""Explicit bar boundaries in exchange-local time."""
from datetime import timedelta

def candle_bucket(timestamp, timeframe):
    key=timeframe.lower()
    if key == "1d":
        return timestamp.replace(hour=0,minute=0,second=0,microsecond=0)
    if key == "1w":
        return (timestamp-timedelta(days=timestamp.weekday())).replace(hour=0,minute=0,second=0,microsecond=0)
    minutes={"1m":1,"5m":5,"15m":15,"1h":60}.get(key)
    if minutes is None:
        raise ValueError("Unsupported candle interval")
    # Anchor intraday candles to the NSE regular session open.
    anchor=timestamp.replace(hour=9,minute=15,second=0,microsecond=0)
    elapsed=int((timestamp-anchor).total_seconds()//60)
    return anchor+timedelta(minutes=(elapsed//minutes)*minutes)
