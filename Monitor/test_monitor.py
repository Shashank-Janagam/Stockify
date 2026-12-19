"""
test_monitor.py
───────────────
Quick sanity test: starts the monitor, adds a watcher for TCS with a simple
RSI strategy, and prints every event to the console for 60 seconds.

Run:
    python test_monitor.py

You should see:
  → Warm-up messages (Yahoo candles loaded)
  → TICK events every few seconds (live prices)
  → INDICATORS events on each 1-minute candle close (RSI, EMA values)
  → SIGNAL events if the strategy triggers

Requires the Upstox-Backend and Redis to be running.
"""

import asyncio
import logging
import json
from dotenv import load_dotenv
load_dotenv()

logging.basicConfig(
    level  = logging.INFO,
    format = "%(asctime)s [%(levelname)s] %(message)s",
    datefmt= "%H:%M:%S",
)

from watchers.watcher_manager import manager


WATCH_SYMBOLS = ["TCS", "INFY", "RELIANCE"]

# Simple strategy: RSI below 70 AND EMA-20 above EMA-50 (a basic bullish filter)
SAMPLE_STRATEGY = {
    "operator": "AND",
    "conditions": [
        {
            "indicator": "RSI",
            "params": {"period": 14},
            "comparison": "<",
            "value": 70
        },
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


async def print_event(event: dict):
    """Print all events to console (replace with real dashboard/notification later)."""
    t = event.get("type")

    if t == "TICK":
        print(f"  📈 TICK    {event['symbol']:10s} ₹{event['price']:.2f}")

    elif t == "INDICATORS":
        inds = event.get("indicators", {})
        rsi  = inds.get("RSI_14", "?")
        ema20= inds.get("EMA_20", "?")
        signal_flag = "🔔 SIGNAL!" if event.get("signal") else ""
        print(
            f"  📊 CANDLE  {event['symbol']:10s} "
            f"₹{event.get('price', 0):.2f} | RSI={rsi} | EMA20={ema20} | "
            f"candles={event.get('candle_count')} {signal_flag}"
        )
        if event.get("reason"):
            print(f"           Reason: {event['reason']}")

    elif t == "SIGNAL":
        print(f"\n  🚨 ===== SIGNAL ===== {event['symbol']} @ ₹{event.get('price', 0):.2f}")
        print(f"           {event.get('reason')}")
        print(f"           Indicators: {json.dumps(event.get('indicators', {}), indent=12)}\n")


async def main():
    print("\n🚀 Starting Monitor test run…")
    print(f"   Watching: {', '.join(WATCH_SYMBOLS)}")
    print("   Strategy: RSI < 70 AND EMA(20) > EMA(50)")
    print("   Press Ctrl+C to stop.\n")

    await manager.start()

    for sym in WATCH_SYMBOLS:
        wid = await manager.add_watcher(
            symbol         = sym,
            strategy       = SAMPLE_STRATEGY,
            watcher_name   = f"{sym}_test",
            actions        = {"dashboard": True},
            cooldown_sec   = 60,   # alert at most every 60s during test
            warmup_candles = 100,  # fewer candles for faster startup
        )
        print(f"  ✅ Watcher added: {wid}")

    # Let it run for a while and print events
    try:
        while True:
            await asyncio.sleep(1)
    except KeyboardInterrupt:
        print("\n🛑 Stopping…")
    finally:
        await manager.stop()
        print("✅ Done.")


if __name__ == "__main__":
    asyncio.run(main())
