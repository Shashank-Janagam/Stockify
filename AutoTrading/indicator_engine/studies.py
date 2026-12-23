"""Run the bundled stock chart library in a thread-local JS context with data-only inputs."""
import json
import threading
from pathlib import Path

import pandas as pd
import quickjs

_source = Path(__file__).with_name("stockStudies.bundle.js").read_text(encoding="utf8")
_local = threading.local()


def runtime():
    if not hasattr(_local, "ctx"):
        ctx = quickjs.Context()
        ctx.set_memory_limit(96 * 1024 * 1024)
        ctx.set_time_limit(2)
        ctx.eval(_source)
        _local.ctx = ctx
    return _local.ctx


_spec = json.loads(runtime().get("spec"))
# Preserve native calculations and parameter conventions for existing saved strategies.
STUDIES = {k.upper(): v for k, v in _spec["catalog"].items()
           if k not in {"macd", "bbands", "sma", "ema", "rsi"}}


def validate(name, params):
    key = name.lower()
    _, defaults = STUDIES[name]
    outputs = _spec["components"].get(key)
    options = {**defaults, **params}
    if outputs and options.pop("column", None) not in outputs:
        raise ValueError(f"Select a {name} output from {outputs}")
    if options.keys() != defaults.keys() or not runtime().get("validate")(key, json.dumps(options, allow_nan=False)):
        raise ValueError(f"Invalid {name} parameters")
    return options


def calculate(name, frame, params):
    fields, _ = STUDIES[name]
    options = validate(name, params)
    components = _spec["components"].get(name.lower())
    index = components.index(params["column"]) if components else 0
    if not set(fields).issubset(frame.columns):
        raise ValueError(f"{name} requires {fields}")
    inputs = frame[fields].astype(float)
    result = pd.Series(float("nan"), index=frame.index, dtype=float)
    # Never bridge missing live input with a synthetic zero-volume candle.
    missing = inputs.isna().any(axis=1).to_numpy().nonzero()[0]
    start = int(missing[-1] + 1) if len(missing) else 0
    if start == len(frame):
        return result
    data = [inputs[field].iloc[start:].tolist() for field in fields]
    plots = runtime().get("study")(name.lower(), json.dumps(options), json.dumps(data, allow_nan=False))
    for component, values in json.loads(plots):
        if component == index:
            result.iloc[[start + point["x"] for point in values]] = [point["y"] for point in values]
    return result
