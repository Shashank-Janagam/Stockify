import json
from pathlib import Path
p=Path(__file__).resolve().parent/"manuscript_content.json"
content=json.loads(p.read_text(encoding="utf8"))
replacements={
"Natural-language financial interfaces":
"Natural-language financial interfaces support conversational strategy construction, but a readable explanation does not establish that executed rules preserve the requested behavior. A crossover can become a persistent comparison, a percentage can become a fraction, and an invalid strategy can become a default. Each transformation can produce a plausible report while changing decisions. Paper-trading interfaces therefore require checks beyond successful tool invocation.",
"PaperBull integrates":
"PaperBull integrates conversational assistance, market information, portfolios, strategy editing and simulated trading. Its Adaptive AEGIS component routes requests to direct tools, schema-aware read-only SQL or specialized agents. Strategy requests produce editable rules that pass through validation and execution services. This setting allows examination of semantic consistency across service boundaries.",
"The study examines":
"We define 40 cases and an independent reference implementation before testing the configuration pipeline. After auditing defects, corrections are implemented and the frozen expectations are replayed. Since the corrections use inspected cases, the experiment establishes regression conformance rather than accuracy on unseen natural-language requests.",
"The contributions are threefold":
"The contributions are explicit validation contracts, a reproducible configuration-boundary protocol, and a failure taxonomy supported by before/after evidence. The contracts separate requested actions, historical duration, candle interval, temporal conditions and risk units. Human review is an interface control; no participant study or learning-outcome claim is made.",
"ReAct interleaves":
"ReAct interleaves reasoning and external actions [1], motivating tool-oriented orchestration. FinRobot describes specialized financial agents and model integration [2]. This study examines a subsequent boundary: whether deterministic services preserve a strategy after tool selection. It evaluates one implemented application's configuration and execution behavior.",
"TradingAgents assigns":
"TradingAgents distributes financial analysis and trading responsibilities among specialized agents [3]. InvestorBench evaluates financial decision-making agents across tasks and market environments [4]. These provide relevant contexts, but we neither reproduce their experiments nor compare investment returns. Our outcomes concern signal equivalence, invalid-input rejection and simulated position transitions.",
"Spider demonstrates":
"Spider illustrates the need for explicit targets and evaluation splits in semantic parsing [5]. The software-testing oracle literature addresses the challenge of determining correct outputs [6]. Here, reference calculations are written separately from production indicator functions and their outputs are frozen before execution. Reusing those cases after correction cannot establish generalization.",
"Human–AI interaction guidelines":
"Human–AI interaction guidelines support interfaces that communicate behavior and allow correction [7]. AEGIS exposes instruments, dates, risk fields and editable rules. Whether this improves understanding or learning requires a user study. The empirical contribution is the documented semantic audit, not a claim that multi-agent financial applications are new.",
"The web interface sends":
"The web interface sends authenticated requests through a Node.js proxy to Python FastAPI. Adaptive routing directly handles sufficiently explicit requests. Complex work uses intent parsing, planning, specialist tools and synthesis. Market, portfolio, research, strategy, trading and session functions remain separated. Parallel independent operations are supported, but their performance benefits are unmeasured here.",
"Read-only Text-to-SQL is available":
"Read-only Text-to-SQL supports account analytics through approved views, syntax validation, parameter binding, user isolation, timeouts and result limits. It is surrounding functionality rather than a variable in this experiment. No SQL-accuracy or token-saving claim follows from the strategy results.",
"For explicit strategy creation":
"Explicit creation produces complete structured rules and an editable draft. Creation, backtesting, saving and execution are distinct actions. The interface retains saved identifiers during editing, and an explicitly supplied draft takes precedence over an older saved configuration. Ambiguous references should prompt clarification. Explicit corrections change only the specified settings.",
"Historical duration and candle":
"Historical duration and candle timeframe are independent. One month of data changes dates; a one-minute timeframe changes candles. Per-run overrides must not rewrite saved configurations. Risk fields have explicit units: Studio stopLossPct uses percentage points, so 0.5 means 0.5%; engine stop_loss_pct uses fractions, so the same stop is 0.005. Conflicting values are rejected.",
"Indicator conventions are stated":
"The protocol specifies indicator conventions. SMA needs a full rolling window. EMA uses recursive exponential calculation and suppresses initial outputs until its period is available. RSI uses an arithmetic mean of initial gains/losses followed by Wilder recursion. MACD exposes components after declared warm-up. These are chosen conventions; a different documented seed is not inherently incorrect.",
"Saving is handled":
"The authenticated backend validates saved names, instruments, rules, dates and risk fields. Updates retain identity and increment revision. A unique index is configured for strategy names within each user scope. Firebase identity checks scope session listing, rejoining and stopping to the owner. Separate regression checks cover these controls.",
"The evaluation asks whether":
"The evaluation checks acceptance/rejection, normalization fidelity, signal equivalence and paper-position transitions. It also records local processing time. Ground-truth configurations enter at the executable boundary. They are not substituted for model responses and scored as successful generation.",
"The test harness invokes":
"The harness invokes production validation, normalization, DSL evaluation and the backtest endpoint with synthetic market downloads. It extracts the actual paper-decision block without starting databases, live feeds or brokerage services. Paper decisions are tested with engine signals and independently with reference signals, isolating position-transition defects.",
"Validation-contract agreement is":
"Validation-contract agreement measures correct acceptance or rejection. Backtest-contract agreement requires successful responses with stock reports for valid cases and failures for invalid cases. It measures compatibility and rejection, not semantic correctness merely because the API succeeds.",
"Exact signal agreement requires":
"Exact signal agreement requires buy and sell vectors to match on every bar. Mean agreement averages matching Boolean values across executable cases. Exact paper agreement compares ordered bar index, side and quantity. Cases requiring no actions are reported separately so inactivity is not mistaken for correct trading.",
"Normalization fidelity records":
"Normalization fidelity records altered returned rules; rejected inputs produce no substituted strategy. Local timing excludes generation, downloads and live-feed waits. P95 is the nearest-rank observation among 40 case timings. Local text-token estimates are retained, but provider input, output and reasoning-token usage remains unavailable.",
"The remaining signal differences":
"Initial signal differences partly reflect RSI seeds and warm-up. Explicit component selection and initialization conventions improve reproducibility. Separate inspection also finds one-minute paper candles regardless of saved timeframe and evaluation of unfinished bars. The corrected feed uses saved intervals and completed bars; feed behavior has separate coverage.",
"Supporting verification includes":
"Supporting checks pass 50 AEGIS tests, 30 engine/access tests, isolated Express persistence tests and frontend compilation. Temporary storage and mocked identity verification isolate persistence/access tests from external services. These checks do not enlarge the research denominator.",
"A successful financial tool":
"Successful tool responses are weak correctness evidence when services reinterpret configurations. Acceptance, signal equivalence and position transitions need separate checks. Initial backtest success hides invalid rules and missing data, while mean signal agreement hides crossover errors. The interface should expose the valid rules and dates before presenting performance.",
"Human review can inspect":
"Users can inspect instruments, dates, risk fields and rules before confirming state changes. That review depends on services preserving the representation. This motivates visible distinctions between creation, testing, saving and execution. It does not demonstrate improved error detection, trust calibration or cognitive load.",
"The study supports":
"A practical development sequence is to specify temporal and unit conventions, reject unsupported meaning, and compare signals and position transitions independently. Model trials and user studies can then evaluate the validated boundary. A stronger model alone cannot repair missing exits or false empty-data performance.",
}
counts={key:0 for key in replacements}
for item in content:
    if item[0]!="p":continue
    for key,value in replacements.items():
        if item[1].startswith(key):
            item[1]=value;counts[key]+=1;break
assert all(value==1 for value in counts.values()),counts
p.write_text(json.dumps(content,ensure_ascii=False,indent=2),encoding="utf8")
print("Body words",len(" ".join(text for _,text in content).split()))
