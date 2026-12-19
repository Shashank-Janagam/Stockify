"""Process-isolated benchmark deadline; no provider calls are made by this module itself."""
import multiprocessing as mp
import threading
import time
from typing import Any
from baselines.base import TrialTrace, estimate_cost_usd

def await_worker(target, args, deadline_seconds):
    """Terminate an overdue worker; retain last delivered progress (not billing proof)."""
    ctx = mp.get_context("spawn")
    recv, send = ctx.Pipe(duplex=False)
    worker = ctx.Process(target=target, args=(send, *args), daemon=True)
    start = time.monotonic()
    worker.start()
    send.close()
    latest = {}
    try:
        while True:
            left = deadline_seconds - (time.monotonic() - start)
            if left <= 0:
                return "timeout", latest
            if recv.poll(min(left, 0.05)):
                try:
                    kind, data = recv.recv()
                except EOFError:
                    return "error", latest
                if kind == "progress":
                    latest = data
                elif kind == "result":
                    return "ok", data
                elif kind == "error":
                    return "error", {**latest, "worker_error": data}
            elif not worker.is_alive():
                if not recv.poll():
                    return "error", latest
    finally:
        if worker.is_alive():
            worker.terminate()
        worker.join(2)
        if worker.is_alive():
            worker.kill()
            worker.join(2)
        recv.close()

def _trial_worker(send, cfg_name, task, rep, model, temperature, seed, timeout, mock):
    import os
    if not mock and os.environ.get("PAPERBULL_GUARD40")=="1":
        os.environ["PILOT_TRIAL_ID"]=f"{cfg_name}::{task.task_id}::rep{rep}"
        if os.environ.get("PAPERBULL_MAIN")=="1":
            from runners.guard_main import install
        elif os.environ.get("PAPERBULL_BALANCED")=="1":
            from runners.guard_balanced import install
        elif os.environ.get("PAPERBULL_FREE_RETRY")=="1":
            from runners.guard_free_retry import install
        else:
            from runners.guard40 import install
        install()
    from baselines.adaptive import AdaptiveConfiguration
    from baselines.aegis_runner import AegisConfiguration
    from baselines.single_agent_llm import SingleAgentLLMBaseline
    from baselines.standalone_llm import StandaloneLLMBaseline
    from fixtures.synthetic_db import SyntheticAccountDB
    from fixtures.tool_registry import SyntheticToolSuite
    runners = {x.name:x() for x in (AdaptiveConfiguration, AegisConfiguration, SingleAgentLLMBaseline, StandaloneLLMBaseline)}
    db = SyntheticAccountDB(":memory:")
    db.seed_state(task.initial_state)
    uid = task.initial_state.get("user_id", "eval_user_1")
    suite = SyntheticToolSuite(db=db, user_id=uid, execute_immediately=False)
    context = {}
    lock = threading.Lock()
    stop = threading.Event()
    def send_event(kind, value):
        with lock:
            send.send((kind, value))
    def snapshot():
        cb = context.get("callback")
        if cb is not None:
            with cb._lock:
                count, a, b = cb.llm_calls, cb.input_tokens, cb.output_tokens
        else:
            count, a, b = None, None, None
        if not count:
            a = b = None
        return {"tool_calls":list(suite.recorder.calls),
                "llm_api_calls":count, "input_tokens":a, "output_tokens":b,
                "db_snapshot":{"orders":db.get_orders(uid),"balance":db.get_balance(uid)}}
    def monitor():
        while not stop.is_set():
            try:
                send_event("progress", snapshot())
            except (OSError, EOFError, BrokenPipeError):
                return
            stop.wait(0.2)
    observer = threading.Thread(target=monitor, daemon=True)
    observer.start()
    try:
        trace = runners[cfg_name].run_trial(task=task, db=db, tool_suite=suite,
            repetition=rep, model=model, temperature=temperature, seed=seed,
            timeout_seconds=timeout, use_mock_llm=mock, trial_context=context)
        stop.set()
        observer.join(1)
        send_event("result", trace)
    except Exception as exc:
        stop.set()
        observer.join(1)
        send_event("progress", snapshot())
        send_event("error", type(exc).__name__ + ": " + str(exc))
    finally:
        stop.set()
        db.close()
        send.close()

def run_isolated_trial(cfg_name, task, rep, model, temperature, seed, timeout, mock, uid):
    start = time.monotonic()
    status, data = await_worker(_trial_worker,
        (cfg_name, task, rep, model, temperature, seed, timeout, mock), timeout)
    if status == "ok":
        data.trial_uid = uid
        return data
    a,b = data.get("input_tokens"),data.get("output_tokens")
    return TrialTrace(task_id=task.task_id, category=task.category, difficulty=task.difficulty,
        configuration=cfg_name, repetition=rep, seed=seed, model=model, status=status,
        latency_ms=round((time.monotonic()-start)*1000,2), trial_uid=uid,
        tool_calls=data.get("tool_calls",[]), db_snapshot=data.get("db_snapshot",{}),
        input_tokens=a, output_tokens=b, total_tokens=a+b if a is not None and b is not None else None,
        llm_api_calls=data.get("llm_api_calls"),
        api_cost_usd=estimate_cost_usd(model,a,b) if a is not None and b is not None else None,
        error_message=data.get("worker_error", "Worker deadline exceeded; worker terminated" if status=="timeout" else "Worker exited without result"),
        extra={"partial_measurements":True,"inflight_provider_usage_unknown":True,
               "snapshot_available": "db_snapshot" in data})
