"""Research-only adaptive routing. No labels, expected tools or answers are used."""
import re, time
from baselines.base import BaseConfiguration, TrialTrace
from baselines.aegis_runner import AegisConfiguration
from baselines.single_agent_llm import SingleAgentLLMBaseline
from fixtures.market_data import SYNTHETIC_STOCKS

def route(turns):
    if len(turns)!=1 or turns[0].get("role")!="user":
        return "graph", None
    q=" ".join(turns[0]["content"].lower().split()).rstrip("?.!")
    if re.search(r"\b(buy|sell|cancel|execute|trade|order|confirm|transfer|deposit|withdraw|backtest|strategy|rebalance|compare|then)\b",q):
        return "graph",None
    lead=r"(?:(?:please )?(?:show me|show|fetch|get|what is|what's|give me|tell me) )?(?:the )?"
    if re.fullmatch(lead+r"my (?:available |cash |wallet )?balance",q):
        return "balance",None
    m=re.fullmatch(lead+r"(?:(?:live|current|share|stock) )*(?:price|quote|ltp)(?: and (?:daily )?(?:percentage |percent |% )?change)? (?:for |of )?([a-z0-9]+)(?:\.ns)?",q)
    if m and m[1].upper() in SYNTHETIC_STOCKS:
        return "quote",m[1].upper()
    syms=set(re.findall(r"[A-Z0-9]+",q.upper())) & set(SYNTHETIC_STOCKS)
    if len(syms)==1 and not re.search(r"\b(and|or|also|my|account|portfolio)\b|[,;]",q) and re.search(r"\b(rsi|ema|sma|macd|news|fundamentals|technicals|volatility|beta)\b",q):
        return "single",None
    return "graph",None

class ReadOnly:
    def __init__(self,suite):
        self.suite=suite
        self.recorder=suite.recorder
    def get_tools_map(self):
        return {k:v for k,v in self.suite.get_tools_map().items() if k.startswith("get_")}

class AdaptiveConfiguration(BaseConfiguration):
    name="config_d_adaptive"
    def run_trial(self,**kw):
        start=time.perf_counter()
        task=kw["task"]
        suite=kw["tool_suite"]
        db=kw["db"]
        user=task.initial_state.get("user_id","eval_user_1")
        path,symbol=route(task.turns)
        if path in ("quote","balance"):
            response=suite.get_stock_quote(symbol) if symbol else suite.get_user_balance()
            trace=TrialTrace(task_id=task.task_id,category=task.category,difficulty=task.difficulty,
                configuration=self.name,repetition=kw["repetition"],seed=kw["seed"],model=kw["model"],
                status="ok",latency_ms=0,response_text=response,tool_calls=suite.recorder.calls,
                predicted_intent_agent="market" if symbol else "portfolio",
                input_tokens=0,output_tokens=0,total_tokens=0,llm_api_calls=0,api_cost_usd=0.0,
                db_snapshot={"orders":db.get_orders(user),"balance":db.get_balance(user)})
        elif path=="single":
            trace=SingleAgentLLMBaseline().run_trial(**{**kw,"tool_suite":ReadOnly(suite)})
        else:
            trace=AegisConfiguration().run_trial(**kw)
        trace.configuration=self.name
        trace.latency_ms=round((time.perf_counter()-start)*1000,3)
        trace.extra.update(route=path,router_version="rules_v1",mock=kw["use_mock_llm"])
        return trace
