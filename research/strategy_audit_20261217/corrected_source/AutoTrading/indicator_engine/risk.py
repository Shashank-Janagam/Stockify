"""Canonical internal stop-loss fraction. External units are field-specific."""
import math

def parse_stop_loss(config):
    kind = str(config.get("stop_loss_type") or config.get("stopLossType") or "none").lower()
    nested = config.get("stopLoss") or config.get("stop_loss")
    if isinstance(nested, dict):
        kind = str(nested.get("type", "none")).lower()
        fraction = float(nested.get("value", 0)) / 100
    else:
        fractional = config.get("stop_loss_pct")
        points = config.get("stopLossPct")
        if fractional is not None and points is not None and not math.isclose(float(fractional), float(points)/100):
            raise ValueError("Conflicting stop loss units")
        fraction = float(fractional) if fractional is not None else float(points or 0)/100
    kind = {"trailing_pct":"trailing", "fixed_pct":"fixed", "off":"none", "disabled":"none"}.get(kind,kind)
    if kind not in ("none","fixed","trailing") or not math.isfinite(fraction) or not 0 <= fraction <= 1:
        raise ValueError("Invalid stop loss")
    if kind != "none" and fraction <= 0:
        raise ValueError("Enabled stop loss must be positive")
    return (0.0 if kind == "none" else fraction), kind
