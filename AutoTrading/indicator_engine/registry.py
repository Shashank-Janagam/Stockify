from .studies import STUDIES, calculate as calculate_study, validate as validate_study
from typing import Callable, Dict, Any
import pandas as pd
from .indicators import (
    calculate_sma,
    calculate_ema,
    calculate_rsi,
    calculate_macd,
    calculate_bollinger_bands,
    calculate_obi
)

class IndicatorRegistry:
    def __init__(self):
        self._registry: Dict[str, Callable] = {}
        self._register_defaults()

    def _register_defaults(self):
        self.register("SMA", calculate_sma)
        self.register("EMA", calculate_ema)
        self.register("RSI", calculate_rsi)
        self.register("MACD", calculate_macd)
        self.register("BOLLINGER", calculate_bollinger_bands)
        self.register("OBI", calculate_obi)
        self.register("CLOSE", lambda close, **kwargs: close)

    def register(self, name: str, func: Callable):
        self._registry[name.upper()] = func

    def get_indicator(self, name: str) -> Callable:
        name_upper = name.upper()
        if name_upper in STUDIES:
            return lambda data, **params: calculate_study(name_upper, data, params)
        if name_upper not in self._registry:
            raise ValueError(f"Indicator '{name}' not found in registry.")
        return self._registry[name_upper]

    def validate(self, name, params, require_column=True):
        if name.upper() in STUDIES:
            return validate_study(name.upper(), params)
        import inspect
        func = self.get_indicator(name)
        signature = inspect.signature(func)
        allowed = set(signature.parameters) - {"close", "bid_volume", "ask_volume"}
        columns = {"MACD":{"macd","macd_signal","signal","macd_hist"},
                   "BOLLINGER":{"upper","mid","middle","lower","upper_band","middle_band","lower_band"}}
        if name.upper() in columns:
            if (require_column or "column" in params) and params.get("column") not in columns[name.upper()]:
                raise ValueError("Select an explicit indicator output column")
            allowed.add("column")
        if set(params) - allowed:
            raise ValueError("Unknown indicator parameters")
        for key, value in params.items():
            if key in ("period","fast","slow","signal") and (type(value) is not int or value <= 0):
                raise ValueError("Indicator periods must be positive integers")
        if name.upper() == "MACD" and params.get("fast",12) >= params.get("slow",26):
            raise ValueError("MACD fast period must be below slow period")
        if "std_dev" in params and (not isinstance(params["std_dev"],(int,float)) or
                                    not __import__("math").isfinite(params["std_dev"]) or params["std_dev"] <= 0):
            raise ValueError("Invalid standard deviation")

    def calculate(self, name: str, data: pd.DataFrame, params: Dict[str, Any]) -> Any:
        if name.upper() in STUDIES:
            return calculate_study(name.upper(), data, params)
        self.validate(name, params, require_column=False)
        func = self.get_indicator(name)
        # For simplicity, assuming data contains the necessary columns based on the indicator
        # like 'close', 'bid_volume', 'ask_volume'
        
        # We need to map DataFrame columns to function arguments if necessary, 
        # or just pass data series based on standard names.
        kwargs = {}
        if name.upper() == 'OBI':
            if 'bid_volume' not in data or 'ask_volume' not in data:
                raise KeyError("Actual bid_volume and ask_volume are required for OBI; OHLCV is insufficient")
            else:
                kwargs['bid_volume'] = data['bid_volume']
                kwargs['ask_volume'] = data['ask_volume']
        else:
            if 'close' not in data.columns:
                raise KeyError("Column 'close' is required for this indicator")
            kwargs['close'] = data['close']
        
        clean_params = {k: v for k, v in params.items() if k != 'column'}
        
        import inspect
        sig = inspect.signature(func)
        valid_params = set(sig.parameters.keys())
        has_kwargs = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values())
        
        final_kwargs = {}
        for k, v in kwargs.items():
            if k in valid_params or has_kwargs:
                final_kwargs[k] = v
        
        for k, v in clean_params.items():
            if k in valid_params or has_kwargs:
                final_kwargs[k] = v
                
        return func(**final_kwargs)

# Global registry instance
registry = IndicatorRegistry()
