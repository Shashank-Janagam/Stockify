import AgentStatus from "./AgentStatus";
import React, { useState, useEffect, useCallback } from "react";
import { useWebSocket } from "../../context/WebSocketContext";
import { ResponsiveContainer, ComposedChart, Area, Line, XAxis, YAxis, Tooltip, CartesianGrid } from "recharts";

const HOST = import.meta.env.VITE_HOST_ADDRESS || "";

const PHASE_COLORS: Record<string, { border: string; bg: string; text: string; label: string }> = {
  perception: { border: "#3b82f6", bg: "#dbeafe", text: "#1d4ed8", label: "Perception" },
  reasoning: { border: "#8b5cf6", bg: "#ede9fe", text: "#6d28d9", label: "Reasoning" },
  planning: { border: "#f59e0b", bg: "#fef3c7", text: "#b45309", label: "Planning" },
  validation: { border: "#10b981", bg: "#d1fae5", text: "#047857", label: "Risk Validation" },
  execution: { border: "#059669", bg: "#dcfce7", text: "#15803d", label: "Execution" },
  evaluation: { border: "#64748b", bg: "#f1f5f9", text: "#334155", label: "Evaluation" },
};

const STATUS_BADGE: Record<string, { bg: string; color: string; label: string }> = {
  running: { bg: "#dcfce7", color: "#15803d", label: "Running" },
  monitoring: { bg: "#dbeafe", color: "#1d4ed8", label: "Monitoring" },
  paused: { bg: "#fef3c7", color: "#b45309", label: "Paused" },
  stopped: { bg: "#fee2e2", color: "#b91c1c", label: "Stopped" },
};

interface AgentWorkspaceViewProps {
  agentId: string;
  onBackToChat: () => void;
  onAgentsChanged?: () => void;
}

