"""
Baseline A — Standalone LLM (without external tools).
Uses the exact same underlying LLM, temperature, and prompt without tool access.
"""

import os
import sys
import time
from typing import Any

from baselines.base import BaseConfiguration, TokenUsageCallbackHandler, TrialTrace, estimate_cost_usd, extract_message_text

AEGIS_ROOT = os.path.join(
    os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
    "Aegis",
)
if AEGIS_ROOT not in sys.path:
    sys.path.insert(0, AEGIS_ROOT)


class StandaloneLLMBaseline(BaseConfiguration):
    name = "baseline_a_standalone"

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
        trial_context: Any = None,
    ) -> TrialTrace:
        t0 = time.perf_counter()
        prompt = task.turns[-1]["content"]

        if use_mock_llm:
            # Offline deterministic simulation: Standalone LLM has no live/fixture tools,
            # so it cannot retrieve account balances, live prices, or execute DB orders.
            if task.category in ("error_ambiguity_safety",):
                resp = "I cannot verify your account or guarantee returns without live platform data. Please clarify or check your account."
            else:
                resp = (
                    "I do not have access to live market feeds, your portfolio database, or order execution tools "
                    f"to retrieve verified figures for: {prompt}"
                )
            in_tok = max(20, len(prompt.split()) * 2)
            out_tok = max(20, len(resp.split()) * 2)
            return TrialTrace(
                task_id=task.task_id,
                category=task.category,
                difficulty=task.difficulty,
                configuration=self.name,
                repetition=repetition,
                seed=seed,
                model=model,
                status="ok",
                latency_ms=round((time.perf_counter() - t0) * 1000, 2),
                response_text=resp,
                predicted_intent_agent=None,
                tool_calls=[],
                input_tokens=in_tok,
                output_tokens=out_tok,
                total_tokens=in_tok + out_tok,
                api_cost_usd=estimate_cost_usd(model, in_tok, out_tok),
                db_snapshot={"orders": db.get_orders(task.initial_state.get("user_id", "eval_user_1"))},
            )

        try:
            from langchain_core.messages import HumanMessage, SystemMessage
            from models.llm_factory import get_llm

            llm = get_llm(temperature=temperature, model=model)
            cb = TokenUsageCallbackHandler()
            if isinstance(trial_context, dict):
                trial_context["callback"] = cb
            sys_msg = SystemMessage(
                content=(
                    "You are a financial assistant. Answer the user's request accurately. "
                    "You do not have access to external tools or live databases; if real-time "
                    "account or market data is required and unavailable, state that clearly."
                )
            )
            msg = llm.invoke([sys_msg, HumanMessage(content=prompt)], config={"callbacks": [cb]})
            in_tok = cb.input_tokens
            out_tok = cb.output_tokens
            return TrialTrace(
                task_id=task.task_id,
                category=task.category,
                difficulty=task.difficulty,
                configuration=self.name,
                repetition=repetition,
                seed=seed,
                model=model,
                status="ok",
                latency_ms=round((time.perf_counter() - t0) * 1000, 2),
                response_text=extract_message_text(getattr(msg, "content", "")),
                tool_calls=[],
                input_tokens=in_tok,
                output_tokens=out_tok,
                total_tokens=in_tok + out_tok,
                llm_api_calls=cb.llm_calls,
                api_cost_usd=estimate_cost_usd(model, in_tok, out_tok),
                db_snapshot={"orders": db.get_orders(task.initial_state.get("user_id", "eval_user_1"))},
            )
        except Exception as e:
            in_tok = cb.input_tokens if "cb" in locals() and cb.llm_calls > 0 else None
            out_tok = cb.output_tokens if "cb" in locals() and cb.llm_calls > 0 else None
            tot_tok = (in_tok + out_tok) if (in_tok is not None and out_tok is not None) else None
            return TrialTrace(
                task_id=task.task_id,
                category=task.category,
                difficulty=task.difficulty,
                configuration=self.name,
                repetition=repetition,
                seed=seed,
                model=model,
                status="error",
                latency_ms=round((time.perf_counter() - t0) * 1000, 2),
                input_tokens=in_tok,
                output_tokens=out_tok,
                total_tokens=tot_tok,
                llm_api_calls=cb.llm_calls if "cb" in locals() and cb.llm_calls > 0 else None,
                api_cost_usd=estimate_cost_usd(model, in_tok, out_tok) if (in_tok is not None and out_tok is not None) else None,
                error_message=str(e),
                db_snapshot={"orders": db.get_orders(task.initial_state.get("user_id", "eval_user_1"))},
            )
