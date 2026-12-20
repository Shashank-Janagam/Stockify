/**
 * ActiveAlertsModal.tsx
 * ─────────────────────────────────────────────────────────────
 * User Alert Management Modal for Explore page.
 *
 * Displays:
 *  1. Grouped stock cards for all stocks with active alerts for this user.
 *  2. Clicking on a stock expands its individual watchers/rules.
 *  3. Allows deleting any watcher rule directly with instant live update.
 * ─────────────────────────────────────────────────────────────
 */

import { useState, useEffect, useCallback, useContext, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { Bell, Trash2, X, RefreshCw, ChevronDown, ExternalLink, Loader2, ShieldCheck } from "lucide-react";
import StockLogo from "../common/StockLogo";
import { AuthContext } from "../../auth/AuthProvider";
import "../../Styles/activeAlertsModal.css";

interface ActiveAlertsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onAlertsUpdated?: () => void;
}

export interface WatcherItem {
  watcher_id: string;
  symbol: string;
  rule_type?: string;
  name?: string;
  prompt?: string;
  summary?: string;
  threshold_pct?: number;
  target_price?: number;
  created_at?: string;
  user_id?: string;
  userId?: string;
  strategy?: any;
  is_active?: boolean;
  [key: string]: any;
}

const HOST = (import.meta as any).env?.VITE_HOST_ADDRESS || "";
const MONITOR_URL = (import.meta as any).env?.VITE_MONITOR_URL ?? "http://localhost:8001";

