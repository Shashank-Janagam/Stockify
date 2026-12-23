import React, { useState } from "react";

const HOST = import.meta.env.VITE_HOST_ADDRESS || "";

const AGENT_TYPES = [
  { id: "adaptive", label: "Adaptive Trading", desc: "Selects suitable strategies by market regime" },
  { id: "momentum", label: "Momentum", desc: "Strong trends, breakouts & momentum" },
  { id: "fundamental", label: "Fundamental", desc: "Financials, valuations & long-term value" },
  { id: "news_sentiment", label: "News & Sentiment", desc: "Corporate announcements & sentiment shifts" },
  { id: "quant", label: "Quant", desc: "Backtested quantitative signals" },
  { id: "portfolio", label: "Portfolio Mgmt", desc: "Allocation, diversification & rebalancing" },
  { id: "risk", label: "Risk Mgmt", desc: "Monitors exposure, volatility & drawdown" },
];

const AUTONOMY_LEVELS = [
  { id: "research_only", label: "Research & recommendations only" },
  { id: "user_approval", label: "Execute with user approval" },
  { id: "autonomous", label: "Autonomous paper trading" },
];

interface CreateAgentCardProps {
  defaults?: any;
  onAction?: (prompt: string) => void;
}

export const CreateAgentCard: React.FC<CreateAgentCardProps> = ({ defaults = {}, onAction }) => {
  const [name, setName] = useState<string>(defaults.name || "Nifty Alpha");
  const [agentType, setAgentType] = useState<string>(defaults.agentType || "adaptive");
  const [virtualCapital, setVirtualCapital] = useState<number>(Number(defaults.virtualCapital || 100000));
  const [objective, setObjective] = useState<string>(defaults.objective || "Capital growth");
  const [riskTolerance, setRiskTolerance] = useState<string>(defaults.riskTolerance || "moderate");
  const [marketUniverse, setMarketUniverse] = useState<string>(defaults.marketUniverse || "NIFTY 50");
  const [dailyLossLimitPct, setDailyLossLimitPct] = useState<number>(Number(defaults.dailyLossLimitPct || 2));
  const [maxOpenPositions, setMaxOpenPositions] = useState<number>(Number(defaults.maxOpenPositions || 5));
  const [autonomyLevel, setAutonomyLevel] = useState<string>(defaults.autonomyLevel || "autonomous");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createdAgent, setCreatedAgent] = useState<any>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(`${HOST}/api/agents`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          name,
          agentType,
          virtualCapital,
          objective,
          riskTolerance,
          marketUniverse,
          dailyLossLimitPct,
          maxOpenPositions,
          autonomyLevel,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.message || "Failed to create agent");
      } else {
        setCreatedAgent(data.agent);
      }
    } catch (err: any) {
      setError(err.message || "Network error");
    } finally {
      setSubmitting(false);
    }
  };

  if (createdAgent) {
    return (
      <div className="aegis-card" style={{ padding: "18px", borderRadius: "14px", border: "1px solid var(--border-color, #e2e8f0)", background: "var(--card-bg, #fff)", margin: "8px 0 12px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "10px" }}>
          <div>
            <div style={{ fontSize: "15px", fontWeight: 700 }}>{createdAgent.name}</div>
            <div style={{ fontSize: "12px", color: "#64748b" }}>
              {createdAgent.agentType.replace("_", " ")} · Budget ₹{Number(createdAgent.virtualCapital).toLocaleString("en-IN")} · Running
            </div>
          </div>
          <span style={{ fontSize: "11px", fontWeight: 600, padding: "4px 10px", borderRadius: "999px", background: "#dcfce7", color: "#15803d" }}>
            Active
          </span>
        </div>
        <div style={{ display: "flex", gap: "8px", marginTop: "12px" }}>
          <button
            type="button"
            onClick={() => onAction?.(`show my agents`)}
            style={{ padding: "7px 14px", borderRadius: "8px", border: "none", background: "#0f172a", color: "#fff", fontSize: "12px", fontWeight: 600, cursor: "pointer" }}
          >
            View My Agents
          </button>
          <button
            type="button"
            onClick={() => onAction?.(`run agent ${createdAgent.name}`)}
            style={{ padding: "7px 14px", borderRadius: "8px", border: "1px solid #cbd5e1", background: "transparent", fontSize: "12px", fontWeight: 600, cursor: "pointer" }}
          >
            Run First Cycle
          </button>
        </div>
      </div>
    );
  }

  return (
    <form
      onSubmit={handleSubmit}
      style={{
        padding: "18px",
        borderRadius: "14px",
        border: "1px solid var(--border-color, #e2e8f0)",
        background: "var(--card-bg, #fff)",
        margin: "8px 0 12px",
        maxWidth: "640px",
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "14px" }}>
        <div>
          <h4 style={{ margin: 0, fontSize: "16px", fontWeight: 700 }}>Create an AEGIS Agent</h4>
          <p style={{ margin: "2px 0 0", fontSize: "12px", color: "#64748b" }}>
            Goal-driven autonomous paper-trading agent with deterministic risk guardrails
          </p>
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px", marginBottom: "12px" }}>
        <div>
          <label style={{ display: "block", fontSize: "11px", fontWeight: 600, marginBottom: "4px", color: "#475569" }}>Agent Name</label>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            style={{ width: "100%", padding: "8px 10px", borderRadius: "8px", border: "1px solid #cbd5e1", fontSize: "13px" }}
          />
        </div>
        <div>
          <label style={{ display: "block", fontSize: "11px", fontWeight: 600, marginBottom: "4px", color: "#475569" }}>Trading Budget (₹)</label>
          <input
            type="number"
            min={1000}
            step={1000}
            value={virtualCapital}
            onChange={(e) => setVirtualCapital(Number(e.target.value))}
            style={{ width: "100%", padding: "8px 10px", borderRadius: "8px", border: "1px solid #cbd5e1", fontSize: "13px" }}
          />
          <small style={{display:"block",marginTop:4}}>Spending limit. Orders also require available wallet funds. No upfront deduction.</small>
        </div>
      </div>

      <div style={{ marginBottom: "12px" }}>
        <label style={{ display: "block", fontSize: "11px", fontWeight: 600, marginBottom: "6px", color: "#475569" }}>Agent Type</label>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
          {AGENT_TYPES.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setAgentType(t.id)}
              title={t.desc}
              style={{
                padding: "6px 11px",
                borderRadius: "999px",
                border: agentType === t.id ? "1px solid #0f172a" : "1px solid #cbd5e1",
                background: agentType === t.id ? "#0f172a" : "transparent",
                color: agentType === t.id ? "#fff" : "inherit",
                fontSize: "12px",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px", marginBottom: "12px" }}>
        <div>
          <label style={{ display: "block", fontSize: "11px", fontWeight: 600, marginBottom: "4px", color: "#475569" }}>
            Investment Objective{" "}
            <button
              type="button"
              onClick={() => {
                setObjective("Monitor my holdings and protect/rebalance positions");
                setMarketUniverse("MY HOLDINGS");
              }}
              style={{ marginLeft: "6px", fontSize: "10px", fontWeight: 700, padding: "1px 6px", borderRadius: "999px", border: "1px solid #cbd5e1", background: "#f8fafc", cursor: "pointer" }}
            >
              Use: Monitor my holdings
            </button>
          </label>
          <input
            value={objective}
            onChange={(e) => setObjective(e.target.value)}
            style={{ width: "100%", padding: "8px 10px", borderRadius: "8px", border: "1px solid #cbd5e1", fontSize: "13px" }}
          />
        </div>
        <div>
          <label style={{ display: "block", fontSize: "11px", fontWeight: 600, marginBottom: "4px", color: "#475569" }}>Market Universe / Sector</label>
          <select
            value={marketUniverse}
            onChange={(e) => setMarketUniverse(e.target.value)}
            style={{ width: "100%", padding: "8px 10px", borderRadius: "8px", border: "1px solid #cbd5e1", fontSize: "13px" }}
          >
            <option value="NIFTY 50">NIFTY 50 (All 50 Stocks)</option>
            <option value="MY HOLDINGS">My Holdings (Monitor & Act)</option>
            <option value="BANK NIFTY">Sector: BANK NIFTY</option>
            <option value="NIFTY IT">Sector: NIFTY IT</option>
            <option value="NIFTY PHARMA">Sector: NIFTY PHARMA</option>
            <option value="NIFTY AUTO">Sector: NIFTY AUTO</option>
            <option value="NIFTY ENERGY">Sector: NIFTY ENERGY</option>
            <option value="NIFTY FMCG">Sector: NIFTY FMCG</option>
            <option value="NIFTY METAL">Sector: NIFTY METAL</option>
          </select>
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1.4fr 1fr 1fr", gap: "12px", marginBottom: "12px" }}>
        <div>
          <label style={{ display: "block", fontSize: "11px", fontWeight: 600, marginBottom: "4px", color: "#475569" }}>Risk Tolerance</label>
          <div style={{ display: "flex", gap: "4px" }}>
            {["conservative", "moderate", "aggressive"].map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setRiskTolerance(r)}
                style={{
                  flex: 1,
                  padding: "6px 4px",
                  borderRadius: "6px",
                  border: riskTolerance === r ? "1px solid #0f172a" : "1px solid #cbd5e1",
                  background: riskTolerance === r ? "#0f172a" : "transparent",
                  color: riskTolerance === r ? "#fff" : "inherit",
                  fontSize: "11px",
                  fontWeight: 600,
                  textTransform: "capitalize",
                  cursor: "pointer",
                }}
              >
                {r}
              </button>
            ))}
          </div>
        </div>
        <div>
          <label style={{ display: "block", fontSize: "11px", fontWeight: 600, marginBottom: "4px", color: "#475569" }}>
            Daily Loss Limit ({dailyLossLimitPct}%)
          </label>
          <input
            type="range"
            min={0.5}
            max={10}
            step={0.5}
            value={dailyLossLimitPct}
            onChange={(e) => setDailyLossLimitPct(Number(e.target.value))}
            style={{ width: "100%", marginTop: "6px" }}
          />
        </div>
        <div>
          <label style={{ display: "block", fontSize: "11px", fontWeight: 600, marginBottom: "4px", color: "#475569" }}>Max Open Positions</label>
          <input
            type="number"
            min={1}
            max={20}
            value={maxOpenPositions}
            onChange={(e) => setMaxOpenPositions(Number(e.target.value))}
            style={{ width: "100%", padding: "7px 10px", borderRadius: "8px", border: "1px solid #cbd5e1", fontSize: "13px" }}
          />
        </div>
      </div>

      <div style={{ marginBottom: "14px" }}>
        <label style={{ display: "block", fontSize: "11px", fontWeight: 600, marginBottom: "6px", color: "#475569" }}>Autonomy Level</label>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
          {AUTONOMY_LEVELS.map((lvl) => (
            <button
              key={lvl.id}
              type="button"
              onClick={() => setAutonomyLevel(lvl.id)}
              style={{
                padding: "7px 11px",
                borderRadius: "8px",
                border: autonomyLevel === lvl.id ? "1px solid #0f172a" : "1px solid #cbd5e1",
                background: autonomyLevel === lvl.id ? "#f1f5f9" : "transparent",
                fontSize: "12px",
                fontWeight: autonomyLevel === lvl.id ? 700 : 500,
                cursor: "pointer",
              }}
            >
              {lvl.label}
            </button>
          ))}
        </div>
      </div>

      {error && <div style={{ color: "#dc2626", fontSize: "12px", marginBottom: "8px" }}>{error}</div>}

      <button
        type="submit"
        disabled={submitting}
        style={{
          width: "100%",
          padding: "10px 16px",
          borderRadius: "10px",
          border: "none",
          background: "#0f172a",
          color: "#fff",
          fontSize: "13px",
          fontWeight: 700,
          cursor: submitting ? "wait" : "pointer",
        }}
      >
        {submitting ? "Launching Agent..." : "Launch AEGIS Agent"}
      </button>
    </form>
  );
};
