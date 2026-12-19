import pandas as pd

def calculate_rsi(close: pd.Series, period: int = 14) -> pd.Series:
    """
    Calculate Relative Strength Index (RSI).
    """
    delta = close.diff()
    gain = delta.clip(lower=0)
    loss = -delta.clip(upper=0)

    # Arithmetic seed followed by Wilder recursion. Warm-up bars have no signal.
    if type(period) is not int or period <= 0:
        raise ValueError("RSI period must be positive")
    rsi = pd.Series(float("nan"), index=close.index)
    if len(close) <= period:
        return rsi
    initial_gain = gain.iloc[1:period+1].mean()
    initial_loss = loss.iloc[1:period+1].mean()
    gain.iloc[:period] = float("nan")
    loss.iloc[:period] = float("nan")
    gain.iloc[period] = initial_gain
    loss.iloc[period] = initial_loss
    avg_gain = gain.ewm(alpha=1/period, adjust=False).mean()
    avg_loss = loss.ewm(alpha=1/period, adjust=False).mean()
    rsi = 100 - 100 / (1 + avg_gain / avg_loss)
    return rsi
