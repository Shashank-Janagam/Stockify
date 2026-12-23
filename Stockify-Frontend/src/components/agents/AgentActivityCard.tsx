import React, { useState } from "react";

const HOST = import.meta.env.VITE_HOST_ADDRESS || "";

const PHASE_COLORS: Record<string, { border: string; badgeBg: string; badgeText: string; label: string }> = {
  perception: { border: "#3b82f6", badgeBg: "#dbeafe", badgeText: "#1d4ed8", label: "Perception" },
  reasoning: { border: "#8b5cf6", badgeBg: "#ede9fe", badgeText: "#6d28d9", label: "Reasoning" },
  planning: { border: "#f59e0b", badgeBg: "#fef3c7", badgeText: "#b45309", label: "Planning" },
  validation: { border: "#10b981", badgeBg: "#d1fae5", badgeText: "#047857", label: "Risk Validation" },
  execution: { border: "#059669", badgeBg: "#dcfce7", badgeText: "#15803d", label: "Execution" },
  evaluation: { border: "#64748b", badgeBg: "#f1f5f9", badgeText: "#334155", label: "Evaluation" },
};

interface AgentActivityCardProps {
  agent: any;
  activity: any[];
  approvals?: any[];
  onAction?: (prompt: string) => void;
}

export const AgentActivityCard: React.FC<AgentActivityCardProps> = ({
  agent,
  activity = [],
  approvals: initialApprovals = [],
  onAction,
}) => {
  const [approvals, setApprovals] = useState<any[]>(initialApprovals);
  const [busyApproval, setBusyApproval] = useState<string | null>(null);

  const handleDecision = async (approvalId: string, decision: "approve" | "reject") => {
    setBusyApproval(approvalId);
    try {
      const res = await fetch(`${HOST}/api/agents/${agent.id}/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ approvalId, decision }),
      });
      if(!res.ok) {
        const result=await res.json().catch(()=>({}));
        window.alert(result.message || "Approval could not be updated.");
      }
      if (res.ok) {
        setApprovals((prev) => prev.filter((a) => a.id !== approvalId));
        onAction?.(`show activity for ${agent.name}`);
      }
    } finally {
      setBusyApproval(null);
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
        <div>
          <h4 style={{ margin: 0, fontSize: "15px", fontWeight: 700 }}>{agent?.name} — Activity Log</h4>
          <div style={{ fontSize: "12px", color: "#64748b", marginTop: "2px" }}>
            Cash: ₹{Number(agent?.cashBalance ?? 0).toLocaleString("en-IN")} · Total: ₹{Number(agent?.totalValue ?? 0).toLocaleString("en-IN")} · Status: {agent?.status}
          </div>
        </div>
        <button
          type="button"
          onClick={() => onAction?.(`run agent ${agent?.name}`)}
          style={{ padding: "6px 12px", borderRadius: "8px", border: "none", background: "#0f172a", color: "#fff", fontSize: "12px", fontWeight: 600, cursor: "pointer" }}
        >
          Run Cycle Now
        </button>
      </div>

      {approvals.length > 0 && (
        <div style={{ marginBottom: "14px", display: "flex", flexDirection: "column", gap: "8px" }}>
          {approvals.map((app) => (
            <div
              key={app.id}
              style={{
                padding: "12px",
                borderRadius: "10px",
                background: "#fffbeb",
                border: "1px solid #fde68a",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: "12px",
                flexWrap: "wrap",
              }}
            >
              <div>
                <div style={{ fontSize: "13px", fontWeight: 700, color: "#92400e" }}>
                  Approval Required: {app.side} {app.quantity} {app.symbol} @ ₹{Number(app.price).toLocaleString("en-IN")}
                </div>
                <div style={{ fontSize: "12px", color: "#78350f", marginTop: "2px" }}>{app.rationale}</div>
              </div>
              <div style={{ display: "flex", gap: "6px" }}>
                <button
                  type="button"
                  disabled={busyApproval === app.id}
                  onClick={() => handleDecision(app.id, "approve")}
                  style={{ padding: "6px 12px", borderRadius: "7px", border: "none", background: "#059669", color: "#fff", fontSize: "12px", fontWeight: 600, cursor: "pointer" }}
                >
                  Approve
                </button>
                <button
                  type="button"
                  disabled={busyApproval === app.id}
                  onClick={() => handleDecision(app.id, "reject")}
                  style={{ padding: "6px 12px", borderRadius: "7px", border: "1px solid #fca5a5", background: "#fff", color: "#b91c1c", fontSize: "12px", fontWeight: 600, cursor: "pointer" }}
                >
                  Reject
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {activity.length === 0 ? (
        <div style={{ fontSize: "13px", color: "#64748b", padding: "12px 0" }}>
          No activity recorded yet. Click <strong>Run Cycle Now</strong> to trigger Perception → Evaluation.
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          {activity.slice(0, 18).map((item, idx) => {
            const p = PHASE_COLORS[item.phase] || PHASE_COLORS.reasoning;
            const timeStr = item.timestamp
              ? new Date(item.timestamp).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })
              : "";
            return (
              <div
                key={item.id || idx}
                style={{
                  borderLeft: `3px solid ${p.border}`,
                  padding: "8px 12px",
                  background: "#f8fafc",
                  borderRadius: "0 8px 8px 0",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "3px" }}>
                  <span style={{ fontSize: "11px", color: "#64748b", fontWeight: 600 }}>{timeStr}</span>
                  <span style={{ fontSize: "10px", fontWeight: 700, padding: "2px 7px", borderRadius: "999px", background: p.badgeBg, color: p.badgeText }}>
                    {p.label}
                  </span>
                </div>
                <div style={{ fontSize: "13px", color: "#0f172a" }}>{item.description}</div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
