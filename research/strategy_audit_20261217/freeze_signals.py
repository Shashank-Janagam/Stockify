"""Materialize the independent oracle before any production execution."""
import hashlib,json,random,math
from pathlib import Path
from oracle import signals,trades
ROOT=Path(__file__).resolve().parent
raw=(ROOT/"ground_truth.json").read_bytes()
assert hashlib.sha256(raw).hexdigest()==(ROOT/"ground_truth.sha256").read_text().strip()
rng=random.Random(1729)
data={"close":[round(100+11*math.sin(i/8)+5*math.sin(i/3)+rng.uniform(-0.8,0.8),6) for i in range(280)]}
data.update(open=[x-0.4 for x in data["close"]],high=[x+1 for x in data["close"]],
            low=[x-1 for x in data["close"]],volume=[10000+i*7 for i in range(280)])
expected={}
for case in json.loads(raw)["cases"]:
    if case["expect_rejection"]:
        expected[case["id"]]={"reject":True}
    else:
        spec=case["expected"];buy=signals(spec["buyDsl"],data);sell=signals(spec["sellDsl"],data)
        expected[case["id"]]={"buy":buy,"sell":sell,"paper_trades":trades(spec,data,buy,sell)}
payload=json.dumps({"fixture":data,"expected":expected},separators=(",",":")).encode()
with (ROOT/"expected_signals.json").open("xb") as f:f.write(payload)
(ROOT/"expected_signals.sha256").write_text(hashlib.sha256(payload).hexdigest()+"\n")
print("Frozen independent signals",hashlib.sha256(payload).hexdigest())
