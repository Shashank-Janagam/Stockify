import React, { useState } from "react";

const HOST = import.meta.env.VITE_HOST_ADDRESS || "";

import { AgentSettings, Review, type Settings } from "./AgentSettings";

interface CreateAgentCardProps {
  defaults?: any;
  onCreated?: (a: any) => void;
  onAction?: (prompt: string) => void;
}

export const CreateAgentCard: React.FC<CreateAgentCardProps> = ({ defaults = {}, onAction, onCreated }) => {
  const [draft, setDraft] = useState<Settings>(defaults);
  const [review, setReview] = useState(false);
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
        body: JSON.stringify(draft),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.message || "Failed to create agent");
      } else {
        setCreatedAgent(data.agent);
        onCreated?.(data.agent);
      }
    } catch (err: any) {
      setError(err.message || "Network error");
    } finally {
      setSubmitting(false);
    }
  };

  if (createdAgent) {
    return (
      <div
        className="aegis-card"
        style={{
          padding: "18px",
          borderRadius: "14px",
          border: "1px solid var(--pb-line, #e2e8f0)",
          background: "var(--pb-surface, #ffffff)",
          color: "var(--pb-ink, #0f172a)",
          margin: "8px 0 12px",
        }}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            marginBottom: "10px",
          }}
        >
          <div>
            <div style={{ fontSize: "15px", fontWeight: 700, color: "var(--pb-ink, #0f172a)" }}>
              {createdAgent.name}
            </div>
            <div style={{ fontSize: "12px", color: "var(--pb-muted, #64748b)" }}>
              {createdAgent.agentType.replace("_", " ")} · Budget ₹
              {Number(createdAgent.virtualCapital).toLocaleString("en-IN")} · Running
            </div>
          </div>
          <span
            style={{
              fontSize: "11px",
              fontWeight: 600,
              padding: "4px 10px",
              borderRadius: "999px",
              background: "var(--pb-positive-bg, #dcfce7)",
              color: "var(--pb-positive, #15803d)",
            }}
          >
            Active
          </span>
        </div>
        <div style={{ display: "flex", gap: "8px", marginTop: "12px" }}>
          <button
            type="button"
            onClick={() => onAction?.(`show my agents`)}
            style={{
              padding: "7px 14px",
              borderRadius: "8px",
              border: "none",
              background: "var(--s-primary, #0ea659)",
              color: "#ffffff",
              fontSize: "12px",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            View My Agents
          </button>
          <button
            type="button"
            onClick={() => onAction?.(`run agent ${createdAgent.name}`)}
            style={{
              padding: "7px 14px",
              borderRadius: "8px",
              border: "1px solid var(--pb-edge, #cbd5e1)",
              background: "transparent",
              color: "var(--pb-ink, #0f172a)",
              fontSize: "12px",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            Run First Cycle
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="ag-ui ag-panel ag-stack">
      <h3>{review ? "Review your paper agent" : "Create a paper agent"}</h3>
      {!review ? (
        <AgentSettings
          initial={draft}
          onReview={(v) => {
            setDraft(v);
            setReview(true);
            setError(null);
          }}
        />
      ) : (
        <form className="ag-stack" onSubmit={handleSubmit}>
          <Review values={draft} />
          <small>
            Starting enables the selected permission. This agent uses the shared paper wallet. No upfront
            deduction.
          </small>
          {error && <div role="alert">{error}</div>}
          <div className="ag-actions">
            <button type="button" disabled={submitting} onClick={() => setReview(false)}>
              Back
            </button>
            <button disabled={submitting} className="ag-primary">
              {submitting ? "Starting…" : "Start paper agent"}
            </button>
          </div>
        </form>
      )}
    </div>
  );
};
