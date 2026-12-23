from unittest.mock import patch
from langchain_core.messages import HumanMessage
from execution import nodes
from execution.proposals import ProposalStore
from graphs import nodes as graph
from models.schemas import Intent


def test_confirmed_trail(tmp_path):
    config = {"configurable": {"uid": "owner", "thread_id": "test"}}
    state = {"user_id": "owner", "messages": [HumanMessage("Set 2% trailing stop on 4 INFY")]}
    intent = Intent(agent="execution", goal="Protect shares",
                    action=dict(kind="sell", symbol="INFY", quantity=4, trail_unit="PERCENT", trail_value=2))
    store = ProposalStore(str(tmp_path / "proposals.db"))
    with patch.object(graph, "do_parse_intent", return_value=intent), \
         patch.object(nodes, "get_proposal_store", return_value=store), \
         patch("tools.trading_tools._submit_order_request", return_value='{"status":"PENDING","sl_price":98,"trailing":true}') as send:
        state.update(graph.parse_intent(state))
        assert graph.route_intent(state) == "propose"
        state.update(nodes.propose(state, config))
        assert "2%" in state["pending_action"]["summary"]
        state["messages"] = [HumanMessage("change it to 3%")]
        state.update(graph.parse_intent(state))
        assert graph.route_intent(state) == "clarify"
        send.assert_not_called()
        state["messages"] = [HumanMessage("yes")]
        state.update(graph.parse_intent(state))
        assert graph.route_intent(state) == "execute"
        nodes.execute(state, config)
        nodes.execute(state, config)
        send.assert_called_once()
        body = send.call_args.args[1]
        assert body["sl_enabled"] and body["quantity"] == 4
        assert body["trailing"] == {"unit": "PERCENT", "value": 2}


def test_missing_trailing_distance():
    intent = Intent(agent="execution", goal="Protect shares",
                    action=dict(kind="sell", symbol="INFY", quantity=4, trail_unit="INR"))
    with patch.object(graph, "do_parse_intent", return_value=intent):
        assert graph.route_intent(graph.parse_intent({"messages":[HumanMessage("Trail 4 INFY")]})) == "clarify"


def test_studio_catalog():
    from tools.strategy_config import STUDIES, validated_rules
    assert len(STUDIES) == 99
    for name, spec in STUDIES.items():
        for column in spec["columns"] or [None]:
            params = dict(spec["params"])
            if column:
                params["column"] = column
            validated_rules({"operator": "AND", "conditions": [
                {"indicator": name, "params": params, "comparison": ">", "value": 0}]})