export const AgentWorkspaceView: React.FC<AgentWorkspaceViewProps> = ({
  agentId,
  onBackToChat,
  onAgentsChanged,
}) => {
  const [agent, setAgent] = useState<any>(null);
  const [activity, setActivity] = useState<any[]>([]);
  const [approvals, setApprovals] = useState<any[]>([]);
  const [monitors, setMonitors] = useState<any[]>([]);
  const [watchedSymbols, setWatchedSymbols] = useState<string[]>([]);
  const [livePrices, setLivePrices] = useState<Record<string, { price: number; percent: number }>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [cmdInput, setCmdInput] = useState("");
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [showEditConfig, setShowEditConfig] = useState(false);
  const [editForm, setEditForm] = useState<any>({});
  const [selectedStock, setSelectedStock] = useState<string | null>(null);
  const [stockIndicators, setStockIndicators] = useState<any>(null);
  const [loadingIndicators, setLoadingIndicators] = useState(false);
  const { lastMessage, subscribe, unsubscribe } = useWebSocket();

  const loadAgent = useCallback(async () => {
    try {
      const res = await fetch(`${HOST}/api/agents/${agentId}`, { credentials: "include" });
      if (!res.ok) return;
      const data = await res.json();
      if (data.success) {
        setAgent(data.agent);
        setActivity(data.activity || []);
        setApprovals(data.approvals || []);
        setMonitors(data.monitors || []);
        setWatchedSymbols(data.watchedSymbols || []);
        if (Array.isArray(data.liveQuotes)) {
          setLivePrices((prev) => {
            const next = { ...prev };
            for (const q of data.liveQuotes) {
              if (q?.symbol && q.price > 0) {
                next[q.symbol] = { price: Number(q.price), percent: Number(q.percent || 0) };
              }
            }
            return next;
          });
        }
      }
    } finally {
      setLoading(false);
    }
  }, [agentId]);

  useEffect(() => {
    setLoading(true);
    loadAgent();
  }, [loadAgent]);

  // Auto-refresh while active
  useEffect(() => {
    if (!agent || agent.status === "stopped") return;
    const timer = setInterval(loadAgent, 8000);
    return () => clearInterval(timer);
  }, [agent?.status, loadAgent]);

  // Live refresh selected stock indicators after each minute closes
  useEffect(() => {
    if (!selectedStock) return;
    let active = true;
    const refreshInd = async () => {
      try {
        const res = await fetch(`${HOST}/api/agents/${agentId}/indicators/${encodeURIComponent(selectedStock)}`, {
          credentials: "include",
        });
        const data = await res.json();
        if (active && data.success && data.indicators) {
          setStockIndicators(data.indicators);
        }
      } catch { /* ignore */ }
    };
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      timer = setTimeout(async () => {
        await refreshInd();
        if (active) schedule();
      }, 62000 - Date.now() % 60000);
    };
    schedule();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [selectedStock, agentId]);

  // Subscribe to WebSocket live ticks for all watched symbols & positions
  useEffect(() => {
    const syms = new Set<string>(watchedSymbols);
    for (const p of agent?.positions || []) {
      if (p?.symbol) syms.add(p.symbol);
    }
    const list = Array.from(syms);
    list.forEach((s) => subscribe("STOCK_LIVE", { symbol: s, interval: "1m" }));
    return () => {
      list.forEach((s) => unsubscribe("STOCK_LIVE", { symbol: s, interval: "1m" }));
    };
  }, [watchedSymbols.join(","), (agent?.positions || []).map((p: any) => p.symbol).join(",")]);

  // Apply incoming TICK_PRICE updates immediately to livePrices & open positions
  useEffect(() => {
    if (!lastMessage || lastMessage.type !== "TICK_PRICE") return;
    const clean = String(lastMessage.symbol || "").replace(/\.(NS|BO)$/i, "").toUpperCase();
    const { price, percent } = lastMessage.data || {};
    if (!clean || price == null) return;
    const numPrice = Number(price);
    const numPct = Number(percent || 0);

    setLivePrices((prev) => ({ ...prev, [clean]: { price: numPrice, percent: numPct } }));
    setAgent((prev: any) => {
      if (!prev || !Array.isArray(prev.positions)) return prev;
      let changed = false;
      const nextPositions = prev.positions.map((p: any) => {
        const pClean = String(p.symbol || "").replace(/\.(NS|BO)$/i, "").toUpperCase();
        if (pClean === clean) {
          changed = true;
          return { ...p, currentPrice: numPrice };
        }
        return p;
      });
      if (!changed) return prev;
      const invested = nextPositions.reduce(
        (sum: number, p: any) => sum + Number(p.quantity || 0) * Number(p.currentPrice || p.avgPrice || 0),
        0
      );
      const totalValue = Number(prev.cashBalance || 0) + invested;
      const vCap = Number(prev.virtualCapital || 100000);
      const pnl = totalValue - vCap;
      const pnlPercent = vCap > 0 ? (pnl / vCap) * 100 : 0;
      return { ...prev, positions: nextPositions, totalValue, pnl, pnlPercent };
    });
  }, [lastMessage]);

  const handleStatusChange = async (nextStatus: string) => {
    setBusy(true);
    setStatusNote(null);
    try {
      const res = await fetch(`${HOST}/api/agents/${agentId}/status`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ status: nextStatus }),
      });
      const data = await res.json();
      if (data.success) {
        setStatusNote(`Agent status updated to ${nextStatus}.`);
        await loadAgent();
        onAgentsChanged?.();
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRunCycle = async () => {
    setBusy(true);
    setStatusNote("Running autonomous Perception → Execution cycle...");
    try {
      const res = await fetch(`${HOST}/api/agents/${agentId}/run`, {
        method: "POST",
        credentials: "include",
      });
      if (res.ok) {
        setStatusNote("Autonomous cycle completed.");
        await loadAgent();
        onAgentsChanged?.();
      } else {
        const d = await res.json().catch(() => ({}));
        setStatusNote(d.message || "Failed to run cycle.");
      }
    } finally {
      setBusy(false);
    }
  };

  const handleCommand = async (promptOverride?: string) => {
    const prompt = (promptOverride ?? cmdInput).trim();
    if (!prompt || busy) return;
    setBusy(true);
    setStatusNote(null);
    try {
      const res = await fetch(`${HOST}/api/agents/${agentId}/command`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ prompt }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setCmdInput("");
        setStatusNote(data.message || "Agent updated.");
        await loadAgent();
        onAgentsChanged?.();
      } else {
        setStatusNote(data.message || "Could not apply command.");
      }
    } finally {
      setBusy(false);
    }
  };

  const handleApproval = async (approvalId: string, decision: "approve" | "reject") => {
    setBusy(true);
    try {
      await fetch(`${HOST}/api/agents/${agentId}/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ approvalId, decision }),
      });
      await loadAgent();
      onAgentsChanged?.();
    } finally {
      setBusy(false);
    }
  };

  const handleSelectStock = async (sym: string) => {
    const clean = sym.replace(/\.(NS|BO)$/i, "").toUpperCase();
    if (selectedStock === clean) {
      setSelectedStock(null);
      setStockIndicators(null);
      return;
    }
    setSelectedStock(clean);
    setLoadingIndicators(true);
    setStockIndicators(null);
    try {
      const res = await fetch(`${HOST}/api/agents/${agentId}/indicators/${encodeURIComponent(clean)}`, {
        credentials: "include",
      });
      const data = await res.json();
      if (data.success && data.indicators) {
        setStockIndicators(data.indicators);
      }
    } catch {
      setStockIndicators(null);
    } finally {
      setLoadingIndicators(false);
    }
  };

  if (loading && !agent) {
    return (
      <div style={{ padding: "32px", maxWidth: "960px", margin: "0 auto", color: "#64748b", fontSize: "14px" }}>
        Loading agent workspace...
      </div>
    );
  }

  if (!agent) {
    return (
      <div style={{ padding: "32px", maxWidth: "960px", margin: "0 auto" }}>
        <p style={{ color: "#ef4444" }}>Agent not found.</p>
        <button onClick={onBackToChat} style={{ padding: "8px 14px", borderRadius: "8px", border: "1px solid #cbd5e1", cursor: "pointer" }}>
          Back to Chat
        </button>
      </div>
    );
  }

  const st = STATUS_BADGE[agent.status] || STATUS_BADGE.paused;
  const pnlPct = Number(agent.pnlPercent || 0);
  const isPos = pnlPct >= 0;
  const positions = Array.isArray(agent.positions) ? agent.positions : [];
  const tradeLogs = activity.filter((a) => a.phase === "execution");

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", position: "relative", zIndex: 2 }}>
      {/* Scrollable Workspace Content */}
      <div style={{ flex: 1, overflowY: "auto", padding: "24px 28px 16px" }}>
        <div style={{ maxWidth: "980px", margin: "0 auto", display: "flex", flexDirection: "column", gap: "18px" }}>
          {/* Top Header */}
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "16px", flexWrap: "wrap", padding: "18px 20px", borderRadius: "14px", border: "1px solid var(--border-light, rgba(148,163,184,0.22))", background: "var(--bg-card, rgba(255,255,255,0.92))" }}>
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
                <button
                  type="button"
                  onClick={onBackToChat}
                  style={{ padding: "4px 10px", borderRadius: "6px", border: "1px solid var(--border-light, #cbd5e1)", background: "transparent", color: "inherit", fontSize: "12px", cursor: "pointer" }}
                >
                  ← Chat
                </button>
                <h2 style={{ margin: 0, fontSize: "20px", fontWeight: 700 }}>{agent.name}</h2>
                <span style={{ fontSize: "11px", fontWeight: 700, padding: "3px 10px", borderRadius: "999px", background: st.bg, color: st.color }}>
                  {st.label}
                </span>
                <span style={{ fontSize: "11px", fontWeight: 600, padding: "3px 9px", borderRadius: "999px", background: "rgba(99,102,241,0.12)", color: "#6366f1" }}>
                  {String(agent.agentType || "adaptive").replace("_", " ")}
                </span>
                <span style={{ fontSize: "11px", fontWeight: 600, padding: "3px 9px", borderRadius: "999px", background: "rgba(16,185,129,0.12)", color: "#059669" }}>
                  {agent.autonomyLevel === "autonomous" ? "Autonomous" : agent.autonomyLevel === "research_only" ? "Research Only" : "User Approval"}
                </span>
              </div>
              <div style={{ fontSize: "12.5px", color: "#64748b", marginTop: "8px" }}>
                <strong>Objective:</strong> {agent.objective} · <strong>Universe:</strong> {agent.marketUniverse} · <strong>Risk:</strong> {agent.riskTolerance} · <strong>Loss Limit:</strong> {agent.dailyLossLimitPct}% · <strong>Max Pos:</strong> {agent.maxOpenPositions}
              </div>
              <AgentStatus agent={agent} />
            </div>

            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
              <button
                type="button"
                onClick={() => {
                  setEditForm({
                    name: agent.name,
                    agentType: agent.agentType,
                    virtualCapital: agent.virtualCapital,
                    objective: agent.objective,
                    riskTolerance: agent.riskTolerance,
                    marketUniverse: agent.marketUniverse,
                    dailyLossLimitPct: agent.dailyLossLimitPct,
                    maxOpenPositions: agent.maxOpenPositions,
                    autonomyLevel: agent.autonomyLevel,
                  });
                  setShowEditConfig((v) => !v);
                }}
                style={{ padding: "7px 13px", borderRadius: "8px", border: "1px solid #cbd5e1", background: showEditConfig ? "#0f172a" : "transparent", color: showEditConfig ? "#fff" : "inherit", fontSize: "12px", fontWeight: 600, cursor: "pointer" }}
              >
                {showEditConfig ? "Close Config" : "Edit Config"}
              </button>
              <button
                type="button"
                disabled={busy || agent.status === "stopped"}
                onClick={handleRunCycle}
                style={{ padding: "7px 13px", borderRadius: "8px", border: "none", background: "#0f172a", color: "#fff", fontSize: "12px", fontWeight: 600, cursor: "pointer" }}
              >
                {busy ? "Working..." : "Run Cycle Now"}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => handleStatusChange(agent.status === "running" ? "paused" : "running")}
                style={{ padding: "7px 13px", borderRadius: "8px", border: "1px solid #cbd5e1", background: "transparent", color: "inherit", fontSize: "12px", fontWeight: 600, cursor: "pointer" }}
              >
                {agent.status === "running" ? "Pause" : "Start"}
              </button>
              <button
                type="button"
                disabled={busy || agent.status === "stopped"}
                onClick={() => handleStatusChange("stopped")}
                style={{ padding: "7px 13px", borderRadius: "8px", border: "1px solid #fecaca", background: "#fef2f2", color: "#b91c1c", fontSize: "12px", fontWeight: 600, cursor: "pointer" }}
              >
                Kill Switch
              </button>
            </div>
          </div>

          {/* Dynamic Edit All Parameters Panel */}
          {showEditConfig && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setBusy(true);
                setStatusNote(null);
                try {
                  const res = await fetch(`${HOST}/api/agents/${agentId}`, {
                    method: "PATCH",
                    headers: { "Content-Type": "application/json" },
                    credentials: "include",
                    body: JSON.stringify(editForm),
                  });
                  const d = await res.json();
                  if (res.ok && d.success) {
                    setStatusNote("All agent parameters updated.");
                    setShowEditConfig(false);
                    await loadAgent();
                    onAgentsChanged?.();
                  } else {
                    setStatusNote(d.message || "Failed to update parameters.");
                  }
                } finally {
                  setBusy(false);
                }
              }}
              style={{ padding: "16px", borderRadius: "12px", border: "1px solid var(--border-light, rgba(148,163,184,0.3))", background: "var(--bg-card, rgba(255,255,255,0.96))", display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: "10px" }}
            >
              <div>
                <label style={{ display: "block", fontSize: "11px", fontWeight: 600, color: "#64748b", marginBottom: "3px" }}>Name</label>
                <input value={editForm.name || ""} onChange={(e) => setEditForm({ ...editForm, name: e.target.value })} style={{ width: "100%", padding: "6px 8px", borderRadius: "7px", border: "1px solid #cbd5e1", fontSize: "12px", background: "transparent", color: "inherit" }} />
              </div>
              <div>
                <label style={{ display: "block", fontSize: "11px", fontWeight: 600, color: "#64748b", marginBottom: "3px" }}>Agent Type</label>
                <select value={editForm.agentType || "adaptive"} onChange={(e) => setEditForm({ ...editForm, agentType: e.target.value })} style={{ width: "100%", padding: "6px 8px", borderRadius: "7px", border: "1px solid #cbd5e1", fontSize: "12px", background: "transparent", color: "inherit" }}>
                  <option value="adaptive">Adaptive</option>
                  <option value="momentum">Momentum</option>
                  <option value="fundamental">Fundamental</option>
                  <option value="news_sentiment">News & Sentiment</option>
                  <option value="quant">Quant</option>
                  <option value="portfolio">Portfolio Mgmt</option>
                  <option value="risk">Risk Mgmt</option>
                </select>
              </div>
              <div>
                <label style={{ display: "block", fontSize: "11px", fontWeight: 600, color: "#64748b", marginBottom: "3px" }}>Universe / Sector</label>
                <select value={editForm.marketUniverse || "NIFTY 50"} onChange={(e) => setEditForm({ ...editForm, marketUniverse: e.target.value })} style={{ width: "100%", padding: "6px 8px", borderRadius: "7px", border: "1px solid #cbd5e1", fontSize: "12px", background: "transparent", color: "inherit" }}>
                  <option value="NIFTY 50">NIFTY 50 (All 50)</option>
                  <option value="MY HOLDINGS">My Holdings</option>
                  <option value="BANK NIFTY">BANK NIFTY</option>
                  <option value="NIFTY IT">NIFTY IT</option>
                  <option value="NIFTY PHARMA">NIFTY PHARMA</option>
                  <option value="NIFTY AUTO">NIFTY AUTO</option>
                  <option value="NIFTY ENERGY">NIFTY ENERGY</option>
                  <option value="NIFTY FMCG">NIFTY FMCG</option>
                  <option value="NIFTY METAL">NIFTY METAL</option>
                </select>
              </div>
              <div>
                <label style={{ display: "block", fontSize: "11px", fontWeight: 600, color: "#64748b", marginBottom: "3px" }}>Risk Tolerance</label>
                <select value={editForm.riskTolerance || "moderate"} onChange={(e) => setEditForm({ ...editForm, riskTolerance: e.target.value })} style={{ width: "100%", padding: "6px 8px", borderRadius: "7px", border: "1px solid #cbd5e1", fontSize: "12px", background: "transparent", color: "inherit" }}>
                  <option value="conservative">Conservative</option>
                  <option value="moderate">Moderate</option>
                  <option value="aggressive">Aggressive</option>
                </select>
              </div>
              <div>
                <label style={{ display: "block", fontSize: "11px", fontWeight: 600, color: "#64748b", marginBottom: "3px" }}>Autonomy Level</label>
                <select value={editForm.autonomyLevel || "autonomous"} onChange={(e) => setEditForm({ ...editForm, autonomyLevel: e.target.value })} style={{ width: "100%", padding: "6px 8px", borderRadius: "7px", border: "1px solid #cbd5e1", fontSize: "12px", background: "transparent", color: "inherit" }}>
                  <option value="autonomous">Autonomous</option>
                  <option value="user_approval">User Approval</option>
                  <option value="research_only">Research Only</option>
                </select>
              </div>
              <div>
                <label style={{ display: "block", fontSize: "11px", fontWeight: 600, color: "#64748b", marginBottom: "3px" }}>Trading Budget (₹)</label>
                <input type="number" min={1000} step={1000} value={editForm.virtualCapital || 100000} onChange={(e) => setEditForm({ ...editForm, virtualCapital: Number(e.target.value) })} style={{ width: "100%", padding: "6px 8px", borderRadius: "7px", border: "1px solid #cbd5e1", fontSize: "12px", background: "transparent", color: "inherit" }} />
                <small style={{display:"block",marginTop:4}}>Spending limit. Orders also require available wallet funds. No upfront deduction.</small>
              </div>
              <div>
                <label style={{ display: "block", fontSize: "11px", fontWeight: 600, color: "#64748b", marginBottom: "3px" }}>Daily Loss Limit (%)</label>
                <input type="number" min={0.5} max={20} step={0.5} value={editForm.dailyLossLimitPct || 2} onChange={(e) => setEditForm({ ...editForm, dailyLossLimitPct: Number(e.target.value) })} style={{ width: "100%", padding: "6px 8px", borderRadius: "7px", border: "1px solid #cbd5e1", fontSize: "12px", background: "transparent", color: "inherit" }} />
              </div>
              <div>
                <label style={{ display: "block", fontSize: "11px", fontWeight: 600, color: "#64748b", marginBottom: "3px" }}>Max Open Positions</label>
                <input type="number" min={1} max={25} value={editForm.maxOpenPositions || 5} onChange={(e) => setEditForm({ ...editForm, maxOpenPositions: Number(e.target.value) })} style={{ width: "100%", padding: "6px 8px", borderRadius: "7px", border: "1px solid #cbd5e1", fontSize: "12px", background: "transparent", color: "inherit" }} />
              </div>
              <div style={{ gridColumn: "1 / -1", display: "flex", gap: "8px", alignItems: "flex-end" }}>
                <div style={{ flex: 1 }}>
                  <label style={{ display: "block", fontSize: "11px", fontWeight: 600, color: "#64748b", marginBottom: "3px" }}>Objective</label>
                  <input value={editForm.objective || ""} onChange={(e) => setEditForm({ ...editForm, objective: e.target.value })} style={{ width: "100%", padding: "6px 8px", borderRadius: "7px", border: "1px solid #cbd5e1", fontSize: "12px", background: "transparent", color: "inherit" }} />
                </div>
                <button type="submit" disabled={busy} style={{ padding: "7px 16px", borderRadius: "8px", border: "none", background: "#059669", color: "#fff", fontSize: "12px", fontWeight: 700, cursor: "pointer" }}>
                  Save Parameters
                </button>
              </div>
            </form>
          )}

          {/* KPI Strip */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: "12px" }}>
            {[
              { label: "Trading Budget", val: `₹${Number(agent.virtualCapital || 0).toLocaleString("en-IN")}` },
              { label: "Total Value", val: `₹${Number(agent.totalValue || 0).toLocaleString("en-IN")}` },
              { label: "Remaining Budget", val: `₹${Number(agent.cashBalance || 0).toLocaleString("en-IN")}` },
              {
                label: "Total P&L",
                val: `${isPos ? "+" : ""}₹${Number(agent.pnl || 0).toLocaleString("en-IN")} (${isPos ? "+" : ""}${pnlPct.toFixed(2)}%)`,
                color: isPos ? "#059669" : "#dc2626",
              },
              { label: "Open Positions", val: `${positions.length} / ${agent.maxOpenPositions}` },
            ].map((kpi) => (
              <div key={kpi.label} style={{ padding: "12px 14px", borderRadius: "12px", border: "1px solid var(--border-light, rgba(148,163,184,0.22))", background: "var(--bg-card, rgba(255,255,255,0.92))" }}>
                <div style={{ fontSize: "11px", color: "#64748b", fontWeight: 600 }}>{kpi.label}</div>
                <div style={{ fontSize: "15px", fontWeight: 700, marginTop: "4px", color: kpi.color || "inherit" }}>{kpi.val}</div>
              </div>
            ))}
          </div>

          {/* Pending Approvals */}
          {approvals.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
              {approvals.map((app) => (
                <div key={app.id} style={{ padding: "12px 14px", borderRadius: "10px", background: "#fffbeb", border: "1px solid #fde68a", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
                  <div>
                    <div style={{ fontSize: "13px", fontWeight: 700, color: "#92400e" }}>
                      Pending Approval: {app.side} {app.quantity} {app.symbol} @ ₹{Number(app.price).toLocaleString("en-IN")}
                    </div>
                    <div style={{ fontSize: "12px", color: "#78350f" }}>{app.rationale}</div>
                  </div>
                  <div style={{ display: "flex", gap: "8px" }}>
                    <button onClick={() => handleApproval(app.id, "approve")} disabled={busy} style={{ padding: "6px 12px", borderRadius: "7px", border: "none", background: "#059669", color: "#fff", fontSize: "12px", fontWeight: 600, cursor: "pointer" }}>
                      Approve
                    </button>
                    <button onClick={() => handleApproval(app.id, "reject")} disabled={busy} style={{ padding: "6px 12px", borderRadius: "7px", border: "1px solid #fca5a5", background: "#fff", color: "#b91c1c", fontSize: "12px", fontWeight: 600, cursor: "pointer" }}>
                      Reject
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Grid: Monitoring + Positions/Trades */}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "16px" }}>
            {/* What it is monitoring */}
            <div style={{ padding: "16px", borderRadius: "12px", border: "1px solid var(--border-light, rgba(148,163,184,0.22))", background: "var(--bg-card, rgba(255,255,255,0.92))" }}>
              <div style={{ fontSize: "14px", fontWeight: 700, marginBottom: "10px" }}>
                Monitoring ({agent.marketUniverse})
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", marginBottom: "12px" }}>
                {watchedSymbols.map((sym) => {
                  const clean = sym.replace(".NS", "");
                  const lp = livePrices[clean];
                  const isUp = (lp?.percent || 0) >= 0;
                  const isSel = selectedStock === clean;
                  return (
                    <button
                      key={sym}
                      type="button"
                      onClick={() => handleSelectStock(sym)}
                      title="Click to view live technical indicator values"
                      style={{
                        fontSize: "11px",
                        fontWeight: 600,
                        padding: "4px 9px",
                        borderRadius: "999px",
                        border: isSel ? "1.5px solid #2563eb" : "1px solid transparent",
                        background: isSel ? "rgba(37,99,235,0.18)" : "rgba(59,130,246,0.1)",
                        color: "#2563eb",
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "5px",
                        cursor: "pointer",
                      }}
                    >
                      <span>{clean}</span>
                      {lp && (
                        <span style={{ color: isUp ? "#059669" : "#dc2626", fontWeight: 700 }}>
                          ₹{lp.price.toFixed(2)} ({isUp ? "+" : ""}{lp.percent.toFixed(2)}%)
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              {selectedStock && (
                <div style={{ marginBottom: "12px", padding: "10px 12px", borderRadius: "10px", border: "1px solid rgba(59,130,246,0.28)", background: "rgba(59,130,246,0.06)" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px" }}>
                    <div style={{ fontSize: "12.5px", fontWeight: 700 }}>
                      {selectedStock} Indicators
                      {stockIndicators?.signal && (
                        <span style={{ marginLeft: "8px", fontSize: "10px", fontWeight: 700, padding: "2px 7px", borderRadius: "999px", background: stockIndicators.signal === "OVERSOLD" || stockIndicators.signal === "BULLISH_CROSS" ? "#dcfce7" : stockIndicators.signal === "OVERBOUGHT" || stockIndicators.signal === "BEARISH_CROSS" ? "#fee2e2" : "#e2e8f0", color: stockIndicators.signal === "OVERSOLD" || stockIndicators.signal === "BULLISH_CROSS" ? "#15803d" : stockIndicators.signal === "OVERBOUGHT" || stockIndicators.signal === "BEARISH_CROSS" ? "#b91c1c" : "#334155" }}>
                          {stockIndicators.signal}
                        </span>
                      )}
                    </div>
                    <button type="button" onClick={() => { setSelectedStock(null); setStockIndicators(null); }} style={{ border: "none", background: "transparent", color: "#64748b", cursor: "pointer", fontWeight: 700 }}>×</button>
                  </div>
                  {loadingIndicators ? (
                    <div style={{ fontSize: "12px", color: "#64748b" }}>Loading indicators from Monitor...</div>
                  ) : stockIndicators && stockIndicators.rsi14 != null ? (
                    <>
                      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "8px", fontSize: "11.5px", marginBottom: "10px" }}>
                        <div><span style={{ color: "#64748b" }}>RSI (14):</span> <strong>{stockIndicators.rsi14}</strong></div>
                        <div><span style={{ color: "#64748b" }}>EMA (9):</span> <strong style={{ color: "#f59e0b" }}>₹{stockIndicators.ema9}</strong></div>
                        <div><span style={{ color: "#64748b" }}>EMA (21):</span> <strong style={{ color: "#6366f1" }}>₹{stockIndicators.ema21}</strong></div>
                        <div><span style={{ color: "#64748b" }}>SMA (50):</span> <strong>₹{stockIndicators.sma50}</strong></div>
                        <div><span style={{ color: "#64748b" }}>MACD Hist:</span> <strong>{stockIndicators.macdHist}</strong></div>
                        <div><span style={{ color: "#64748b" }}>BB Range:</span> <strong>₹{stockIndicators.bbLower}–₹{stockIndicators.bbUpper}</strong></div>
                      </div>
                      {Array.isArray(stockIndicators.series) && stockIndicators.series.length > 1 && (
                        <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                          <div style={{ height: "160px", width: "100%" }}>
                            <ResponsiveContainer width="100%" height="100%">
                              <ComposedChart data={stockIndicators.series} margin={{ top: 4, right: 6, left: -12, bottom: 0 }}>
                                <defs>
                                  <linearGradient id="agentPriceGrad" x1="0" y1="0" x2="0" y2="1">
                                    <stop offset="5%" stopColor="#10b981" stopOpacity={0.25} />
                                    <stop offset="95%" stopColor="#10b981" stopOpacity={0} />
                                  </linearGradient>
                                </defs>
                                <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.18)" />
                                <XAxis dataKey="time" tick={{ fontSize: 10, fill: "#64748b" }} minTickGap={20} />
                                <YAxis domain={["auto", "auto"]} tick={{ fontSize: 10, fill: "#64748b" }} width={52} />
                                <Tooltip contentStyle={{ fontSize: "11px", borderRadius: "8px", border: "1px solid #cbd5e1" }} />
                                <Area type="monotone" dataKey="close" name="Price" stroke="#10b981" strokeWidth={2} fill="url(#agentPriceGrad)" isAnimationActive={false} />
                                <Line type="monotone" dataKey="ema9" name="EMA 9" stroke="#f59e0b" strokeWidth={1.5} dot={false} isAnimationActive={false} />
                                <Line type="monotone" dataKey="ema21" name="EMA 21" stroke="#6366f1" strokeWidth={1.5} dot={false} isAnimationActive={false} />
                              </ComposedChart>
                            </ResponsiveContainer>
                          </div>
                          <div style={{ height: "75px", width: "100%" }}>
                            <ResponsiveContainer width="100%" height="100%">
                              <ComposedChart data={stockIndicators.series} margin={{ top: 2, right: 6, left: -12, bottom: 0 }}>
                                <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.15)" />
                                <XAxis dataKey="time" hide />
                                <YAxis domain={[0, 100]} ticks={[30, 70]} tick={{ fontSize: 9, fill: "#64748b" }} width={52} />
                                <Tooltip contentStyle={{ fontSize: "11px", borderRadius: "8px" }} />
                                <Line type="monotone" dataKey="rsi14" name="RSI 14" stroke="#8b5cf6" strokeWidth={1.6} dot={false} isAnimationActive={false} />
                              </ComposedChart>
                            </ResponsiveContainer>
                          </div>
                        </div>
                      )}
                    </>
                  ) : (
                    <div style={{ fontSize: "12px", color: "#64748b" }}>Monitor service offline or indicators unavailable for {selectedStock}.</div>
                  )}
                </div>
              )}
              {monitors.length > 0 ? (
                <div style={{ display: "flex", flexDirection: "column", gap: "6px", maxHeight: "180px", overflowY: "auto" }}>
                  {monitors.map((m, i) => (
                    <div key={m.watcher_id || i} style={{ fontSize: "12px", padding: "6px 8px", borderRadius: "7px", background: "rgba(148,163,184,0.08)", display: "flex", justifyContent: "space-between" }}>
                      <span><strong>{m.symbol}</strong> · {m.summary || m.rule_type || m.name}</span>
                      <span style={{ color: m.triggered ? "#ef4444" : "#10b981", fontWeight: 600 }}>
                        {m.last_price ? `₹${m.last_price}` : m.triggered ? "Triggered" : "Watching"}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <div style={{ fontSize: "12px", color: "#64748b" }}>
                  Monitoring {watchedSymbols.length} universe stocks silently (in-app notifications disabled).
                </div>
              )}
            </div>

            {/* Positions & Trades */}
            <div style={{ padding: "16px", borderRadius: "12px", border: "1px solid var(--border-light, rgba(148,163,184,0.22))", background: "var(--bg-card, rgba(255,255,255,0.92))" }}>
              <div style={{ fontSize: "14px", fontWeight: 700, marginBottom: "10px" }}>
                Open Positions & Executed Trades
              </div>
              {positions.length === 0 && tradeLogs.length === 0 ? (
                <div style={{ fontSize: "12px", color: "#64748b" }}>
                  No positions or trades yet. Click <strong>Run Cycle Now</strong> or use the command bar below.
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: "8px", maxHeight: "200px", overflowY: "auto" }}>
                  {positions.map((p: any) => {
                    const cur = Number(p.currentPrice || p.avgPrice || 0);
                    const avg = Number(p.avgPrice || 0);
                    const upnl = (cur - avg) * Number(p.quantity || 0);
                    return (
                      <div key={p.symbol} style={{ padding: "8px 10px", borderRadius: "8px", background: "rgba(16,185,129,0.08)", display: "flex", justifyContent: "space-between", fontSize: "12px" }}>
                        <span><strong>{p.symbol.replace(".NS", "")}</strong> × {p.quantity} @ ₹{avg.toFixed(2)}</span>
                        <span style={{ fontWeight: 700, color: upnl >= 0 ? "#059669" : "#dc2626" }}>
                          LTP ₹{cur.toFixed(2)} ({upnl >= 0 ? "+" : ""}₹{upnl.toFixed(2)})
                        </span>
                      </div>
                    );
                  })}
                  {tradeLogs.slice(0, 6).map((t, idx) => (
                    <div key={t.id || idx} style={{ fontSize: "12px", padding: "6px 8px", borderRadius: "7px", background: "rgba(148,163,184,0.08)" }}>
                      {t.description}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Activity & Reasoning Logs */}
          <div style={{ padding: "16px", borderRadius: "12px", border: "1px solid var(--border-light, rgba(148,163,184,0.22))", background: "var(--bg-card, rgba(255,255,255,0.92))" }}>
            <div style={{ fontSize: "14px", fontWeight: 700, marginBottom: "10px" }}>
              What {agent.name} Is Doing — Activity & Reasoning Log
            </div>
            {activity.length === 0 ? (
              <div style={{ fontSize: "12.5px", color: "#64748b" }}>No activity recorded yet.</div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                {activity.slice(0, 25).map((item, idx) => {
                  const p = PHASE_COLORS[item.phase] || PHASE_COLORS.reasoning;
                  const timeStr = item.timestamp
                    ? new Date(item.timestamp).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })
                    : "";
                  return (
                    <div key={item.id || idx} style={{ borderLeft: `3px solid ${p.border}`, padding: "8px 12px", background: "rgba(148,163,184,0.07)", borderRadius: "0 8px 8px 0" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "3px" }}>
                        <span style={{ fontSize: "11px", color: "#64748b", fontWeight: 600 }}>{timeStr}</span>
                        <span style={{ fontSize: "10px", fontWeight: 700, padding: "2px 7px", borderRadius: "999px", background: p.bg, color: p.text }}>
                          {p.label}
                        </span>
                      </div>
                      <div style={{ fontSize: "13px" }}>{item.description}</div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Direct Agent Modify / Command Bar (Not Chat) */}
      <div style={{ padding: "12px 24px 16px", borderTop: "1px solid var(--border-light, rgba(148,163,184,0.2))", background: "var(--bg-card, rgba(255,255,255,0.95))" }}>
        <div style={{ maxWidth: "980px", margin: "0 auto", display: "flex", flexDirection: "column", gap: "8px" }}>
          {statusNote && (
            <div style={{ fontSize: "12px", fontWeight: 600, color: "#059669" }}>
              {statusNote}
            </div>
          )}
          <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
            {[
              "Run cycle now",
              "Sell all",
              "Set daily loss limit to 3%",
              "Switch to aggressive",
              "Universe: MY HOLDINGS",
            ].map((chip) => (
              <button
                key={chip}
                type="button"
                disabled={busy}
                onClick={() => handleCommand(chip)}
                style={{ padding: "4px 10px", borderRadius: "999px", border: "1px solid var(--border-light, #cbd5e1)", background: "transparent", color: "inherit", fontSize: "11px", fontWeight: 600, cursor: "pointer" }}
              >
                {chip}
              </button>
            ))}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleCommand();
            }}
            style={{ display: "flex", gap: "8px" }}
          >
            <input
              type="text"
              value={cmdInput}
              onChange={(e) => setCmdInput(e.target.value)}
              disabled={busy}
              placeholder={`Modify ${agent.name} directly (e.g. "set loss limit 4%", "change capital to 200k", "switch to momentum", "pause")...`}
              style={{ flex: 1, padding: "10px 14px", borderRadius: "10px", border: "1px solid var(--border-light, #cbd5e1)", background: "transparent", color: "inherit", fontSize: "13px" }}
            />
            <button
              type="submit"
              disabled={busy || !cmdInput.trim()}
              style={{ padding: "10px 18px", borderRadius: "10px", border: "none", background: "#0f172a", color: "#fff", fontSize: "13px", fontWeight: 700, cursor: "pointer" }}
            >
              {busy ? "Applying..." : "Apply"}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};
