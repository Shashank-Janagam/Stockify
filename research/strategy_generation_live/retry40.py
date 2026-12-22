"""Use spare reservations only for diagnostic replays of failed 503 requests."""
import json
import time
from langchain_core.messages import convert_to_messages
from pilot40 import AEGIS, OUT, Gemini, LIMIT, append_record, dotenv_values

records = [json.loads(line) for line in (OUT / "trials.jsonl").read_text(encoding="utf8").splitlines()]
assert len(records) == 30
client = Gemini(dotenv_values(AEGIS / ".env")["GEMINI_API_KEY1"], OUT)
for row in records:
    for i, trace in zip(row["request_ids"], row["model_trace"]):
        if "HTTP 503" not in trace.get("error", ""):
            continue
        slots = list(OUT.glob("request-*.json"))
        if len(slots) >= LIMIT:
            break
        if any(json.loads(p.read_text()) == ["diagnostic", i] for p in slots):
            continue
        client.identity = ["diagnostic", i]
        time.sleep(13)
        start = time.monotonic()
        event = dict(original=i, retries=1, primary=False)
        try:
            response = client.invoke(convert_to_messages(trace["messages"]))
            event.update(response=response.content, metadata=response.response_metadata)
        except Exception as exc:
            event["error"] = str(exc)
        event.update(request=client.attempts[-1], latency_ms=round(1000*(time.monotonic()-start)))
        append_record(OUT / "diagnostics.jsonl", event)
        print(i, event["request"], event.get("error", "received"))
        if "error" in event and "503" not in event["error"]:
            raise SystemExit(1)
