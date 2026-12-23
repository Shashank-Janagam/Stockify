import { useEffect, useState } from "react";
import "./AgentWorkspace.css";

const HOST = import.meta.env.VITE_HOST_ADDRESS || "";
export const money = (v: unknown) =>
  v == null || !Number.isFinite(Number(v))
    ? "—"
    : "₹" + Number(v).toLocaleString("en-IN", { maximumFractionDigits: 2 });

export const modes = {
  user_approval: "Ask before trading",
  research_only: "Research only",
  shadow: "Shadow simulation",
  autonomous: "Automatic paper trades",
};
const styles = {
  adaptive: "Adaptive",
  momentum: "Momentum",
  intraday: "Intraday analysis",
  swing: "Swing analysis",
  portfolio: "Portfolio",
  risk: "Risk management",
  news_sentiment: "News & sentiment",
  quant: "Quantitative",
  fundamental: "Fundamental",
};
const risk = {
  conservative: "Conservative · 10%",
  moderate: "Balanced · 18%",
  aggressive: "Aggressive · 25%",
};
const filters = {
  any: "Agent discretion",
  emaBullish: "EMA 9 above EMA 21",
  emaBearish: "EMA 9 below EMA 21",
  rsiBelow: "RSI 14 below",
  rsiAbove: "RSI 14 above",
};
const universe = [
  "NIFTY 50",
  "BANK NIFTY",
  "NIFTY IT",
  "NIFTY AUTO",
  "NIFTY METAL",
  "NIFTY PHARMA",
  "NIFTY ENERGY",
  "NIFTY FMCG",
  "MY HOLDINGS",
  "CUSTOM",
];
const labels: Record<string, string> = {
  name: "Agent name",
  agentType: "Approach",
  virtualCapital: "Budget (₹)",
  riskTolerance: "Risk · max per buy",
  autonomyLevel: "Permission",
  marketUniverse: "Stocks",
  objective: "Objective",
  maxOrderAmount: "Max per buy (₹)",
  maxExposurePct: "Max per stock (%)",
  maxOpenPositions: "Open positions",
  dailyLossLimitPct: "Daily loss limit (%)",
  stopLossPct: "Stop-loss (%)",
  takeProfitPct: "Target (%)",
  trailingPct: "Trailing stop (%)",
  maxLosses: "Consecutive losses",
  cooldownMinutes: "Cooldown (min)",
  intervalMinutes: "Check every (min)",
  startTime: "Entries from (IST)",
  endTime: "Until (IST)",
  entryFilter: "Entry requirement",
  rsiLevel: "RSI threshold",
  confirmationBars: "Closed 1m bars",
  symbols: "NSE symbols",
  newsMode: "News headlines",
  status: "Status",
  strategyId: "Studio strategy",
};
const options: Record<string, Record<string, string>> = {
  agentType: styles,
  autonomyLevel: modes,
  riskTolerance: risk,
  entryFilter: filters,
  newsMode: { default: "Based on approach", on: "Include if available", off: "Off" },
};
export type Settings = Record<string, any>;
export function settings(doc: Settings) {
  const initial: Settings = {
    name: "Nifty Alpha",
    agentType: "adaptive",
    virtualCapital: 100000,
    riskTolerance: "moderate",
    autonomyLevel: "user_approval",
    marketUniverse: "NIFTY 50",
    objective: "Capital growth within approved risk limits",
    maxOrderAmount: 0,
    maxExposurePct: 35,
    maxOpenPositions: 5,
    dailyLossLimitPct: 2,
    stopLossPct: 2,
    takeProfitPct: doc.riskTolerance === "aggressive" ? 0.8 : 1.5,
    trailingPct: 0,
    maxLosses: 0,
    cooldownMinutes: 0,
    intervalMinutes: 1,
    startTime: "",
    endTime: "",
    entryFilter: "any",
    rsiLevel: 50,
    confirmationBars: 1,
    symbols: "",
    newsMode: "default",
    strategyId: "",
  };
  for (const k of Object.keys(initial)) if (doc[k] != null) initial[k] = doc[k];
  return initial;
}
export function Review({ agent, values }: { agent?: Settings; values: Settings }) {
  const display = (k: string, v: any) => options[k]?.[v] ?? (v === "" || v === 0 ? "Off" : String(v));
  return (
    <div className="ag-review">
      {Object.keys(values)
        .filter(
          (k) =>
            labels[k] &&
            (agent
              ? agent[k] !== values[k]
              : values[k] &&
                (k !== "symbols" || values.marketUniverse === "CUSTOM") &&
                (k !== "rsiLevel" || values.entryFilter.startsWith("rsi")) &&
                (k !== "confirmationBars" || values.entryFilter !== "any")),
        )
        .map((k) => (
          <div key={k} className="ag-row">
            <span>{labels[k]}</span>
            <strong>
              {agent && <small>{display(k, agent[k])} → </small>}
              {display(k, values[k])}
            </strong>
          </div>
        ))}
    </div>
  );
}
export function AgentSettings({
  initial,
  editing = false,
  onReview,
  onCancel,
}: {
  initial: Settings;
  editing?: boolean;
  onReview: (v: Settings) => void;
  onCancel?: () => void;
}) {
  const [v, set] = useState(() => settings(initial));
  const [advanced, expand] = useState(editing);
  const [error, warn] = useState("");
  const [strategies, setStrategies] = useState<any[]>([]);
  const [strategyCheck, setStrategyCheck] = useState<{
    loading: boolean;
    compatible?: boolean;
    originalTimeframe?: string;
    agentTimeframe?: string;
    issues?: string[];
    suggestions?: string[];
    error?: string;
  } | null>(null);
  useEffect(() => {
    fetch(HOST + "/api/paperbull/strategies", { credentials: "include" })
      .then((r) => r.ok ? r.json() : [])
      .then((rows) => setStrategies(Array.isArray(rows) ? rows : []))
      .catch(() => setStrategies([]));
  }, []);
  useEffect(() => {
    if (!v.strategyId) {
      setStrategyCheck(null);
      return;
    }
    let active = true;
    setStrategyCheck({ loading: true });
    const interval = Number(v.intervalMinutes) || 1;
    fetch(
      `${HOST}/api/agents/verify-strategy?strategyId=${encodeURIComponent(v.strategyId)}&intervalMinutes=${encodeURIComponent(String(interval))}`,
      { credentials: "include" }
    )
      .then(async (r) => {
        const data = await r.json().catch(() => ({}));
        if (!active) return;
        if (!r.ok || !data.success) {
          setStrategyCheck({ loading: false, compatible: false, error: data.message || "Could not verify strategy." });
          return;
        }
        setStrategyCheck({
          loading: false,
          compatible: Boolean(data.compatible),
          originalTimeframe: data.originalTimeframe,
          agentTimeframe: data.agentTimeframe,
          issues: Array.isArray(data.issues) ? data.issues : [],
          suggestions: Array.isArray(data.suggestions) ? data.suggestions : [],
        });
      })
      .catch(() => {
        if (active) setStrategyCheck({ loading: false, compatible: false, error: "Could not verify strategy." });
      });
    return () => { active = false; };
  }, [v.strategyId, v.intervalMinutes]);
  const change = (k: string, x: any) =>
    set((prev) => {
      const next = { ...prev, [k]: x };
      if (
        !editing &&
        k === "riskTolerance" &&
        !advanced &&
        prev.takeProfitPct === (prev.riskTolerance === "aggressive" ? 0.8 : 1.5)
      )
        next.takeProfitPct = x === "aggressive" ? 0.8 : 1.5;
      return next;
    });
  async function importList() {
    try {
      const res = await fetch(HOST + "/api/user/followed", { credentials: "include" });
      const { followedStocks } = await res.json();
      const list = followedStocks
        ?.map((s: any) => String(s.symbol || s).replace(/\.NS$/i, ""))
        .filter((s: string) => /^[A-Z0-9&-]+$/i.test(s));
      if (!res.ok || !list?.length) throw Error();
      change("symbols", list.join(", "));
      warn("Imported " + list.length + " NSE symbols. This is a snapshot.");
    } catch {
      warn("No watchlist symbols available. Enter symbols manually.");
    }
  }
  function select(k: string, choices = options[k]) {
    return (
      <label>
        {labels[k]}
        <select value={v[k]} onChange={(e) => change(k, e.target.value)}>
          {Object.entries(choices).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </label>
    );
  }
  function num(k: string, min: number, max: number, step = 1) {
    return (
      <label>
        {labels[k]}
        <input
          required
          type="number"
          min={min}
          max={max}
          step={step}
          value={v[k]}
          onChange={(e) => change(k, e.target.value === "" ? "" : e.target.valueAsNumber)}
        />
      </label>
    );
  }
  return (
    <form
      className="ag-stack"
      onSubmit={(e) => {
        e.preventDefault();
        if (v.strategyId && strategyCheck && (strategyCheck.loading || strategyCheck.compatible === false)) {
          return;
        }
        onReview(v);
      }}
    >
      <div className="ag-fields">
        <label>
          Agent name
          <input required maxLength={80} value={v.name} onChange={(e) => change("name", e.target.value)} />
        </label>
        {select("agentType")}
        {num("virtualCapital", 1000, 1e10, 0.01)}
        {select("riskTolerance")}
        {select("autonomyLevel")}
        <label>Saved Studio strategy (optional)
          <select value={v.strategyId || ""} onChange={(e) => change("strategyId", e.target.value)}>
            <option value="">Agent decides using its own settings</option>
            {strategies.map((s) => (
              <option key={s._id} value={s._id}>
                {s.name}{s.timeframe ? ` · ${s.timeframe}` : ""}
              </option>
            ))}
          </select>
        </label>
        {v.strategyId && strategyCheck && (
          <div
            role="status"
            style={{
              gridColumn: "1 / -1",
              padding: "10px 12px",
              borderRadius: "8px",
              fontSize: "12px",
              lineHeight: 1.45,
              border: `1px solid ${
                strategyCheck.loading
                  ? "var(--pb-edge, #cbd5e1)"
                  : strategyCheck.compatible
                    ? "var(--pb-positive, #059669)"
                    : "var(--pb-negative, #dc2626)"
              }`,
              background: strategyCheck.loading
                ? "var(--pb-hover, rgba(148,163,184,0.08))"
                : strategyCheck.compatible
                  ? "var(--pb-positive-bg, rgba(16,185,129,0.1))"
                  : "rgba(220,38,38,0.08)",
              color: "var(--pb-ink, inherit)",
            }}
          >
            {strategyCheck.loading ? (
              <span>Verifying strategy compatibility with {v.intervalMinutes || 1}m interval…</span>
            ) : strategyCheck.compatible ? (
              <>
                <strong style={{ color: "var(--pb-positive, #059669)" }}>
                  Compatible — will run on the agent&apos;s {strategyCheck.agentTimeframe} interval
                </strong>
                {strategyCheck.suggestions && strategyCheck.suggestions.length > 0 && (
                  <ul style={{ margin: "6px 0 0 18px", padding: 0 }}>
                    {strategyCheck.suggestions.map((s, i) => <li key={i}>{s}</li>)}
                  </ul>
                )}
              </>
            ) : (
              <>
                <strong style={{ color: "var(--pb-negative, #dc2626)" }}>
                  Cannot add this strategy yet
                </strong>
                {strategyCheck.error && <div style={{ marginTop: 4 }}>{strategyCheck.error}</div>}
                {strategyCheck.issues && strategyCheck.issues.length > 0 && (
                  <ul style={{ margin: "6px 0 0 18px", padding: 0 }}>
                    {strategyCheck.issues.map((issue, i) => <li key={i}>{issue}</li>)}
                  </ul>
                )}
                {strategyCheck.suggestions && strategyCheck.suggestions.length > 0 && (
                  <ul style={{ margin: "6px 0 0 18px", padding: 0, opacity: 0.9 }}>
                    {strategyCheck.suggestions.map((s, i) => <li key={i}>{s}</li>)}
                  </ul>
                )}
              </>
            )}
          </div>
        )}
        {v.strategyId && <small>The saved strategy supplies entry and exit signals for eligible stocks. Protective exits still apply. Close-price indicators only. The agent's budget and risk limits still apply.</small>}
        {select(
          "marketUniverse",
          Object.fromEntries(universe.map((k) => [k, k === "CUSTOM" ? "Custom / watchlist" : k])),
        )}
      </div>
      {v.autonomyLevel === "shadow" && <small>Simulates trades with a separate budget. Switching into shadow mode or changing its budget starts a fresh simulation.</small>}
      {v.marketUniverse === "CUSTOM" && (
        <>
          <label>
            NSE symbols, separated by commas
            <input
              required
              value={v.symbols}
              onChange={(e) => change("symbols", e.target.value)}
              placeholder="INFY, HDFCBANK"
            />
          </label>
          <div>
            <button type="button" onClick={importList}>
              Import watchlist
            </button>{" "}
            {error}
          </div>
        </>
      )}
      <small>
        Delivery paper trades only. The budget reserves no funds. Each buy also depends on the available
        wallet and remaining budget.
      </small>
      <details open={advanced} onToggle={(e) => expand(e.currentTarget.open)}>
        <summary>Advanced settings</summary>
        <div className="ag-stack">
          <label>
            Objective
            <input
              required
              maxLength={1000}
              value={v.objective}
              onChange={(e) => change("objective", e.target.value)}
            />
          </label>
          <div>
            <button
              type="button"
              onClick={() => {
                change("marketUniverse", "MY HOLDINGS");
                change("objective", "Monitor my holdings and review exposure");
              }}
            >
              Monitor my holdings
            </button>
          </div>
          <h4>Entry checks</h4>
          <div className="ag-fields">
            {select("entryFilter")}
            {v.entryFilter.startsWith("rsi") && num("rsiLevel", 1, 99, 0.01)}
            {v.entryFilter !== "any" && num("confirmationBars", 1, 5)}
            {select("newsMode")}
            {num("intervalMinutes", 1, 60)}
            {num("cooldownMinutes", 0, 375)}
            {["startTime", "endTime"].map((k) => (
              <label key={k}>
                {labels[k]}
                <input
                  type="time"
                  required={!!(v.startTime || v.endTime)}
                  value={v[k]}
                  onChange={(e) => change(k, e.target.value)}
                />
              </label>
            ))}
          </div>
          <small>
            Leave times blank for the full feed. Extra entry checks can block a proposal. They never force a
            buy.
          </small>
          <h4>Budget and risk</h4>
          <div className="ag-fields">
            {num("maxOrderAmount", 0, 1e10, 0.01)}
            {num("maxExposurePct", 1, 35, 0.01)}
            {num("maxOpenPositions", 1, 25)}
            {num("dailyLossLimitPct", 0.5, 20, 0.01)}
            {num("maxLosses", 0, 50)}
          </div>
          <small>
            Zero disables an optional limit. The risk preset still caps each buy. The loss streak resets each
            IST day.
          </small>
          <h4>Exits for new positions</h4>
          <div className="ag-fields">
            {num("stopLossPct", 0.01, 99, 0.01)}
            {num("takeProfitPct", 0.01, 1000, 0.01)}
            {num("trailingPct", 0, 99, 0.01)}
          </div>
          <small>
            Automatic exits require automatic trading. Existing positions retain their original exit
            thresholds.
          </small>
        </div>
      </details>
      <div className="ag-actions">
        {onCancel && (
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
        )}
        <button className="ag-primary">Review settings</button>
      </div>
    </form>
  );
}
export function ApplyChanges({
  agent,
  values,
  done,
  cancel,
}: {
  agent: Settings;
  values: Settings;
  done: () => void;
  cancel?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [msg, note] = useState("");
  const [applied, finish] = useState(false);
  async function apply(scope: string) {
    if (!/^[a-f0-9]{24}$/i.test(agent.id)) {
      note("Open the workspace to refresh this proposal.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(HOST + "/api/agents/" + agent.id, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...values, version: agent.policyVersion ?? 0, scope }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw Error(data.message || "Update failed.");
      finish(true);
      done();
    } catch (e) {
      note((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const changed = Object.keys(values).some((k) => values[k] !== agent[k]);
  if (applied) return <div role="status">Settings applied.</div>;
  return (
    <div className="ag-ui ag-stack">
      <h3>Review changes · {agent.name}</h3>
      <Review agent={agent} values={values} />
      {!changed && <small>These settings are already active.</small>}
      <small>
        New checks use these settings. Pending approvals expire. Saving defaults persists all active settings,
        including run overrides. Run-only edits reset when stopped.
      </small>
      {values.autonomyLevel && values.autonomyLevel !== agent.autonomyLevel && (
        <strong>Changing permission affects exits for all open positions.</strong>
      )}
      {agent.runOverride && (
        <details>
          <summary>Full settings if saved</summary>
          <Review values={{ ...settings(agent), ...values }} />
        </details>
      )}
      <div className="ag-actions">
        {cancel && <button onClick={cancel}>Back to editing</button>}
        {agent.status === "running" && !values.status && (
          <button className="ag-primary" disabled={busy || !changed} onClick={() => apply("run")}>
            Apply to this run
          </button>
        )}
        <button disabled={busy || (!changed && !agent.runOverride)} onClick={() => apply("default")}>
          Save as default
        </button>
      </div>
      {msg && <div role="alert">{msg}</div>}
    </div>
  );
}
