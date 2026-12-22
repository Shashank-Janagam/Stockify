from compare_v2 import CASES, canonical_strategy, normalize, replay
from copy import deepcopy
import pytest


def test_only_singletons():
    a=canonical_strategy(CASES["S02"])
    b=deepcopy(a)
    b["sellDsl"]["operator"]="OR"
    assert a!=b and normalize(a)==normalize(b)
    a=canonical_strategy(CASES["S30"])
    b=deepcopy(a)
    b["buyDsl"]["conditions"][0]["operator"]="AND"
    assert normalize(a)!=normalize(b)


def test_dates():
    a=canonical_strategy(CASES["H2"])
    assert len(replay(a)["buy"])==212
    with pytest.raises(ValueError):
        replay(dict(a,startDate="2025-12-31"))
    with pytest.raises(ValueError):
        replay(dict(a,startDate="2026-09-01"))


def test_frozen():
    from compare_v2 import DATA
    for k in list(CASES)[:32]:
        actual=replay(canonical_strategy(CASES[k]))
        assert all(actual[key]==value for key,value in DATA["expected"][k].items())
