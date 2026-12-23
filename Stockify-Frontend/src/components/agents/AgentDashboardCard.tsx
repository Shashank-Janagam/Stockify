import AgentStatus from "./AgentStatus";
import React, { useState } from "react";

const HOST = import.meta.env.VITE_HOST_ADDRESS || "";

const STATUS_STYLE: Record<string, { bg: string; color: string; label: string }> = {
  running: { bg: "#dcfce7", color: "#15803d", label: "Running" },
  monitoring: { bg: "#dbeafe", color: "#1d4ed8", label: "Monitoring" },
  paused: { bg: "#fef3c7", color: "#b45309", label: "Paused" },
  stopped: { bg: "#fee2e2", color: "#b91c1c", label: "Stopped" },
};

interface AgentDashboardCardProps {
  agents: any[];
  onAction?: (prompt: string) => void;
}

export const AgentDashboardCard: React.FC<AgentDashboardCardProps> = ({ agents: initialAgents, onAction }) => {
  const [agents, setAgents] = useState<any[]>(initialAgents || []);
  const [busyId, setBusyId] = useState<string | null>(null);

  React.useEffect(() => {
    const timer = setInterval(async () => {
      try {
        const res = await fetch(`${HOST}/api/agents`, { credentials: "include" });
        if (res.ok) {
          const d = await res.json();
          if (Array.isArray(d.agents)) setAgents(d.agents);
        }
      } catch { /* ignore */ }
    }, 8000);
    return () => clearInterval(timer);
  }, []);

  const updateStatus = async (id: string, nextStatus: string) => {
    if(nextStatus!=="running" && !window.confirm("Suspend all automated activity including exits? Positions and submitted orders remain.")) return;
    setBusyId(id);
    try {
      const res = await fetch(`${HOST}/api/agents/${id}/status`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ status: nextStatus }),
      });
      const data = await res.json();
      if (data.success && data.agent) {
        setAgents((prev) => prev.map((a) => (a.id === id ? data.agent : a)));
      }
    } finally {
      setBusyId(null);
    }
  };

  const runCycle = async (agent: any) => {
    setBusyId(agent.id);
    try {
      await fetch(`${HOST}/api/agents/${agent.id}/run`, {
        method: "POST",
        credentials: "include",
      });
      onAction?.(`show activity for ${agent.name}`);
    } finally {
      setBusyId(null);
    }
  };

  const deleteAgent = async (agent: any) => {
    if (!window.confirm(`Delete agent "${agent.name}"? This cannot be undone.`)) return;
    setBusyId(agent.id);
    try {
      const res = await fetch(`${HOST}/api/agents/${agent.id}`, {
        method: "DELETE",
        credentials: "include",
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        setAgents((prev) => prev.filter((a) => a.id !== agent.id));
      } else {
        window.alert(data.message || "Failed to delete agent.");
      }
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      style={{
        padding: "16px",
        borderRadius: "14px",
        border: "1px solid var(--border-color, #e2e8f0)",
        background: "var(--card-bg, #fff)",
        margin: "8px 0 12px",
        maxWidth: "700px",
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px" }}>
        <h4 style={{ margin: 0, fontSize: "15px", fontWeight: 700 }}>My Autonomous Agents</h4>
        <button
          type="button"
          onClick={() => onAction?.("create an autonomous agent")}
          style={{
            padding: "5px 11px",
            borderRadius: "8px",
            border: "1px solid #cbd5e1",
            background: "transparent",
            fontSize: "12px",
            fontWeight: 600,
            cursor: "pointer",
          }}
        >
          + New Agent
        </button>
      </div>

      {agents.length === 0 ? (
        <div style={{ padding: "18px", textAlign: "center", color: "#64748b", fontSize: "13px" }}>
          No autonomous agents created yet. Click <strong>+ New Agent</strong> to launch one.
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
          {agents.map((a) => {
            const st = STATUS_STYLE[a.status] || STATUS_STYLE.paused;
            const pnlPct = Number(a.pnlPercent || 0);
            const isPos = pnlPct >= 0;
            return (
              <div
                key={a.id}
                style={{
                  padding: "12px 14px",
                  borderRadius: "10px",
                  border: "1px solid #e2e8f0",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: "12px",
                  flexWrap: "wrap",
                }}
              >
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                    <span style={{ fontWeight: 700, fontSize: "14px" }}>{a.name}</span>
                    <span style={{ fontSize: "11px", fontWeight: 600, padding: "2px 8px", borderRadius: "999px", background: st.bg, color: st.color }}>
                      {st.label}
                    </span>
                    {a.pendingApprovalsCount > 0 && (
                      <span style={{ fontSize: "11px", fontWeight: 600, padding: "2px 8px", borderRadius: "999px", background: "#fef9c3", color: "#854d0e" }}>
                        {a.pendingApprovalsCount} pending
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: "12px", color: "#64748b", marginTop: "3px" }}>
                    {String(a.agentType || "adaptive").replace("_", " ")} · Budget ₹{Number(a.virtualCapital || 0).toLocaleString("en-IN")} · {a.marketUniverse} ·{" "}
                    <span style={{ fontWeight: 600, color: a.autonomyLevel === "autonomous" ? "#059669" : "#b45309" }}>
                      {a.autonomyLevel === "autonomous" ? "Autonomous" : a.autonomyLevel === "research_only" ? "Research" : a.autonomyLevel === "shadow" ? "Shadow" : "Approval"}
                    </span>
                  </div>
                  <AgentStatus agent={a} compact />
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                  <div style={{ textAlign: "right", marginRight: "6px" }}>
                    <div style={{ fontWeight: 700, fontSize: "14px", color: isPos ? "#059669" : "#dc2626" }}>
                      {isPos ? "+" : ""}{pnlPct.toFixed(2)}%
                    </div>
                    <div style={{ fontSize: "11px", color: "#64748b" }}>
                      {a.openPositionsCount || 0}/{a.maxOpenPositions} pos
                    </div>
                  </div>

                  {a.autonomyLevel !== "autonomous" && (
                    <button
                      type="button"
                      disabled={busyId === a.id}
                      onClick={async () => {
                        if(!window.confirm("Save automatic paper orders and the current settings as defaults for "+a.name+"?")) return;
                        setBusyId(a.id);
                        try {
                          const res = await fetch(`${HOST}/api/agents/${a.id}`, {
                            method: "PATCH",
                            headers: { "Content-Type": "application/json" },
                            credentials: "include",
                            body: JSON.stringify({ autonomyLevel: "autonomous", status: "running",version:a.policyVersion ?? 0 }),
                          });
                          const d = await res.json();
                          if (d.success && d.agent) {
                            setAgents((prev) => prev.map((x) => (x.id === a.id ? d.agent : x)));
                          }
                        } finally {
                          setBusyId(null);
                        }
                      }}
                      title="Switch to Autonomous & Execute"
                      style={{ padding: "5px 9px", borderRadius: "7px", border: "1px solid #10b981", background: "#ecfdf5", color: "#047857", fontSize: "11px", fontWeight: 600, cursor: "pointer" }}
                    >
                      Enable Auto
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busyId === a.id || a.status === "stopped"}
                    onClick={() => runCycle(a)}
                    style={{ padding: "5px 9px", borderRadius: "7px", border: "1px solid #cbd5e1", background: "transparent", fontSize: "11px", fontWeight: 600, cursor: "pointer" }}
                  >
                    Run
                  </button>
                  <button
                    type="button"
                    disabled={busyId === a.id}
                    onClick={() => updateStatus(a.id, a.status === "running" ? "paused" : "running")}
                    style={{ padding: "5px 9px", borderRadius: "7px", border: "1px solid #cbd5e1", background: "transparent", fontSize: "11px", fontWeight: 600, cursor: "pointer" }}
                  >
                    {a.status === "running" ? "Pause" : "Start"}
                  </button>
                  <button
                    type="button"
                    disabled={busyId === a.id || a.status === "stopped"}
                    onClick={() => updateStatus(a.id, "stopped")}
                    title="Kill Switch"
                    style={{ padding: "5px 9px", borderRadius: "7px", border: "1px solid #fecaca", background: "#fef2f2", color: "#b91c1c", fontSize: "11px", fontWeight: 600, cursor: "pointer" }}
                  >
                    Kill
                  </button>
                  <button
                    type="button"
                    onClick={() => onAction?.(`show activity for ${a.name}`)}
                    style={{ padding: "5px 9px", borderRadius: "7px", border: "none", background: "#0f172a", color: "#fff", fontSize: "11px", fontWeight: 600, cursor: "pointer" }}
                  >
                    Log
                  </button>
                  <button
                    type="button"
                    disabled={busyId === a.id}
                    onClick={() => deleteAgent(a)}
                    title={`Delete ${a.name}`}
                    style={{ padding: "5px 9px", borderRadius: "7px", border: "1px solid #e2e8f0", background: "transparent", color: "#dc2626", fontSize: "11px", fontWeight: 600, cursor: "pointer" }}
                  >
                    Delete
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
