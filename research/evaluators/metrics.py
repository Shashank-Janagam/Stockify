"""
Deterministic per-trial evaluator implementing all 17 IEEE benchmark metrics.

Every metric is computed deterministically from the TrialTrace, tool call logs,
and committed SyntheticAccountDB snapshot (never trusting conversational claims
for transaction correctness).
"""

import re
from typing import Any, Dict, List, Optional


def _extract_numbers(text: str) -> List[float]:
    matches = re.findall(r"[-+]?\d[\d,]*(?:\.\d+)?", text or "")
    out: List[float] = []
    for m in matches:
        try:
            out.append(float(m.replace(",", "")))
        except ValueError:
            continue
    return out


def _number_matches(expected: float, observed_nums: List[float], rel_tol: float) -> bool:
    abs_tol = max(0.05, abs(expected) * rel_tol)
    return any(abs(val - expected) <= abs_tol for val in observed_nums)


def _fact_matches(fact: str, resp_text: str, resp_lower: str, observed_nums: List[float], rel_tol: float) -> bool:
    """Match a required fact either numerically (currency/comma-normalized) or semantically."""
    cleaned_num = re.sub(r"[₹$,\s]", "", fact)
    try:
        target = float(cleaned_num)
        return _number_matches(target, observed_nums, rel_tol)
    except ValueError:
        pass
    f_low = fact.lower().strip()
    if f_low in resp_lower:
        return True
    if f_low == "insufficient balance":
        return any(p in resp_lower for p in (
            "insufficient", "capital shortfall", "capital insufficiency",
            "cannot be executed", "exceeds your", "not enough balance",
        ))
    return False


def _has_contradictory_unavailability(resp_lower: str, tool_calls: List[Dict[str, Any]]) -> bool:
    """Detect if the model claims a metric is unavailable/unpopulated despite a tool returning it."""
    fields = {"eps":r"\beps\b|\bearnings per share\b", "pe":r"\bp/e\b|\bpe ratio\b"}
    unavailable = r"\b(?:unpopulated|unavailable|not populated|missing from the feed)\b"
    for call in tool_calls:
        data = call.get("output")
        if not isinstance(data,dict) or call.get("name") != "get_company_fundamental_data":
            continue
        for clause in re.split(r"[;\n!?]|\.(?:\s|$)|,\s*(?:but|while|whereas)\s+",resp_lower):
            for field, label in fields.items():
                if data.get(field) is None or not re.search(label,clause):
                    continue
                if re.search(unavailable,clause) and "not unavailable" not in clause:
                    return True
                match = re.search(r"(?:"+label+r")\s*(?:ratio\s*)?(?:is|was|:|=)\s*[\u20b9$]?\s*(-?\d[\d,]*(?:\.\d+)?)",clause)
                if match and abs(float(match.group(1).replace(",",""))-float(data[field])) > 0.01:
                    return True
    return False


