"""Local graph replay. No provider, HTTP or production DB calls."""
import os
import sqlite3
import statistics
import time
from contextlib import ExitStack
from unittest.mock import patch, Mock

import tiktoken
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from models.schemas import Intent, Plan, Task
from graphs.builder import build_graph

CASES = [
    ("Show my wallet balance", "", 853),
    ("Total realized PnL across my trades", "SELECT SUM(realized_pnl) AS pnl FROM trades", 137),
    ("How many of my trades were profitable?", "SELECT COUNT(*) AS wins FROM trades WHERE realized_pnl > 0", 2),
]
enc = tiktoken.get_encoding("cl100k_base")


def replay(enabled):
    samples, tokens, scores, calls = [], [], [], []
    with ExitStack() as stack:
        def mock(path, **kwargs):
            return stack.enter_context(patch(path, **kwargs))

        stack.enter_context(patch.dict(os.environ, {"AEGIS_READ_DSN": "fixture" if enabled else ""}))
        mock("requests.sessions.Session.request", side_effect=AssertionError("offline"))
        mock("tools.portfolio_tools.get_user_balance", invoke=Mock(return_value='{"cash":853}'))
        intent = mock("parsers.intentParser.get_llm").return_value.with_structured_output.return_value
        planner = mock("parsers.planner.get_llm").return_value.with_structured_output.return_value
        agent = mock("agents.base.create_react_agent")
        respond = mock("graphs.nodes.get_llm").return_value
        if enabled:
            from graphs import analytics
            generator = mock("graphs.analytics.get_llm").return_value.with_structured_output.return_value
            mock("graphs.analytics.execute", side_effect=fixture)
        graph = build_graph(adaptive=True)

        for i in range(11):
            for question, sql, expected in CASES:
                used = []
                invocations = []

                def answer(messages, output):
                    invocations.append(1)
                    used.extend([m.content for m in messages] + [output.content if isinstance(output, AIMessage)
                                                                else output.model_dump_json()])
                    return output

                intent.invoke.side_effect = lambda m: answer(m, Intent(agent="portfolio", goal=question))
                planner.invoke.side_effect = lambda m: answer(m, Plan(
                    tasks=[Task(id="a", agent="portfolio", goal=question)], done_when=[question]))
                # Optimistic baseline with correct scripted specialist and synthesis.
                def specialist(state, config):
                    msg = answer(agent.call_args.kwargs["prompt"](state), AIMessage(content=str(expected)))
                    tool = ToolMessage(content='{"balance":853,"pnl":[100,50,-13]}',
                                       name="check_portfolio", tool_call_id="t")
                    return {"messages": state["messages"] + [tool, msg]}

                agent.return_value.invoke.side_effect = specialist
                respond.invoke.side_effect = lambda m: answer(m, AIMessage(content=str(expected)))
                if enabled:
                    generator.invoke.side_effect = lambda m: answer(m, analytics.Batch(queries=[sql]))
                start = time.perf_counter()
                result = graph.invoke({"messages": [HumanMessage(content=question)], "user_id": "fixture"},
                                      {"configurable": {"uid": "fixture", "thread_id": str((i, question))}})
                elapsed = 1000 * (time.perf_counter() - start)
                if i:
                    samples.append(elapsed)
                    calls.append(len(invocations))
                    tokens.append(sum(len(enc.encode(s)) for s in used))
                    content = result["messages"][-1].content
                    if enabled:
                        assert len(invocations) == (1 if sql else 0)
                        content = content.split()[-1].lstrip("₹").removesuffix(".00")
                    scores.append(content == str(expected))
        print("hybrid" if enabled else "baseline", "median ms", round(statistics.median(samples), 2),
              "mean content tokens", round(statistics.mean(tokens)), "scripted calls", sum(calls),
              "fixture checks", sum(scores), "/", len(scores))
        assert all(scores)


def fixture(uid, compiled):
    sql, args = compiled
    with sqlite3.connect(":memory:") as db:
        db.execute("CREATE TABLE trades(realized_pnl INTEGER)")
        db.execute("INSERT INTO trades VALUES (100),(50),(-13)")
        cur = db.execute(sql.replace('analytics.', '').replace('%s', '?'), args)
        return [dict(zip([c[0] for c in cur.description], row)) for row in cur]


if __name__ == "__main__":
    import sys
    replay(False)
    if "--baseline" not in sys.argv:
        replay(True)
