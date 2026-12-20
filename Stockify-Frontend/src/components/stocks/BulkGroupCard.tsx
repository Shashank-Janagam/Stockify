/**
 * BulkGroupCard.tsx
 * ─────────────────────────────────────────────────────────────
 * Renders a bulk monitoring group as ONE clean row/card in "My Alerts".
 *
 * Features:
 *  1. One switch pauses/resumes all watchers in the group
 *  2. Expand row to see covered stocks and exclude some ("Don't alert me for ITC")
 *  3. Trigger history timeline showing which stocks triggered and when
 *  4. Delete whole group button
 * ─────────────────────────────────────────────────────────────
 */

import React, { useState } from "react";
import {
  Folder,
  ChevronDown,
  ChevronUp,
  X,
  Plus,
  Trash2,
  Clock,
  Loader2,
} from "lucide-react";

interface TriggerEvent {
  symbol: string;
  price: number;
  reason: string;
  timestamp: string;
}

export type BulkGroupData = {
  group_id: string;
  name: string;
  basket_id: string;
  symbols: string[];
  excluded_symbols: string[];
  condition_type: string;
  threshold_pct?: number;
  active: boolean;
  triggers: TriggerEvent[];
  created_at: string;
  [key: string]: any;
};

interface BulkGroupCardProps {
  group: BulkGroupData;
  onUpdated: () => void;
  onDeleted: () => void;
}

const MONITOR_URL =
  (import.meta as any).env?.VITE_MONITOR_URL ?? "http://localhost:8001";

