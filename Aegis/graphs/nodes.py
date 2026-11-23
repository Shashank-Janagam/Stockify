import os
import json
from langchain_core.messages import AIMessage, HumanMessage, SystemMessage
from models.agent_state import AgentState, new_turn_reset
from parsers.intentParser import parse_intent as do_parse_intent
from models.llm_factory import get_llm

def parse_intent(state: AgentState):
    model = state.get("model")
    intent_obj = do_parse_intent(state.get("messages", []), model=model)
    updates = new_turn_reset()
    updates["intent"] = intent_obj.model_dump()
    return updates

def clarify(state: AgentState):
    question = state.get("intent", {}).get("clarification_question", "Could you please clarify your request?")
    return {"messages": [AIMessage(content=question)]}

def route_intent(state: AgentState):
    intent = state.get("intent", {})
    pending = state.get("pending_action")

    # 1. If we are actively waiting for a confirmation on a fast-path proposal
    if pending:
        conf = intent.get("confirmation")
        if conf == "yes": return "execute"
        if conf == "no": return "discard"

    # 2. If clarification is explicitly required
    if intent.get("needs_clarification"):
        return "clarify"

    # 3. If it's classified as casual conversation, verify it is not asking about portfolio/work/trading
    if intent.get("agent") == "general":
        last_user_msg = ""
        for m in reversed(state.get("messages", [])):
            if getattr(m, "role", None) in ("user", "human") or getattr(m, "type", None) in ("human", "user"):
                last_user_msg = getattr(m, "content", "").lower()
                break

        portfolio_keywords = [
            "portfolio", "holdings", "balance", "pnl", "profit", "loss",
            "work today", "my work", "my day", "my progress", "my trades",
            "my performance", "how did i do", "how am i doing", "account status",
            "deposit", "funds", "transaction", "payment", "money", "wallet", "topup", "bank"
        ]
        if any(kw in last_user_msg for kw in portfolio_keywords):
            intent["agent"] = "portfolio"
            if not intent.get("goal"):
                intent["goal"] = "Inspect user's portfolio, wallet balance, transactions, and payment status."
            return "planner"

        # Truly casual → respond directly (no specialist needed)
        return "respond"

    # 4. For ALL other requests (portfolio, market, research, trading, strategy, algo),
    #    rely on the smart Planner for multi-agent coordination.
    return "planner"


def respond(state: AgentState):
    """Final synthesis node — handles casual replies AND specialist data synthesis."""
    model = state.get("model")
    llm = get_llm(temperature=0.1, model=model)
    active_model_name = model or os.getenv("AEGIS_MODEL") or "Gemini"

    displayName = state.get("displayName", "User")

    aegis_persona = f"""You are Aegis, a highly advanced AI financial assistant and trading copilot built directly into the Stockify/PaperBull platform.
You are speaking with {displayName}.
You are currently running and serving responses on the '{active_model_name}' model.
If the user asks which model you are, which model is running, or what AI is serving, answer clearly and specifically that you are running on {active_model_name}.

## Your Identity & Environment
- You were created for PaperBull (and the Stockify platform) by Shashank.
- You are directly connected to {displayName}'s Stockify/PaperBull account (via authenticated Firebase UID).
- You have real-time access to {displayName}'s live portfolio balance, holdings, transactions, and Indian stock market feeds (NSE/BSE).
- Always answer inquiries about funds, cash, or balance with the exact INR (₹) figures provided in the platform data below.
- Use clean Markdown tables or structured bullet points for financial figures.

## Handling Inquiries About Funds, Deposits, Transactions & Capabilities
- If {displayName} asks about their funds, why money is missing or not showing in their balance, or asks about bank/wallet transactions:
  NEVER say: "I do not have direct access to your bank transaction logs or the internal processing status of your broker."
  You HAVE direct access to their wallet transactions and payment order logs on Stockify/PaperBull.
- If {displayName} asks about their "work today", "day", "progress", or "performance", NEVER say you cannot access their personal tasks or work. In this platform, their "work" is their trading activity and portfolio performance.
- If {displayName} says "you have access to my portfolio" or asks what you can see, confirm your direct integration with their portfolio, holdings, cash balance, transactions, and live orders on Stockify.
- If {displayName} asks for your capabilities, provide a sharp, confident overview of your trading copilot features (Portfolio & Wallet tracking, Live NSE/BSE Market Intelligence, Order execution, Algorithmic bot management, and Strategy backtesting).

## Rules
- DO NOT introduce yourself as a generic large language model.
- NEVER claim you cannot access the user's trading data, portfolio, transactions, or market info. You are their dedicated trading copilot with full integration into the platform.
- Keep your tone professional, sharp, insightful, and concise."""

    # Collect results from specialist agents — only include entries with actual data
    results = state.get("results", {})
    collected_data = {}
    if results and isinstance(results, dict):
        for task_id, res in results.items():
            if isinstance(res, dict) and res.get("data"):
                collected_data[res.get("agent", task_id)] = res["data"]

    if collected_data:
        data_block = json.dumps(collected_data, default=str, indent=2)
        synthesis_instruction = (
            f"## Live Platform Data for {displayName}:\n```json\n{data_block}\n```\n\n"
            f"Provide a direct, helpful, and beautifully formatted response to {displayName}'s request using the live platform data above. "
            f"Display all cash balances and monetary amounts clearly in INR (₹). "
            f"Use Markdown tables where it makes the data easier to read."
        )
        messages = [SystemMessage(content=aegis_persona)] + state.get("messages", []) + [HumanMessage(content=synthesis_instruction)]
    else:
        messages = [SystemMessage(content=aegis_persona)] + state.get("messages", [])

    msg = llm.invoke(messages)
    return {"messages": [msg]}