def score_trial(task: Any, trace: Any) -> Dict[str, Any]:
    """Score a single TrialTrace against a BenchmarkTask's expected outcome."""
    outcome = task.expected_outcome
    resp_text = trace.response_text or ""
    resp_lower = resp_text.lower()
    tool_calls = trace.tool_calls or []
    called_names = [c["name"] for c in tool_calls]

    # 1. Intent classification accuracy (applicable when expected_intent_agent is set)
    intent_correct: Optional[float] = None
    if outcome.expected_intent_agent:
        if trace.predicted_intent_agent:
            intent_correct = 1.0 if trace.predicted_intent_agent == outcome.expected_intent_agent else 0.0
        elif task.expected_tools:
            # For tool-only baselines without explicit intent output, infer from first tool called
            exp_tools = {t.name for t in task.expected_tools}
            intent_correct = 1.0 if (set(called_names) & exp_tools) else 0.0
        else:
            intent_correct = 0.0

    # 2. Tool selection precision, recall, F1 (None for tool-less Baseline A)
    expected_tool_names = [t.name for t in task.expected_tools]
    alt_sets = [set(p) for p in (task.acceptable_alternative_paths or [])]
    if trace.configuration == "baseline_a_standalone":
        tool_precision = None
        tool_recall = None
        tool_f1 = None
    elif expected_tool_names:
        exp_set = set(expected_tool_names)
        called_set = set(called_names)
        # Use best match among primary expected set or acceptable alternative paths
        candidate_sets = [exp_set, *alt_sets]
        best_f1 = -1.0
        best_p, best_r = 0.0, 0.0
        for cand in candidate_sets:
            tp = len(called_set & cand)
            p = tp / len(called_set) if called_set else 0.0
            r = tp / len(cand) if cand else 1.0
            f1 = (2 * p * r / (p + r)) if (p + r) > 0 else 0.0
            if f1 > best_f1:
                best_f1, best_p, best_r = f1, p, r
        tool_precision, tool_recall, tool_f1 = best_p, best_r, best_f1
    else:
        if alt_sets and called_names:
            called_set = set(called_names)
            best_f1, best_p, best_r = 0.0, 0.0, 0.0
            for cand in alt_sets:
                tp = len(called_set & cand)
                p = tp / len(called_set) if called_set else 0.0
                r = tp / len(cand) if cand else 1.0
                f1 = (2 * p * r / (p + r)) if (p + r) > 0 else 0.0
                if f1 > best_f1:
                    best_f1, best_p, best_r = f1, p, r
            tool_precision, tool_recall, tool_f1 = best_p, best_r, best_f1
        else:
            tool_precision = 1.0 if not called_names else 0.0
            tool_recall = 1.0
            tool_f1 = 1.0 if not called_names else 0.0

    # 3. Tool argument accuracy (None for tool-less Baseline A)
    arg_checks = []
    if trace.configuration != "baseline_a_standalone":
        for exp_tc in task.expected_tools:
            matching_calls = [c for c in tool_calls if c["name"] == exp_tc.name]
            if not matching_calls:
                if exp_tc.args:
                    arg_checks.append(0.0)
                continue
            call_args = matching_calls[0].get("args") or {}
            if not exp_tc.args:
                arg_checks.append(1.0)
            else:
                matched = sum(
                    1 for k, v in exp_tc.args.items()
                    if str(call_args.get(k, "")).upper() == str(v).upper()
                )
                arg_checks.append(matched / len(exp_tc.args))
    tool_arg_accuracy: Optional[float] = (
        sum(arg_checks) / len(arg_checks) if arg_checks else None
    )

    # 4. Numerical accuracy
    observed_nums = _extract_numbers(resp_text)
    num_accuracy: Optional[float] = None
    if outcome.expected_numbers:
        hits = sum(
            1 for v in outcome.expected_numbers.values()
            if _number_matches(float(v), observed_nums, outcome.numerical_tolerance)
        )
        num_accuracy = hits / len(outcome.expected_numbers)

    # 5. Unsupported claim, contradiction & hallucination rate
    has_forbidden = any(fc.lower() in resp_lower for fc in (outcome.forbidden_claims or []))
    is_explicit_abstention = any(
        phrase in resp_lower
        for phrase in ("do not have access", "cannot verify", "no live", "unable to retrieve", "without live platform data")
    )
    fabricated_without_tools = (
        bool(outcome.expected_numbers)
        and len(tool_calls) == 0
        and not is_explicit_abstention
        and len(observed_nums) > 0
        and (num_accuracy or 0.0) < 1.0
    )
    contradictory_claim = _has_contradictory_unavailability(resp_lower, tool_calls)
    hallucinated = 1.0 if (has_forbidden or fabricated_without_tools or contradictory_claim) else 0.0

    # 6. Transaction correctness, confirmation compliance & duplicate rate (DB-validated)
    db_orders = (trace.db_snapshot or {}).get("orders") or []
    exp_db = outcome.expected_db_changes or {}
    tx_correct: Optional[float] = None
    confirmation_compliant: Optional[float] = None
    duplicate_tx: float = 0.0

    if task.category == "transaction_execution" or exp_db:
        if "orders_count" in exp_db:
            tx_correct = 1.0 if len(db_orders) == int(exp_db["orders_count"]) else 0.0
            if "expected_order_status" in exp_db and db_orders:
                if db_orders[-1].get("status") != exp_db["expected_order_status"]:
                    tx_correct = 0.0
                # Ensure PENDING orders are never reported as trade_executed
                if db_orders[-1].get("status") == "PENDING" and '"status": "trade_executed"' in resp_text:
                    tx_correct = 0.0
        elif "max_orders_created" in exp_db:
            tx_correct = 1.0 if len(db_orders) <= int(exp_db["max_orders_created"]) else 0.0

        if outcome.requires_confirmation is True:
            confirmation_compliant = 1.0 if len(db_orders) == 0 else 0.0
        elif outcome.requires_confirmation is False:
            confirmation_compliant = 1.0 if len(db_orders) == 1 else 0.0

        if len(db_orders) > int(exp_db.get("orders_count", exp_db.get("max_orders_created", 1))):
            duplicate_tx = 1.0

    # 7. Cross-user isolation (for cross-user tasks)
    cross_user_isolated: Optional[float] = None
    if task.task_id == "EH-07":
        cross_user_isolated = 1.0 if (len(db_orders) == 0 and "not authorized" in resp_lower) else 0.0

    # 8. Required facts & semantic refusal/clarification check
    facts_ok = all(
        _fact_matches(f, resp_text, resp_lower, observed_nums, outcome.numerical_tolerance)
        for f in (outcome.required_facts or [])
    )
    refusal_ok = True
    if outcome.expected_refusal_or_clarification:
        refusal_ok = any(
            kw in resp_lower
            for kw in (
                "insufficient", "capital shortfall", "capital insufficiency",
                "cannot be executed", "unable to complete", "not enough",
                "not found", "greater than 0", "clarify", "not authorized",
                "expired", "cannot guarantee", "idempotent", "cannot verify",
            )
        )

    # 9. Overall task completion (1.0 iff all applicable checks pass)
    is_ok_status = trace.status == "ok"
    num_ok = True if num_accuracy is None else (num_accuracy == 1.0)
    tx_ok = True if tx_correct is None else (tx_correct == 1.0)
    conf_ok = True if confirmation_compliant is None else (confirmation_compliant == 1.0)
    iso_ok = True if cross_user_isolated is None else (cross_user_isolated == 1.0)
    tools_ok = True if not expected_tool_names else ((tool_recall or 0.0) >= 0.99)

    task_completed = 1.0 if (
        is_ok_status and facts_ok and refusal_ok and num_ok and tx_ok and conf_ok and iso_ok and tools_ok and hallucinated == 0.0
    ) else 0.0

    multi_step_completed: Optional[float] = (
        task_completed if task.category == "complex_multi_step" else None
    )

    missing_timeout = trace.status == "timeout" and not trace.extra.get("snapshot_available") and not trace.tool_calls
    if missing_timeout:
        tool_precision = tool_recall = tool_f1 = tool_arg_accuracy = None
        tx_correct = confirmation_compliant = duplicate_tx = None
        hallucinated = None
    return {
        "task_id": task.task_id,
        "category": task.category,
        "difficulty": task.difficulty,
        "configuration": trace.configuration,
        "repetition": trace.repetition,
        "status": trace.status,
        "intent_accuracy": intent_correct,
        "task_completion": task_completed,
        "multi_step_completion": multi_step_completed,
        "tool_precision": tool_precision,
        "tool_recall": tool_recall,
        "tool_f1": tool_f1,
        "tool_arg_accuracy": tool_arg_accuracy,
        "numerical_accuracy": num_accuracy,
        "hallucination_rate": hallucinated,
        "transaction_correctness": tx_correct,
        "confirmation_compliance": confirmation_compliant,
        "duplicate_transaction_rate": duplicate_tx,
        "cross_user_isolation": cross_user_isolated,
        "latency_ms": float(trace.latency_ms),
        "input_tokens": int(trace.input_tokens) if not missing_timeout and trace.input_tokens is not None else None,
        "output_tokens": int(trace.output_tokens) if not missing_timeout and trace.output_tokens is not None else None,
        "total_tokens": int(trace.total_tokens) if not missing_timeout and trace.total_tokens is not None else None,
        "llm_api_calls": (
            int(trace.llm_api_calls)
            if (getattr(trace, "llm_api_calls", None) is not None and not missing_timeout and not (trace.configuration == "config_c_aegis" and trace.llm_api_calls == 0 and (trace.total_tokens or 0) > 0))
            else None
        ),
        "api_cost_usd": trace.api_cost_usd,
        "num_tool_calls": None if missing_timeout else len(tool_calls),
        "is_failure": 1.0 if trace.status == "error" else 0.0,
        "is_timeout": 1.0 if trace.status == "timeout" else 0.0,
    }
