"""Offline smoke checks with labelled mock responses. Never calls a model provider."""
import json
from unittest.mock import patch

from score import frozen, score_record
from run import Meter, trial


def main():
    from langchain_core.messages import AIMessage
    from models import llm_factory
    case = frozen("ground_truth")["cases"][0]
    fixed = frozen("expected_signals")
    expected = case["expected"]
    Meter.daily_cap = 100
    Meter.calls_today = 0
    Meter.min_gap = 0

    class FakeLLM:
        def invoke(self, messages):
            text = json.dumps({"status": "strategy_draft", "strategy": expected})
            # Adaptive's production parser consumes its raw strategy schema.
            if any("quantitative strategy DSL parser" in str(m.content) for m in messages):
                text = json.dumps({**expected, "initial_capital": expected["capital"],
                                   "buy_strategy": expected["buyDsl"], "sell_strategy": expected["sellDsl"],
                                   "stop_loss_type": expected["stopLossType"]})
            return AIMessage(content=text, usage_metadata={"input_tokens": 1, "output_tokens": 1, "total_tokens": 2})
        def bind_tools(self, tools):
            return self

    with patch.object(llm_factory, "get_llm", lambda temperature=0, model=None: FakeLLM()):
        for config in "ABC":
            record = trial({"id": case["id"], "prompt": case["prompt"]}, config, 1, 5)
            row = score_record(record, case, fixed)
            print(config, record["status"], record.get("error"), row["exact_strategy"], row["score_error"])
            assert record["status"] == "ok", record
            assert row["exact_strategy"] and row["exact_signals"] and row["paper_decisions_match"], row
    print("MOCK SMOKE ONLY — no live model calls or research results")


if __name__ == "__main__":
    main()