export default function BulkGroupCard({
  group,
  onUpdated,
  onDeleted,
}: BulkGroupCardProps) {
  const [expanded, setExpanded] = useState(false);
  const [loadingToggle, setLoadingToggle] = useState(false);
  const [loadingExclude, setLoadingExclude] = useState<string | null>(null);
  const [newSymbolInput, setNewSymbolInput] = useState("");
  const [addingSymbol, setAddingSymbol] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // 1. Toggle group ON / OFF
  const handleToggle = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setLoadingToggle(true);
    try {
      const res = await fetch(`${MONITOR_URL}/api/watchers/groups/${group.group_id}/toggle`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ active: !group.active }),
      });
      if (res.ok) {
        onUpdated();
      }
    } catch (err) {
      console.error("Toggle group error:", err);
    } finally {
      setLoadingToggle(false);
    }
  };

  // 2. Exclude or re-include stock
  const handleExcludeStock = async (symbol: string, exclude: boolean) => {
    setLoadingExclude(symbol);
    try {
      const res = await fetch(`${MONITOR_URL}/api/watchers/groups/${group.group_id}/exclude`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ symbol, exclude }),
      });
      if (res.ok) {
        onUpdated();
      }
    } catch (err) {
      console.error("Exclude stock error:", err);
    } finally {
      setLoadingExclude(null);
    }
  };

  // 3. Add new symbol to group
  const handleAddSymbol = async () => {
    const clean = newSymbolInput.trim().toUpperCase().replace(/\.(NS|BO)$/i, "");
    if (!clean) return;
    setAddingSymbol(true);
    try {
      const res = await fetch(`${MONITOR_URL}/api/watchers/groups/${group.group_id}/symbols`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ symbols: [clean] }),
      });
      if (res.ok) {
        setNewSymbolInput("");
        onUpdated();
      }
    } catch (err) {
      console.error("Add symbol error:", err);
    } finally {
      setAddingSymbol(false);
    }
  };

  // 4. Delete whole group
  const handleDeleteGroup = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!window.confirm(`Delete bulk alert group "${group.name}" and all its watchers?`)) {
      return;
    }
    setDeleting(true);
    try {
      const res = await fetch(`${MONITOR_URL}/api/watchers/groups/${group.group_id}`, {
        method: "DELETE",
      });
      if (res.ok) {
        onDeleted();
      }
    } catch (err) {
      console.error("Delete group error:", err);
    } finally {
      setDeleting(false);
    }
  };

  const activeCount = (group.symbols || []).length;
  const excludedCount = (group.excluded_symbols || []).length;
  const triggers = group.triggers || [];

  return (
    <div
      style={{
        background: "var(--pb-surface, #ffffff)",
        borderRadius: "18px",
        border: group.active ? "1.5px solid var(--pb-edge, #bbf7d0)" : "1.5px solid var(--pb-line, #e2e8f0)",
        boxShadow: "0 4px 16px -2px rgba(0, 0, 0, 0.04)",
        overflow: "hidden",
        transition: "all 0.2s ease",
        fontFamily: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
      }}
    >
      {/* ── Main Collapsed Row ── */}
      <div
        style={{
          padding: "16px 20px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          cursor: "pointer",
          background: group.active ? "var(--pb-soft, #fafdfb)" : "var(--pb-surface, #ffffff)",
        }}
        onClick={() => setExpanded(!expanded)}
      >
        {/* Left: Folder Icon + Title + Meta */}
        <div style={{ display: "flex", alignItems: "center", gap: "14px", flex: 1, minWidth: 0 }}>
          <div
            style={{
              width: "42px",
              height: "42px",
              borderRadius: "12px",
              background: group.active ? "var(--pb-positive-bg, #dcfce7)" : "var(--pb-hover, #f1f5f9)",
              color: group.active ? "var(--pb-positive, #15803d)" : "var(--pb-muted, #64748b)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            <Folder size={22} />
          </div>

          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              <h4
                style={{
                  margin: 0,
                  fontSize: "1.05rem",
                  fontWeight: 800,
                  color: "var(--pb-ink, #0f172a)",
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                }}
              >
                {group.name}
              </h4>
              <span
                style={{
                  fontSize: "0.75rem",
                  fontWeight: 700,
                  padding: "2px 8px",
                  borderRadius: "100px",
                  background: group.active ? "var(--pb-positive-bg, #dcfce7)" : "var(--pb-hover, #f1f5f9)",
                  color: group.active ? "var(--pb-positive, #15803d)" : "var(--pb-muted, #64748b)",
                }}
              >
                {group.active ? "Active" : "Paused"}
              </span>
            </div>

            <div
              style={{
                fontSize: "0.82rem",
                color: "var(--pb-muted, #64748b)",
                marginTop: "3px",
                display: "flex",
                alignItems: "center",
                gap: "10px",
              }}
            >
              <span>{activeCount} stocks covered</span>
              {excludedCount > 0 && (
                <span style={{ color: "var(--pb-negative, #ef4444)" }}>• {excludedCount} excluded</span>
              )}
              {triggers.length > 0 && (
                <span style={{ color: "#f59e0b", fontWeight: 600 }}>
                  • {triggers.length} {triggers.length === 1 ? "trigger" : "triggers"}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Right: Toggle Switch + Expand Chevron */}
        <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
          {/* 1-Tap Toggle Button */}
          <button
            type="button"
            onClick={handleToggle}
            disabled={loadingToggle}
            style={{
              border: "none",
              borderRadius: "100px",
              padding: "5px 14px",
              fontSize: "0.82rem",
              fontWeight: 800,
              cursor: "pointer",
              display: "flex",
              alignItems: "center",
              gap: "6px",
              background: group.active ? "#16a34a" : "var(--pb-edge, #e2e8f0)",
              color: group.active ? "#ffffff" : "var(--pb-body, #475569)",
              transition: "all 0.15s ease",
            }}
          >
            {loadingToggle ? (
              <Loader2 size={13} className="animate-spin" />
            ) : group.active ? (
              <>
                <span
                  style={{
                    width: "7px",
                    height: "7px",
                    borderRadius: "50%",
                    background: "var(--pb-surface, #ffffff)",
                  }}
                />
                ON
              </>
            ) : (
              "OFF"
            )}
          </button>

          {/* Expand Chevron */}
          <div style={{ color: "var(--pb-muted, #94a3b8)" }}>
            {expanded ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
          </div>
        </div>
      </div>

      {/* ── Expanded Content (Covered Stocks, Exclusions & Trigger History) ── */}
      {expanded && (
        <div
          style={{
            padding: "16px 20px 20px",
            borderTop: "1px solid var(--pb-line, #f1f5f9)",
            background: "var(--pb-surface, #ffffff)",
          }}
        >
          {/* 1. Covered Stocks with Quick 1-Click Exclude */}
          <div style={{ marginBottom: "16px" }}>
            <div
              style={{
                fontSize: "0.82rem",
                fontWeight: 700,
                color: "var(--pb-body, #475569)",
                textTransform: "uppercase",
                letterSpacing: "0.04em",
                marginBottom: "8px",
                display: "flex",
                justifyContent: "space-between",
              }}
            >
              <span>Covered Stocks ({activeCount})</span>
              <span style={{ fontSize: "0.76rem", fontWeight: 500, color: "var(--pb-muted, #94a3b8)" }}>
                Click '✕' to exclude from alerts
              </span>
            </div>

            <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
              {(group.symbols || []).map((sym) => (
                <span
                  key={sym}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "6px",
                    background: "var(--pb-soft, #f8fafc)",
                    border: "1px solid var(--pb-line, #e2e8f0)",
                    padding: "4px 8px",
                    borderRadius: "8px",
                    fontSize: "0.8rem",
                    fontWeight: 700,
                    color: "var(--pb-ink, #1e293b)",
                  }}
                >
                  {sym}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleExcludeStock(sym, true);
                    }}
                    disabled={loadingExclude === sym}
                    style={{
                      border: "none",
                      background: "none",
                      color: "var(--pb-muted, #94a3b8)",
                      cursor: "pointer",
                      padding: "0 2px",
                      display: "flex",
                      alignItems: "center",
                    }}
                    title={`Don't alert me for ${sym}`}
                  >
                    {loadingExclude === sym ? (
                      <Loader2 size={10} className="animate-spin" />
                    ) : (
                      <X size={12} />
                    )}
                  </button>
                </span>
              ))}
            </div>

            {/* Append stock to group */}
            <div style={{ display: "flex", gap: "8px", marginTop: "10px" }}>
              <input
                type="text"
                value={newSymbolInput}
                onChange={(e) => setNewSymbolInput(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && handleAddSymbol()}
                placeholder="Cover another stock (e.g. ZOMATO)..."
                style={{
                  padding: "5px 10px",
                  borderRadius: "8px",
                  border: "1px solid var(--pb-edge, #cbd5e1)",
                  fontSize: "0.82rem",
                  outline: "none",
                  width: "240px",
                }}
              />
              <button
                type="button"
                onClick={handleAddSymbol}
                disabled={addingSymbol}
                style={{
                  padding: "5px 12px",
                  background: "#0f172a",
                  color: "#ffffff",
                  border: "none",
                  borderRadius: "8px",
                  fontSize: "0.8rem",
                  fontWeight: 700,
                  cursor: "pointer",
                }}
              >
                {addingSymbol ? "Adding..." : "+ Add"}
              </button>
            </div>
          </div>

          {/* 2. Excluded Stocks (if any) */}
          {excludedCount > 0 && (
            <div style={{ marginBottom: "16px" }}>
              <div
                style={{
                  fontSize: "0.82rem",
                  fontWeight: 700,
                  color: "var(--pb-negative, #ef4444)",
                  textTransform: "uppercase",
                  letterSpacing: "0.04em",
                  marginBottom: "8px",
                }}
              >
                Excluded Stocks ({excludedCount})
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
                {(group.excluded_symbols || []).map((sym) => (
                  <span
                    key={sym}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "6px",
                      background: "var(--pb-negative-bg, #fef2f2)",
                      border: "1px solid var(--pb-edge, #fecaca)",
                      padding: "4px 8px",
                      borderRadius: "8px",
                      fontSize: "0.8rem",
                      fontWeight: 700,
                      color: "var(--pb-negative, #dc2626)",
                    }}
                  >
                    {sym}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleExcludeStock(sym, false);
                      }}
                      style={{
                        border: "none",
                        background: "none",
                        color: "var(--pb-positive, #16a34a)",
                        cursor: "pointer",
                        padding: "0 2px",
                        display: "flex",
                        alignItems: "center",
                      }}
                      title={`Re-include ${sym}`}
                    >
                      <Plus size={12} />
                    </button>
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* 3. Recent Trigger History */}
          <div style={{ marginBottom: "16px" }}>
            <div
              style={{
                fontSize: "0.82rem",
                fontWeight: 700,
                color: "var(--pb-body, #475569)",
                textTransform: "uppercase",
                letterSpacing: "0.04em",
                marginBottom: "8px",
                display: "flex",
                alignItems: "center",
                gap: "6px",
              }}
            >
              <Clock size={14} />
              Recent Trigger History
            </div>

            {triggers.length === 0 ? (
              <div
                style={{
                  fontSize: "0.82rem",
                  color: "var(--pb-muted, #94a3b8)",
                  padding: "8px 12px",
                  background: "var(--pb-soft, #f8fafc)",
                  borderRadius: "8px",
                }}
              >
                No triggers recorded yet. Monitoring active ticks continuously.
              </div>
            ) : (
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: "6px",
                  maxHeight: "140px",
                  overflowY: "auto",
                }}
              >
                {triggers.map((t, idx) => {
                  const d = new Date(t.timestamp);
                  const timeStr = isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
                  return (
                    <div
                      key={idx}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        padding: "6px 10px",
                        background: "var(--pb-amber-bg, #fffbeb)",
                        borderRadius: "8px",
                        border: "1px solid #fef08a",
                        fontSize: "0.82rem",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                        <span style={{ fontWeight: 800, color: "var(--pb-ink, #0f172a)" }}>{t.symbol}</span>
                        {t.price != null && (
                          <span style={{ color: "var(--pb-muted, #64748b)" }}>@ ₹{t.price.toFixed(2)}</span>
                        )}
                        <span style={{ color: "var(--pb-amber, #b45309)", fontWeight: 600 }}>{t.reason}</span>
                      </div>
                      <span style={{ color: "var(--pb-muted, #94a3b8)", fontSize: "0.75rem" }}>{timeStr}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Delete Whole Group Action */}
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button
              type="button"
              onClick={handleDeleteGroup}
              disabled={deleting}
              style={{
                border: "none",
                background: "transparent",
                color: "var(--pb-negative, #ef4444)",
                fontSize: "0.82rem",
                fontWeight: 700,
                cursor: "pointer",
                display: "flex",
                alignItems: "center",
                gap: "6px",
                padding: "6px 10px",
                borderRadius: "8px",
              }}
            >
              <Trash2 size={14} />
              {deleting ? "Deleting..." : "Delete Bulk Group"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