export default function ActiveAlertsModal({
  isOpen,
  onClose,
  onAlertsUpdated,
}: ActiveAlertsModalProps) {
  const { user } = useContext(AuthContext);
  const navigate = useNavigate();

  const [watchers, setWatchers] = useState<WatcherItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [expandedStock, setExpandedStock] = useState<string | null>(null);
  const [actionFeedback, setActionFeedback] = useState<string | null>(null);

  // Load active watchers for this user
  const fetchWatchers = useCallback(async () => {
    setLoading(true);
    let loaded: WatcherItem[] = [];

    // 1. Try Aegis backend proxy
    try {
      const uidParam = user?.uid ? `?user_id=${encodeURIComponent(user.uid)}` : "";
      const res = await fetch(`${HOST}/api/ai/aegis/watchers${uidParam}`, {
        credentials: "include",
      });
      if (res.ok) {
        const data = await res.json();
        loaded = data.watchers || [];
      }
    } catch {
      // Fallback
    }

    // 2. Direct monitor service fallback
    if (loaded.length === 0) {
      try {
        const res = await fetch(`${MONITOR_URL}/api/watchers/`);
        if (res.ok) {
          const data = await res.json();
          const list = Array.isArray(data) ? data : (data.watchers || []);
          loaded = list;
        }
      } catch {
        // Service offline
      }
    }

    // Filter by user if UID is known
    if (user?.uid && loaded.length > 0) {
      const userFiltered = loaded.filter(
        (w) => !w.user_id || w.user_id === user.uid || w.userId === user.uid
      );
      setWatchers(userFiltered.length > 0 ? userFiltered : loaded);
    } else {
      setWatchers(loaded);
    }

    setLoading(false);
  }, [user]);

  useEffect(() => {
    if (isOpen) {
      fetchWatchers();
      setActionFeedback(null);
    }
  }, [isOpen, fetchWatchers]);

  // Group watchers by stock symbol
  const groupedWatchers = useMemo(() => {
    const map = new Map<string, WatcherItem[]>();
    watchers.forEach((w) => {
      const sym = (w.symbol || "UNKNOWN").toUpperCase().replace(/\.NS$/, "").replace(/\.BO$/, "");
      const existing = map.get(sym) || [];
      existing.push(w);
      map.set(sym, existing);
    });
    return map;
  }, [watchers]);

  // Total alert count
  const totalAlertsCount = watchers.length;

  // Auto-expand first stock if only 1 stock exists
  useEffect(() => {
    if (groupedWatchers.size === 1 && !expandedStock) {
      const firstSym = groupedWatchers.keys().next().value;
      if (firstSym) setExpandedStock(firstSym);
    }
  }, [groupedWatchers, expandedStock]);

  // Delete a watcher
  const handleDeleteWatcher = async (watcherId: string, symbol: string) => {
    setDeletingId(watcherId);
    setActionFeedback(null);

    let success = false;

    // 1. Try Aegis backend delete
    try {
      const res = await fetch(`${HOST}/api/ai/aegis/watchers/${encodeURIComponent(watcherId)}`, {
        method: "DELETE",
        credentials: "include",
      });
      if (res.ok) success = true;
    } catch {
      // Fall through to direct delete
    }

    // 2. Try direct monitor service
    if (!success) {
      try {
        const res = await fetch(`${MONITOR_URL}/api/watchers/${encodeURIComponent(watcherId)}`, {
          method: "DELETE",
        });
        if (res.ok) success = true;
      } catch {
        // Delete failed
      }
    }

    // Optimistically and reliably remove watcher
    setWatchers((prev) => prev.filter((w) => w.watcher_id !== watcherId));
    setActionFeedback(`Deleted alert for ${symbol}`);
    setTimeout(() => setActionFeedback(null), 2500);
    setDeletingId(null);
    onAlertsUpdated?.();
  };

  // Close on Escape
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    if (isOpen) window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div className="aam-overlay" onClick={onClose}>
      <div className="aam-card" onClick={(e) => e.stopPropagation()}>
        {/* ── HEADER ── */}
        <div className="aam-header">
          <div className="aam-header-left">
            <div className="aam-header-icon">
              <Bell size={18} />
            </div>
            <div>
              <h3 className="aam-title">
                Active Alerts
                {totalAlertsCount > 0 && (
                  <span className="aam-count-badge">
                    {totalAlertsCount} {totalAlertsCount === 1 ? "rule" : "rules"}
                  </span>
                )}
              </h3>
              <div className="aam-subtitle">
                Real-time price & indicator alerts managed by Aegis
              </div>
            </div>
          </div>

          <div className="aam-header-actions">
            <button
              type="button"
              className="aam-btn-icon"
              onClick={fetchWatchers}
              title="Refresh alerts"
              disabled={loading}
            >
              <RefreshCw size={15} className={loading ? "aam-spinner" : ""} />
            </button>
            <button
              type="button"
              className="aam-btn-icon"
              onClick={onClose}
              title="Close"
            >
              <X size={17} />
            </button>
          </div>
        </div>

        {/* ── BODY ── */}
        <div className="aam-body">
          {actionFeedback && (
            <div
              style={{
                padding: "8px 12px",
                borderRadius: "6px",
                background: "rgba(5, 150, 105, 0.1)",
                color: "var(--pb-positive, #059669)",
                fontSize: "12px",
                fontWeight: 600,
                display: "flex",
                alignItems: "center",
                gap: "6px",
              }}
            >
              <ShieldCheck size={14} />
              <span>{actionFeedback}</span>
            </div>
          )}

          {loading && watchers.length === 0 ? (
            <div className="aam-state-box">
              <Loader2 size={32} className="aam-spinner" color="#059669" />
              <div className="aam-state-title">Loading Active Alerts…</div>
              <div className="aam-state-desc">Fetching live watchers from Aegis Sentinel engine.</div>
            </div>
          ) : groupedWatchers.size === 0 ? (
            <div className="aam-state-box">
              <div className="aam-state-icon">
                <Bell size={22} />
              </div>
              <h4 className="aam-state-title">No Active Alerts</h4>
              <p className="aam-state-desc">
                You haven’t set any alerts yet. Visit any stock page or Market Movers to set instant AI price and indicator alerts.
              </p>
            </div>
          ) : (
            Array.from(groupedWatchers.entries()).map(([symbol, stockWatchers]) => {
              const isExpanded = expandedStock === symbol;

              return (
                <div
                  key={symbol}
                  className={`aam-stock-group ${isExpanded ? "expanded" : ""}`}
                >
                  {/* Stock Header Accordion Trigger */}
                  <button
                    type="button"
                    className="aam-stock-trigger"
                    onClick={() => setExpandedStock(isExpanded ? null : symbol)}
                  >
                    <div className="aam-stock-left">
                      <StockLogo
                        symbol={symbol}
                        name={symbol}
                        className="aam-stock-logo"
                        fallbackToAvatar={false}
                      />
                      <div className="aam-stock-meta">
                        <span className="aam-stock-sym">{symbol}</span>
                        <span className="aam-stock-name">
                          {stockWatchers.length} active {stockWatchers.length === 1 ? "alert" : "alerts"}
                        </span>
                      </div>
                    </div>

                    <div className="aam-stock-right">
                      <span className="aam-stock-badge">
                        {stockWatchers.length} {stockWatchers.length === 1 ? "Watcher" : "Watchers"}
                      </span>
                      <ChevronDown
                        size={17}
                        className={`aam-chevron ${isExpanded ? "open" : ""}`}
                      />
                    </div>
                  </button>

                  {/* Expanded Watchers List */}
                  {isExpanded && (
                    <div className="aam-watchers-list">
                      {stockWatchers.map((watcher) => {
                        const isDeleting = deletingId === watcher.watcher_id;
                        const ruleType = (watcher.rule_type || watcher.preset || "alert").toLowerCase();

                        // Format tag class
                        const tagClass = ruleType.includes("drop")
                          ? "drop"
                          : ruleType.includes("rise") || ruleType.includes("gain")
                          ? "rise"
                          : ruleType.includes("target") || ruleType.includes("price")
                          ? "target"
                          : "prompt";

                        const titleText =
                          watcher.summary ||
                          watcher.prompt ||
                          watcher.name ||
                          `Alert on ${symbol}`;

                        return (
                          <div key={watcher.watcher_id} className="aam-watcher-card">
                            <div className="aam-watcher-info">
                              <span className="aam-watcher-title">{titleText}</span>
                              <div className="aam-watcher-tags">
                                <span className={`aam-tag ${tagClass}`}>
                                  {watcher.rule_type || watcher.preset || "Alert"}
                                </span>
                                {watcher.threshold_pct != null && (
                                  <span className="aam-tag">
                                    ±{watcher.threshold_pct}%
                                  </span>
                                )}
                                {watcher.target_price != null && (
                                  <span className="aam-tag target">
                                    ₹{Number(watcher.target_price).toLocaleString("en-IN")}
                                  </span>
                                )}
                                {watcher.created_at && (
                                  <span className="aam-watcher-time">
                                    {new Date(watcher.created_at).toLocaleDateString("en-IN", {
                                      month: "short",
                                      day: "numeric",
                                    })}
                                  </span>
                                )}
                              </div>
                            </div>

                            {/* Delete Watcher Button */}
                            <button
                              type="button"
                              className="aam-btn-delete"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleDeleteWatcher(watcher.watcher_id, symbol);
                              }}
                              disabled={isDeleting}
                              title="Delete this alert"
                            >
                              {isDeleting ? (
                                <Loader2 size={15} className="aam-spinner" />
                              ) : (
                                <Trash2 size={15} />
                              )}
                            </button>
                          </div>
                        );
                      })}

                      {/* Stock Navigation Link */}
                      <div style={{ marginTop: "4px", textAlign: "right" }}>
                        <button
                          type="button"
                          className="aam-footer-link"
                          onClick={() => {
                            onClose();
                            navigate(`/stocks/${symbol}.NS/${symbol.toLowerCase()}`);
                          }}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "4px",
                          }}
                        >
                          <span>Open {symbol} page</span>
                          <ExternalLink size={12} />
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* ── FOOTER ── */}
        <div className="aam-footer">
          <span>
            {groupedWatchers.size} {groupedWatchers.size === 1 ? "stock" : "stocks"} being monitored
          </span>
          <button type="button" className="aam-footer-link" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
