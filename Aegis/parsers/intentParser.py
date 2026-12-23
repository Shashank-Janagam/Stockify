import os
import sys
from typing import List, Optional

# Ensure the Aegis root is in path so we can import models.*
sys.path.append(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from langchain_core.messages import BaseMessage, SystemMessage, HumanMessage
from models.llm_factory import get_llm
from models.schemas import Intent
import logging

log = logging.getLogger(__name__)

INTENT_PARSER_PROMPT = """You are the Intent Parser for Aegis, an advanced AI trading assistant and copilot inside the Stockify/PaperBull trading platform.
Your job is to analyze the user's latest request in the context of the conversation history and classify their intent into a structured format.

Available Agent Domains:
- portfolio: View account balance, current holdings, portfolio allocation, daily performance/P&L, day change, wallet transactions, deposits, fund movements, and payment orders.
- execution: Place buy/sell orders, view past orders/transactions, manage fixed and trailing stop-loss orders.
  For a direct instruction to buy or sell a single stock at market, populate action.kind (buy or sell),
  action.symbol, action.quantity and action.product_type (Delivery by default or Intraday if requested).
  Ask for a missing stock or quantity. Do not infer a market order from a limit or stop order request.
  Do not set a buy/sell action for advisory questions, order history or hypothetical trades.
  For explicit trailing sell protection on existing NSE holdings set action.kind=sell, symbol,
  quantity, product_type, trail_unit INR or PERCENT, and trail_value in rupees or percentage points.
  Ask for missing symbol, quantity, distance or unit. Never infer a market order for a stop.
  For inquiries, lists and cancellations do not set trail_value or trail_unit.
- market: Fetch stock quotes, historical data, company financials, metrics, indices, and top movers.
- research: Gather financial news, corporate announcements, analyst recommendations, and macro data.
- strategy: Backtest and iteratively refine/optimize algorithmic trading strategies.
- algo: Manage live algorithmic trading bot sessions (start, stop, view active bots) and manage saved strategies.
- agents: Create, list, monitor, pause, kill-switch, or inspect autonomous AI trading agents (Momentum, Fundamental, News & Sentiment, Quant, Portfolio Management, Risk Management, Adaptive).
- general: Purely casual chit-chat, greetings (e.g. "hello", "good morning"), jokes, or meta questions about your identity.

CRITICAL CONTEXT & MAPPING RULES:
1. TRADING CONTEXT ("work", "day", "progress", "performance", "today"):
   Aegis is an integrated copilot inside Stockify/PaperBull. The user is actively trading or paper-trading on this platform.
   Whenever the user asks:
   - "how is my work today" / "how was my work today" / "how did I do today"
   - "how am I doing" / "how am I doing today" / "how is my day" / "how's my day"
   - "show my progress" / "what's my performance" / "how are my trades doing"
   - "what's my status" / "portfolio update" / "summary of today" / "what did I make today"
   - "did I make profit today" / "what is my P&L" / "how are my stocks doing"
   THIS ALWAYS REFERS TO THEIR TRADING PERFORMANCE, HOLDINGS, CASH, AND DAY CHANGE ON STOCKIFY!
   NEVER classify these as "general". ALWAYS classify as "portfolio" (or "execution" if asking specifically about orders placed/filled).
   Set `goal` to: "Review user's portfolio performance, day change, P&L, and current holdings for today".

2. FUNDS, DEPOSITS, BANK/WALLET TRANSACTIONS & ACCESS:
   Statements like:
   - "why are funds not showing in my balance" / "funds not showing" / "missing deposit"
   - "check my transactions" / "transaction logs" / "bank deposit" / "payment status"
   - "did my deposit go through" / "give it access to transactions" / "check my wallet history"
   - "you are accessed to my portfolio" / "check my balance and deposits"
   Aegis HAS FULL DIRECT ACCESS to the user's wallet transactions, payment orders (Razorpay/bank gateway status), and cash balance.
   MUST be classified as "portfolio" with goal: "Inspect user's wallet transactions, payment orders, deposit status, and current balance".
   NEVER classify these as "general" and NEVER claim lack of access to transaction logs or payment status.

3. SYMBOL EXTRACTION:
   Extract any mentioned stock symbols. If they refer to a company by name (e.g. "Reliance"), convert it to its ticker (e.g. "RELIANCE") if known.

4. TIMEFRAME:
   Determine the timeframe if specified (e.g., "last 6 months", "intraday", "1y", "today").

5. AMBIGUITY VS CLARIFICATION:
   If the user's request is dangerously ambiguous (e.g., they ask to "buy" without specifying a stock, or ask for "news" without context), set `needs_clarification` to True and provide a short, polite `clarification_question`.
   However, inquiries about their day or performance (like "how is my work today") are NOT ambiguous — route them to "portfolio" to show their daily stats!

6. MONITORING, PRICE ALERTS & PORTFOLIO PROTECTION:
   Whenever the user asks to monitor, alert, watch, or protect:
   - "monitor my holdings if any drops 5%" / "protect my portfolio" / "alert if any holding drops"
   - "monitor my watchlist" / "watch Bank Nifty for volume spike" / "monitor Nifty 50"
   - "alert me if TCS drops below 3500" / "notify me when RELIANCE moves 3%"
   - "what stocks are being monitored" / "delete alert on TCS" / "stop monitoring holdings"
   THIS IS A MONITORING TASK.
   - For holdings/portfolio/watchlist bulk protection: classify as `portfolio` with goal: "Activate bulk monitoring or alert on user holdings/watchlist using create_bulk_monitor".
   - For single-stock alerts or market index alerts: classify as `portfolio` with goal: "Set up live stock monitor or alert using create_stock_alert or create_bulk_monitor".

7. STOCK ANALYSIS, INDICATORS & TRADE ADVISORY ("should I buy/sell", "short trade", "analyze"):
   Questions like:
   - "should I buy Swiggy for short trade today?" / "is RELIANCE a good buy?"
   - "analyze TCS with indicators" / "check RSI and MACD for INFY"
   - "technical analysis of HDFC" / "what do indicators say about..."
   ARE MARKET ANALYSIS QUESTIONS, NOT ORDER EXECUTION!
   NEVER classify these as `execution`. ALWAYS classify as `market` (with extracted `symbols`) and set `goal` to include fetching live price, historical trend, and technical indicators (RSI, MACD, EMA, SMA, Bollinger Bands) to evaluate the trade setup.

8. TRADE DIAGNOSTICS ("why did you sell/buy X", "who sold X", "why was X traded"):
   Questions like:
   - "why did you sell JIOFIN" / "why did you sold jio fin" / "why was my stock sold?"
   - "who placed the sell order on TCS?" / "why did the bot buy INFY?"
   ARE DIAGNOSTIC / AUDIT QUESTIONS, NOT ORDER HISTORY DUMPS OR NEW ORDERS!
   Classify as `agents` (with extracted `symbols`) and set `goal` to: "Investigate why and which autonomous agent, algo bot, or order rule executed the trade on <SYMBOL> by checking autonomous agent activity logs, active algo sessions, and order history."

9. CONVERSATION HISTORY & CONTEXT:
   Use the conversation history to resolve implicit references. If the user gives a short response to an assistant's clarifying question, infer the missing parameters (like action kind, symbol, or quantity) from context.
"""

def parse_intent(messages: List[BaseMessage], model: str = None) -> Intent:
    """
    Parses the intent from a list of LangChain messages using dynamic model selection.
    """
    from datetime import date
    context_rules = """
Interpret the latest user instruction before choosing tools.
Latest explicit instructions override earlier messages and saved defaults only for specified fields.
Keep all unspecified settings unchanged. Never turn analysis into execution, creation into backtesting,
or a draft into a saved result. Distinguish data duration (1mo = one month of history) from candle
interval (1m = one-minute candles). In 'from 1y to 1m', both describe historical duration unless
the user explicitly discusses candles or timeframe. Populate historical_period separately.
Resolve this/it/that only from a single clear recent target. If multiple targets fit, list unresolved
facts, set needs_clarification and ask a short question. Never guess a symbol, amount, period,
recipient, or approval for a financial action. Corrections replace the relevant earlier parameter.
Preserve units, direction, dates, quantities and requested scope in the goal.
"""
    full_prompt = [SystemMessage(content=INTENT_PARSER_PROMPT + context_rules +
                                "\nCurrent date: " + date.today().isoformat())] + messages

    try:
        llm = get_llm(temperature=0.0, model=model)
        structured_llm = llm.with_structured_output(Intent)
        intent = structured_llm.invoke(full_prompt)
        intent.request_text = next((m.content for m in reversed(messages)
                                    if isinstance(m, HumanMessage) and isinstance(m.content, str)), "")
        if intent.unresolved:
            intent.needs_clarification = True
            if not intent.clarification_question:
                intent.clarification_question = "Please clarify " + ", ".join(intent.unresolved) + "."
        return intent
    except Exception as e:
        log.warning(f"[parse_intent] Structured parser error ({e}), extracting direct intent from message content.")
        last_user_text = ""
        for m in reversed(messages):
            content = getattr(m, "content", "")
            if content and (isinstance(m, HumanMessage) or getattr(m, "role", "") in ("user", "human") or getattr(m, "type", "") in ("human", "user")):
                last_user_text = str(content)
                break

        lower_text = last_user_text.lower()

        # Autonomous agents keywords
        if any(w in lower_text for w in [
            "autonomous agent", "my agents", "create agent", "create an agent", "new agent",
            "agent dashboard", "agent activity", "agent log", "pause agent", "stop agent",
            "kill switch", "start agent", "run agent", "momentum agent", "adaptive agent",
            "fundamental agent", "quant agent", "risk agent", "news agent"
        ]):
            return Intent(
                agent="agents",
                goal=f"Manage autonomous trading agents for: {last_user_text}",
                symbols=[]
            )

        # Strategy / backtest / draft keywords
        if any(w in lower_text for w in ["backtest", "back-test", "refine strategy", "optimize strategy", "optimise strategy", "create strategy", "create a strategy", "build strategy", "build a strategy", "edit strategy", "draft strategy"]):
            return Intent(
                agent="strategy",
                goal=f"Handle strategy backtest or draft on PaperBull/AutoTrading for: {last_user_text}",
                symbols=[]
            )

        # Portfolio, funds, wallet, balance keywords
        if any(w in lower_text for w in ["fund", "funds", "balance", "cash", "portfolio", "holding", "holdings", "wallet", "deposit", "money", "pnl"]):
            return Intent(
                agent="portfolio",
                goal=f"Retrieve user's available funds, wallet balance, and portfolio summary for: {last_user_text}",
                symbols=[]
            )
        # Trade diagnostics ("why did you sell/buy X", "who sold X")
        if any(w in lower_text for w in ["why did you", "why was", "who sold", "who bought", "why did it sell", "why did it buy", "why sold", "why bought"]):
            return Intent(
                agent="agents",
                goal=f"Investigate why the trade occurred by checking autonomous agent activity, algo sessions, and order history for: {last_user_text}",
                symbols=[]
            )

        # Market analysis / indicators / advisory ("should i buy X", "analyze X with indicators")
        if any(w in lower_text for w in ["should i", "analy", "indicator", "rsi", "macd", "sma", "ema", "bollinger", "technical", "short trade", "long trade", "intraday", "swing", "recommend", "good to buy", "worth buying"]):
            return Intent(
                agent="market",
                goal=f"Analyze stock price, historical trend, and technical indicators for: {last_user_text}",
                symbols=[]
            )

        # Trading, order keywords (only explicit execution/order queries)
        if any(w in lower_text for w in ["buy", "sell", "order", "orders", "trade", "trades", "stoploss"]):
            return Intent(
                agent="execution",
                goal=f"Review or execute trading action for: {last_user_text}",
                symbols=[]
            )
        # Research keywords
        if any(w in lower_text for w in ["news", "announcement", "earnings", "sentiment", "filing"]):
            return Intent(
                agent="research",
                goal=f"Gather financial news and research for: {last_user_text}",
                symbols=[]
            )

        # Default market agent
        return Intent(
            agent="market",
            goal=f"Analyze market data and live quotes for: {last_user_text or 'general trading context'}",
            symbols=[]
        )

if __name__ == "__main__":
    # Quick local test
    test_msgs = [HumanMessage(content="Can you buy 10 shares of Tata Motors for me?")]
    result = parse_intent(test_msgs)
    print("Parsed Intent:")
    print(result.model_dump_json(indent=2))
