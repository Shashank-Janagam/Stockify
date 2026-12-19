"""
Common trace schema, cost estimation, and base interface for all three
experimental configurations.
"""

import threading
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional

try:
    from langchain_core.callbacks import BaseCallbackHandler
except Exception:
    BaseCallbackHandler = object  # type: ignore[misc,assignment]


class TokenUsageCallbackHandler(BaseCallbackHandler):  # type: ignore[valid-type]
    """Thread-safe accumulator for actual LLM calls and token usage across all nodes."""

    def __init__(self) -> None:
        super().__init__()
        self._lock = threading.Lock()
        self.input_tokens = 0
        self.output_tokens = 0
        self.llm_calls = 0

    def on_llm_end(self, response: Any, **kwargs: Any) -> None:
        with self._lock:
            self.llm_calls += 1
            llm_out = getattr(response, "llm_output", None) or {}
            usage = llm_out.get("token_usage") or llm_out.get("usage_metadata") or {}
            if usage:
                self.input_tokens += int(usage.get("prompt_tokens") or usage.get("input_tokens") or 0)
                self.output_tokens += int(usage.get("completion_tokens") or usage.get("output_tokens") or 0)
                return
            for gen_list in getattr(response, "generations", []) or []:
                for gen in gen_list:
                    msg = getattr(gen, "message", None)
                    meta = getattr(msg, "usage_metadata", None) or {}
                    if meta:
                        self.input_tokens += int(meta.get("input_tokens") or 0)
                        self.output_tokens += int(meta.get("output_tokens") or 0)

# Verified reference pricing (USD per 1M tokens) when known; None if unverified.
MODEL_PRICING_PER_1M: Dict[str, Dict[str, float]] = {
    "gemini-2.5-flash": {"input": 0.15, "output": 0.60},
    "gemini-2.5-flash-lite": {"input": 0.075, "output": 0.30},
    "gemini-3.5-flash-lite": {"input": 0.30, "output": 2.50},
}


def extract_message_text(content: Any) -> str:
    """Extract clean text from LangChain AIMessage.content (str or Gemini block list)."""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = []
        for item in content:
            if isinstance(item, dict) and item.get("type") == "text":
                parts.append(str(item.get("text", "")))
            elif isinstance(item, str):
                parts.append(item)
        return "\n".join(p for p in parts if p)
    return str(content or "")


def estimate_cost_usd(model: str, input_tokens: int, output_tokens: int) -> Optional[float]:
    pricing = MODEL_PRICING_PER_1M.get(str(model or "").strip().lower())
    if not pricing:
        return None
    return round(
        (input_tokens / 1_000_000.0) * pricing["input"]
        + (output_tokens / 1_000_000.0) * pricing["output"],
        8,
    )


@dataclass
class TrialTrace:
    task_id: str
    category: str
    difficulty: str
    configuration: str
    repetition: int
    seed: int
    model: str
    status: str  # "ok" | "timeout" | "error"
    latency_ms: float
    trial_uid: str = ""
    response_text: str = ""
    predicted_intent_agent: Optional[str] = None
    tool_calls: List[Dict[str, Any]] = field(default_factory=list)
    input_tokens: Optional[int] = None
    output_tokens: Optional[int] = None
    total_tokens: Optional[int] = None
    llm_api_calls: Optional[int] = None
    api_cost_usd: Optional[float] = None
    db_snapshot: Dict[str, Any] = field(default_factory=dict)
    error_message: Optional[str] = None
    extra: Dict[str, Any] = field(default_factory=dict)


class BaseConfiguration:
    name: str = "base"

    def run_trial(
        self,
        *,
        task: Any,
        db: Any,
        tool_suite: Any,
        repetition: int,
        model: str,
        temperature: float,
        seed: int,
        timeout_seconds: float,
        use_mock_llm: bool,
        trial_context: Optional[Dict[str, Any]] = None,
    ) -> TrialTrace:
        raise NotImplementedError
