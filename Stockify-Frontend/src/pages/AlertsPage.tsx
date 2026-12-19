/**
 * AlertsPage.tsx
 * ─────────────────────────────────────────────────────────────
 * Full-page view for PaperBull Active Alerts & Watcher Management.
 * Matches PaperBull Light Theme (Explore, Dashboard, Market Movers).
 * ─────────────────────────────────────────────────────────────
 */

import { useState, useEffect, useCallback, useContext, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import {
  Bell,
  Trash2,
  RefreshCw,
  ArrowLeft,
  Search,
  ExternalLink,
  Loader2,
  ShieldCheck,
  Plus,
  Quote,
  LayoutList,
  LayoutGrid,
  CheckCircle2,
  CheckSquare,
  X,
} from "lucide-react";
import StockLogo from "../components/common/StockLogo";
import { AuthContext } from "../auth/AuthProvider";
import "../Styles/alertsPage.css";

interface WatcherItem {
  watcher_id: string;
  symbol: string;
  rule_type?: string;
  preset?: string;
  name?: string;
  prompt?: string;
  summary?: string;
  threshold_pct?: number;
  target_price?: number;
  comparison?: string;
  created_at?: string;
  user_id?: string;
  userId?: string;
  strategy?: any;
  conditions?: any[];
  is_active?: boolean;
  notify_inapp?: boolean;
  notify_telegram?: boolean;
  notify_whatsapp?: boolean;
  notify_email?: boolean;
  [key: string]: any;
}

interface ParsedCondition {
  id: string;
  type: "price" | "percent" | "rsi" | "ma" | "custom";
  label: string;
  expression: string;
  badge?: string;
}

interface WatcherConditionData {
  logic: "AND" | "OR" | null;
  conditions: ParsedCondition[];
  originalPrompt?: string | null;
  summaryText?: string | null;
  ruleCategory: string;
}

/**
 * Extracts and formats all specified conditions from an Aegis watcher rule
 */
function getSpecifiedConditions(watcher: WatcherItem, symbol: string): WatcherConditionData {
  const conditions: ParsedCondition[] = [];
  const strat = watcher.strategy;
  let logic: "AND" | "OR" | null = null;

  // 1. Check strategy or nested conditions array
  const rawConds = Array.isArray(strat?.conditions)
    ? strat.conditions
    : Array.isArray(watcher.conditions)
    ? watcher.conditions
    : [];

  if (rawConds.length > 0) {
    logic = (strat?.operator || "AND").toUpperCase() as "AND" | "OR";
    rawConds.forEach((c: any, idx: number) => {
      const ind = (c.indicator || c.type || "price").toLowerCase();
      const comp = c.comparison || c.op || "<=";
      const val = c.value ?? c.threshold ?? c.target;
      const compSym = comp === "<=" ? "≤" : comp === ">=" ? "≥" : comp === "==" ? "=" : comp;

      if (ind.includes("rsi")) {
        conditions.push({
          id: `rsi-${idx}`,
          type: "rsi",
          label: val <= 35 ? "RSI Oversold Level" : "RSI Overbought Level",
          expression: `RSI(${c.params?.period || 14}) ${compSym} ${val}`,
          badge: "MOMENTUM",
        });
      } else if (ind.includes("price") || ind.includes("target")) {
        conditions.push({
          id: `price-${idx}`,
          type: "price",
          label: compSym === "≤" ? "Price Floor / Dip" : "Price Breakout",
          expression: `Stock Price ${compSym} ₹${Number(val).toLocaleString("en-IN")}`,
          badge: "TARGET",
        });
      } else if (ind.includes("drop") || ind.includes("loss")) {
        conditions.push({
          id: `drop-${idx}`,
          type: "percent",
          label: "Intraday Drop Limit",
          expression: `Price Drop ≥ ${Math.abs(Number(val))}%`,
          badge: "STOP LOSS",
        });
      } else if (ind.includes("rise") || ind.includes("gain")) {
        conditions.push({
          id: `gain-${idx}`,
          type: "percent",
          label: "Intraday Gain Trigger",
          expression: `Price Rise ≥ ${Math.abs(Number(val))}%`,
          badge: "PROFIT TARGET",
        });
      } else if (ind.includes("sma") || ind.includes("ema")) {
        conditions.push({
          id: `ma-${idx}`,
          type: "ma",
          label: `${ind.toUpperCase()} Moving Average`,
          expression: `${ind.toUpperCase()}(${c.params?.period || 20}) ${compSym} ₹${Number(val).toLocaleString("en-IN")}`,
          badge: "TREND",
        });
      } else {
        conditions.push({
          id: `custom-${idx}`,
          type: "custom",
          label: "Indicator Condition",
          expression: `${c.indicator || "Value"} ${compSym} ${val}`,
          badge: "RULE",
        });
      }
    });
  }

  // 2. Direct target_price field if not already included
  if (watcher.target_price != null && !conditions.some((c) => c.type === "price")) {
    let comp = watcher.comparison;
    if (!comp) {
      if (watcher.prompt && /below|under|drop|fall|dip|less/i.test(watcher.prompt)) {
        comp = "<=";
      } else if (watcher.prompt && /above|over|greater|cross|reach|rise|hit/i.test(watcher.prompt)) {
        comp = ">=";
      } else {
        comp = ">=";
      }
    }
    const compSym = comp === "<=" || comp === "<" ? "≤" : "≥";
    conditions.push({
      id: "target-price",
      type: "price",
      label: compSym === "≤" ? "Price Falls Below Target" : "Price Crosses Above Target",
      expression: `Stock Price ${compSym} ₹${Number(watcher.target_price).toLocaleString("en-IN")}`,
      badge: "TARGET PRICE",
    });
  }

  // 3. Direct threshold_pct field if not already included
  if (watcher.threshold_pct != null && !conditions.some((c) => c.type === "percent")) {
    const rType = (watcher.rule_type || watcher.preset || "").toLowerCase();
    if (rType.includes("drop")) {
      conditions.push({
        id: "drop-pct",
        type: "percent",
        label: "Maximum Drop Limit",
        expression: `Intraday Drop ≥ ${watcher.threshold_pct}%`,
        badge: "STOP LOSS",
      });
    } else if (rType.includes("gain") || rType.includes("rise")) {
      conditions.push({
        id: "rise-pct",
        type: "percent",
        label: "Profit Target Surge",
        expression: `Intraday Surge ≥ ${watcher.threshold_pct}%`,
        badge: "PROFIT TARGET",
      });
    } else {
      conditions.push({
        id: "swing-pct",
        type: "percent",
        label: "Price Volatility Swing",
        expression: `Intraday Move ≥ ±${watcher.threshold_pct}%`,
        badge: "VOLATILITY",
      });
    }
  }

  // 4. Indicator presets
  const preset = (watcher.preset || watcher.rule_type || "").toLowerCase();
  if (preset.includes("rsi_oversold") && !conditions.some((c) => c.type === "rsi")) {
    conditions.push({
      id: "rsi-oversold",
      type: "rsi",
      label: "Oversold Reversal Trigger",
      expression: "RSI(14) ≤ 30 (Extreme Oversold)",
      badge: "RSI ALERT",
    });
  } else if (preset.includes("rsi_overbought") && !conditions.some((c) => c.type === "rsi")) {
    conditions.push({
      id: "rsi-overbought",
      type: "rsi",
      label: "Overbought Exhaustion Trigger",
      expression: "RSI(14) ≥ 70 (Overbought)",
      badge: "RSI ALERT",
    });
  }

  // 5. Fallback if no specific condition could be inferred
  if (conditions.length === 0) {
    if (watcher.prompt) {
      conditions.push({
        id: "prompt-cond",
        type: "custom",
        label: "AI Monitored Instruction",
        expression: watcher.prompt,
        badge: "AI SPECIFIED",
      });
    } else if (watcher.summary) {
      conditions.push({
        id: "summary-cond",
        type: "custom",
        label: "Aegis Sentinel Condition",
        expression: watcher.summary,
        badge: "AUTO SPECIFIED",
      });
    } else {
      conditions.push({
        id: "default-cond",
        type: "custom",
        label: "Active Monitoring Condition",
        expression: `Real-time tick monitoring active for ${symbol}`,
        badge: "WATCHER",
      });
    }
  }

  return {
    logic: conditions.length > 1 ? logic || "AND" : null,
    conditions,
    originalPrompt: watcher.prompt || null,
    summaryText: watcher.summary || null,
    ruleCategory: preset || watcher.rule_type || "Sentinel Alert",
  };
}

const HOST = (import.meta as any).env?.VITE_HOST_ADDRESS || "";
const MONITOR_URL = (import.meta as any).env?.VITE_MONITOR_URL ?? "http://localhost:8001";

export default function AlertsPage() {
  const { user } = useContext(AuthContext);
  const navigate = useNavigate();

  const [watchers, setWatchers] = useState<WatcherItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeFilter, setActiveFilter] = useState<"all" | "target" | "drop" | "surge" | "technical">("all");
  const [viewMode, setViewMode] = useState<"table" | "grid">("table");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchDeleting, setBatchDeleting] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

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
          loaded = Array.isArray(data) ? data : (data.watchers || []);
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
    fetchWatchers();
  }, [fetchWatchers]);

  // Distinct stock count
  const totalStocksCount = useMemo(() => {
    const set = new Set<string>();
    watchers.forEach((w) => {
      const sym = (w.symbol || "").toUpperCase().replace(/\.NS$/, "").replace(/\.BO$/, "");
      if (sym) set.add(sym);
    });
    return set.size;
  }, [watchers]);

  // Category counts for quick filter tabs
  const filterCounts = useMemo(() => {
    return {
      all: watchers.length,
      target: watchers.filter(w => w.target_price != null || (w.rule_type || w.preset || "").includes("target")).length,
      drop: watchers.filter(w => (w.rule_type || w.preset || "").includes("drop")).length,
      surge: watchers.filter(w => (w.rule_type || w.preset || "").includes("gain") || (w.rule_type || w.preset || "").includes("rise")).length,
      technical: watchers.filter(w => (w.rule_type || w.preset || "").includes("rsi") || (w.rule_type || w.preset || "").includes("ma")).length,
    };
  }, [watchers]);

  // Filtered watcher list based on search and tab
  const filteredWatchers = useMemo(() => {
    let list = watchers;

    if (activeFilter === "target") {
      list = list.filter(w => w.target_price != null || (w.rule_type || w.preset || "").includes("target"));
    } else if (activeFilter === "drop") {
      list = list.filter(w => (w.rule_type || w.preset || "").includes("drop"));
    } else if (activeFilter === "surge") {
      list = list.filter(w => (w.rule_type || w.preset || "").includes("gain") || (w.rule_type || w.preset || "").includes("rise"));
    } else if (activeFilter === "technical") {
      list = list.filter(w => (w.rule_type || w.preset || "").includes("rsi") || (w.rule_type || w.preset || "").includes("ma"));
    }

    const q = searchQuery.trim().toUpperCase();
    if (!q) return list;

    return list.filter(w => {
      const sym = (w.symbol || "").toUpperCase();
      const prompt = (w.prompt || "").toUpperCase();
      const name = (w.name || "").toUpperCase();
      const summary = (w.summary || "").toUpperCase();
      return sym.includes(q) || prompt.includes(q) || name.includes(q) || summary.includes(q);
    });
  }, [watchers, activeFilter, searchQuery]);

  // Selection state helpers
  const isAllSelected = useMemo(() => {
    if (filteredWatchers.length === 0) return false;
    return filteredWatchers.every((w) => selectedIds.has(w.watcher_id));
  }, [filteredWatchers, selectedIds]);

  const isSomeSelected = useMemo(() => {
    if (filteredWatchers.length === 0) return false;
    const count = filteredWatchers.filter((w) => selectedIds.has(w.watcher_id)).length;
    return count > 0 && count < filteredWatchers.length;
  }, [filteredWatchers, selectedIds]);

  const handleToggleSelectAll = () => {
    if (isAllSelected) {
      setSelectedIds(new Set());
    } else {
      const next = new Set<string>();
      filteredWatchers.forEach((w) => next.add(w.watcher_id));
      setSelectedIds(next);
    }
  };

  const handleToggleSelect = (watcherId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(watcherId)) {
        next.delete(watcherId);
      } else {
        next.add(watcherId);
      }
      return next;
    });
  };

  // Batch delete selected watchers
  const handleDeleteSelected = async () => {
    if (selectedIds.size === 0) return;
    setBatchDeleting(true);
    const idsToDelete = Array.from(selectedIds);
    const count = idsToDelete.length;

    // Optimistically update
    setWatchers((prev) => prev.filter((w) => !selectedIds.has(w.watcher_id)));
    setSelectedIds(new Set());

    // Execute deletion in parallel
    await Promise.allSettled(
      idsToDelete.map(async (id) => {
        try {
          const res = await fetch(`${HOST}/api/ai/aegis/watchers/${encodeURIComponent(id)}`, {
            method: "DELETE",
            credentials: "include",
          });
          if (!res.ok) {
            await fetch(`${MONITOR_URL}/api/watchers/${encodeURIComponent(id)}`, { method: "DELETE" });
          }
        } catch {
          try {
            await fetch(`${MONITOR_URL}/api/watchers/${encodeURIComponent(id)}`, { method: "DELETE" });
          } catch (_) {}
        }
      })
    );

    setToastMsg(`Deleted ${count} alert${count > 1 ? "s" : ""}`);
    setTimeout(() => setToastMsg(null), 3000);
    setBatchDeleting(false);
  };

  // Delete a single watcher
  const handleDeleteWatcher = async (watcherId: string, symbol: string) => {
    setDeletingId(watcherId);
    setToastMsg(null);

    // Also remove from selection if present
    setSelectedIds((prev) => {
      if (!prev.has(watcherId)) return prev;
      const next = new Set(prev);
      next.delete(watcherId);
      return next;
    });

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

    // Optimistically update
    setWatchers((prev) => prev.filter((w) => w.watcher_id !== watcherId));
    setToastMsg(`Deleted alert for ${symbol}`);
    setTimeout(() => setToastMsg(null), 3000);
    setDeletingId(null);
  };

  const totalAlertsCount = watchers.length;

  return (
    <div className="pb-alerts-page">
      {/* ── STREAMLINED TERMINAL HEADER BAR ── */}
      <div className="pb-terminal-header">
        <div className="pb-header-left">
          <button
            type="button"
            className="pb-back-btn"
            onClick={() => navigate("/dashboard", { state: { tab: "Explore" } })}
            title="Return to Explore"
          >
            <ArrowLeft size={15} />
            <span>Explore</span>
          </button>

          <div className="pb-header-divider" />

          <div className="pb-header-title-box">
            <div className="pb-header-icon-badge">
              <Bell size={16} />
            </div>
            <div>
              <h1 className="pb-header-title">Active Alerts & Sentinel Watchers</h1>
              <span className="pb-header-subtitle">
                {totalStocksCount} Stocks Monitored · {totalAlertsCount} Active Alert Rules
              </span>
            </div>
          </div>
        </div>

        <div className="pb-header-actions">
          {/* View Mode Toggle: Table (Dense) vs Grid (Cards) */}
          <div className="pb-view-toggle">
            <button
              type="button"
              className={`pb-view-btn ${viewMode === "table" ? "active" : ""}`}
              onClick={() => setViewMode("table")}
              title="Compact Pro Table (Fits 100+ stocks on screen)"
            >
              <LayoutList size={14} />
              <span>Table</span>
            </button>
            <button
              type="button"
              className={`pb-view-btn ${viewMode === "grid" ? "active" : ""}`}
              onClick={() => setViewMode("grid")}
              title="Multi-column Card Grid"
            >
              <LayoutGrid size={14} />
              <span>Grid</span>
            </button>
          </div>

          <button
            type="button"
            className="pb-refresh-btn"
            onClick={fetchWatchers}
            disabled={loading}
            title="Refresh active watchers"
          >
            <RefreshCw size={13} className={loading ? "pb-alerts-spinner" : ""} />
            <span>Refresh</span>
          </button>

          <button
            type="button"
            className="pb-new-alert-btn"
            onClick={() => navigate("/market-movers")}
            title="Browse market movers to set new alerts"
          >
            <Plus size={14} />
            <span>Set Alert</span>
          </button>
        </div>
      </div>

      {/* ── TOAST NOTIFICATION ── */}
      {toastMsg && (
        <div className="pb-toast">
          <ShieldCheck size={15} />
          <span>{toastMsg}</span>
        </div>
      )}

      {/* ── COMPACT TOOLBAR & FILTER TABS ── */}
      <div className="pb-terminal-toolbar">
        {/* Instant Search Input */}
        <div className="pb-terminal-search">
          <Search size={14} className="pb-terminal-search-icon" />
          <input
            type="text"
            className="pb-terminal-search-input"
            placeholder="Search by symbol, prompt, or condition…"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          {searchQuery && (
            <button
              type="button"
              className="pb-search-clear-btn"
              onClick={() => setSearchQuery("")}
            >
              <X size={13} />
            </button>
          )}
        </div>

        {/* Quick Filter Tabs */}
        <div className="pb-filter-tabs">
          <button
            type="button"
            className={`pb-filter-pill ${activeFilter === "all" ? "active" : ""}`}
            onClick={() => setActiveFilter("all")}
          >
            <span>All Alerts</span>
            <span className="pb-filter-pill-count">{filterCounts.all}</span>
          </button>

          <button
            type="button"
            className={`pb-filter-pill ${activeFilter === "target" ? "active" : ""}`}
            onClick={() => setActiveFilter("target")}
          >
            <span>Price Targets</span>
            <span className="pb-filter-pill-count">{filterCounts.target}</span>
          </button>

          <button
            type="button"
            className={`pb-filter-pill ${activeFilter === "drop" ? "active" : ""}`}
            onClick={() => setActiveFilter("drop")}
          >
            <span>Drop Guards</span>
            <span className="pb-filter-pill-count">{filterCounts.drop}</span>
          </button>

          <button
            type="button"
            className={`pb-filter-pill ${activeFilter === "surge" ? "active" : ""}`}
            onClick={() => setActiveFilter("surge")}
          >
            <span>Surge / Profit</span>
            <span className="pb-filter-pill-count">{filterCounts.surge}</span>
          </button>

          <button
            type="button"
            className={`pb-filter-pill ${activeFilter === "technical" ? "active" : ""}`}
            onClick={() => setActiveFilter("technical")}
          >
            <span>Technicals & RSI</span>
            <span className="pb-filter-pill-count">{filterCounts.technical}</span>
          </button>
        </div>

        {/* Quick Select All Toggle Button */}
        {filteredWatchers.length > 0 && (
          <button
            type="button"
            className={`pb-select-all-btn ${isAllSelected ? "active" : ""}`}
            onClick={handleToggleSelectAll}
            title={isAllSelected ? "Deselect all alerts" : "Select all alerts"}
          >
            <CheckSquare size={13} />
            <span>{isAllSelected ? "Deselect All" : `Select All (${filteredWatchers.length})`}</span>
          </button>
        )}
      </div>

      {/* ── BATCH ACTION BAR (When 1+ alerts selected) ── */}
      {selectedIds.size > 0 && (
        <div className="pb-batch-bar">
          <div className="pb-batch-left">
            <CheckCircle2 size={16} className="pb-batch-icon" />
            <span className="pb-batch-count">
              <strong>{selectedIds.size}</strong> of {filteredWatchers.length} alerts selected
            </span>
            {!isAllSelected && (
              <button
                type="button"
                className="pb-batch-link-btn"
                onClick={handleToggleSelectAll}
              >
                Select all ({filteredWatchers.length})
              </button>
            )}
            <button
              type="button"
              className="pb-batch-link-btn"
              onClick={() => setSelectedIds(new Set())}
            >
              Deselect all
            </button>
          </div>

          <div className="pb-batch-right">
            <button
              type="button"
              className="pb-btn-batch-delete"
              onClick={handleDeleteSelected}
              disabled={batchDeleting}
            >
              {batchDeleting ? (
                <Loader2 size={13} className="pb-alerts-spinner" />
              ) : (
                <Trash2 size={13} />
              )}
              <span>Delete Selected ({selectedIds.size})</span>
            </button>
          </div>
        </div>
      )}

      {/* ── MAIN CONTENT AREA ── */}
      {loading && watchers.length === 0 ? (
        <div className="pb-alerts-empty">
          <Loader2 size={32} className="pb-alerts-spinner" color="#059669" />
          <h3 className="pb-alerts-empty-title">Loading Active Watchers…</h3>
          <p className="pb-alerts-empty-desc">
            Syncing live watcher rules and condition trees from Aegis Sentinel.
          </p>
        </div>
      ) : filteredWatchers.length === 0 ? (
        <div className="pb-alerts-empty">
          <div className="pb-alerts-empty-icon">
            <Bell size={24} />
          </div>
          <h3 className="pb-alerts-empty-title">
            {searchQuery ? "No Matching Alerts Found" : "No Active Alerts in this Category"}
          </h3>
          <p className="pb-alerts-empty-desc">
            {searchQuery
              ? `No active rules match "${searchQuery}". Clear your search or try another ticker.`
              : "No watchers match the selected category filter."}
          </p>
          <button
            type="button"
            className="pb-new-alert-btn"
            style={{ marginTop: "10px" }}
            onClick={() => {
              setSearchQuery("");
              setActiveFilter("all");
            }}
          >
            Reset Filters
          </button>
        </div>
      ) : viewMode === "table" ? (
        /* ══════════════════════════════════════════════════════════════════
           PRO COMPACT DATA TABLE (Fits 100+ stocks on screen seamlessly)
        ══════════════════════════════════════════════════════════════════ */
        <div className="pb-table-wrap">
          <table className="pb-pro-table">
            <thead>
              <tr>
                {/* SELECT ALL CHECKBOX */}
                <th style={{ width: "38px", textAlign: "center" }}>
                  <input
                    type="checkbox"
                    className="pb-checkbox"
                    checked={isAllSelected}
                    ref={(el) => {
                      if (el) el.indeterminate = isSomeSelected;
                    }}
                    onChange={handleToggleSelectAll}
                    title={isAllSelected ? "Deselect all alerts" : "Select all alerts"}
                  />
                </th>
                <th style={{ width: "170px" }}>Stock</th>
                <th>Specified Condition</th>
                <th style={{ width: "32%" }}>User Instruction / Summary</th>
                <th style={{ width: "140px" }}>Rule & Channels</th>
                <th style={{ width: "95px" }}>Status</th>
                <th style={{ width: "85px", textAlign: "right" }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredWatchers.map((watcher) => {
                const symbol = (watcher.symbol || "UNKNOWN")
                  .toUpperCase()
                  .replace(/\.NS$/, "")
                  .replace(/\.BO$/, "");

                const conditionData = getSpecifiedConditions(watcher, symbol);
                const isDeleting = deletingId === watcher.watcher_id;
                const isSelected = selectedIds.has(watcher.watcher_id);

                const ruleType = (watcher.rule_type || watcher.preset || "alert").toLowerCase();
                const tagClass = ruleType.includes("drop")
                  ? "drop"
                  : ruleType.includes("rise") || ruleType.includes("gain")
                  ? "rise"
                  : ruleType.includes("target") || ruleType.includes("price")
                  ? "target"
                  : "prompt";

                return (
                  <tr
                    key={watcher.watcher_id}
                    className={`pb-table-row ${isSelected ? "selected" : ""}`}
                    onClick={() => handleToggleSelect(watcher.watcher_id)}
                  >
                    {/* 0. SELECTION CHECKBOX */}
                    <td style={{ textAlign: "center" }} onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        className="pb-checkbox"
                        checked={isSelected}
                        onChange={() => handleToggleSelect(watcher.watcher_id)}
                      />
                    </td>

                    {/* 1. STOCK IDENTITY */}
                    <td>
                      <div
                        className="pb-table-stock-cell"
                        onClick={(e) => {
                          e.stopPropagation();
                          navigate(`/stocks/${symbol}.NS/${symbol.toLowerCase()}`);
                        }}
                        title={`View ${symbol} full chart`}
                      >
                        <StockLogo
                          symbol={symbol}
                          name={symbol}
                          className="pb-table-logo"
                          fallbackToAvatar={false}
                        />
                        <div className="pb-table-stock-info">
                          <div className="pb-table-sym-row">
                            <span className="pb-table-sym">{symbol}</span>
                            <span className="pb-table-exchange">NSE</span>
                          </div>
                          <span className="pb-table-stock-name">
                            {watcher.name || `${symbol} Alert`}
                          </span>
                        </div>
                      </div>
                    </td>

                    {/* 2. SPECIFIED CONDITIONS (Readable chips directly visible) */}
                    <td>
                      <div className="pb-table-conditions-cell">
                        {conditionData.conditions.map((cond, idx) => (
                          <div key={cond.id || idx} className="pb-table-cond-item">
                            <div className="pb-table-cond-chip">
                              <span className="pb-chip-type-tag">{cond.badge || "RULE"}</span>
                              <span className="pb-chip-label">{cond.label}:</span>
                              <strong className="pb-chip-expr">{cond.expression}</strong>
                            </div>
                            {idx < conditionData.conditions.length - 1 && (
                              <span className="pb-condition-connector">
                                {conditionData.logic || "AND"}
                              </span>
                            )}
                          </div>
                        ))}
                      </div>
                    </td>

                    {/* 3. USER SPECIFIED INSTRUCTION / PROMPT */}
                    <td>
                      <div className="pb-table-prompt-cell">
                        {conditionData.originalPrompt ? (
                          <div className="pb-table-prompt-box">
                            <Quote size={12} className="pb-table-prompt-quote-icon" />
                            <span className="pb-table-prompt-text" title={conditionData.originalPrompt}>
                              “{conditionData.originalPrompt}”
                            </span>
                          </div>
                        ) : conditionData.summaryText ? (
                          <span className="pb-table-summary-text" title={conditionData.summaryText}>
                            {conditionData.summaryText}
                          </span>
                        ) : (
                          <span className="pb-table-muted-text">—</span>
                        )}
                      </div>
                    </td>

                    {/* 4. RULE CATEGORY & CHANNELS */}
                    <td>
                      <div className="pb-table-meta-cell">
                        <span className={`pb-tag ${tagClass}`}>
                          {watcher.rule_type || watcher.preset || "Alert"}
                        </span>
                        <div className="pb-channels-row mini">
                          {watcher.notify_inapp !== false && (
                            <span className="pb-channel-pill inapp" title="In-App Notification">
                              In-App
                            </span>
                          )}
                          {watcher.notify_telegram && (
                            <span className="pb-channel-pill tg" title="Telegram Bot Alert">
                              TG
                            </span>
                          )}
                          {watcher.notify_email && (
                            <span className="pb-channel-pill email" title="Email Notification">
                              Mail
                            </span>
                          )}
                        </div>
                      </div>
                    </td>

                    {/* 5. LIVE STATUS */}
                    <td>
                      <div className="pb-table-status-cell">
                        <span className="pb-pulse-dot" />
                        <span className="pb-status-text">Active</span>
                      </div>
                    </td>

                    {/* 6. ACTIONS (DELETE & VIEW CHART) */}
                    <td style={{ textAlign: "right" }} onClick={(e) => e.stopPropagation()}>
                      <div className="pb-table-actions-cell">
                        <button
                          type="button"
                          className="pb-btn-action-delete"
                          onClick={() => handleDeleteWatcher(watcher.watcher_id, symbol)}
                          disabled={isDeleting}
                          title={`Delete alert for ${symbol}`}
                        >
                          {isDeleting ? (
                            <Loader2 size={13} className="pb-alerts-spinner" />
                          ) : (
                            <Trash2 size={13} />
                          )}
                        </button>

                        <button
                          type="button"
                          className="pb-btn-action-link"
                          onClick={() => navigate(`/stocks/${symbol}.NS/${symbol.toLowerCase()}`)}
                          title={`Open ${symbol} in Stock View`}
                        >
                          <ExternalLink size={13} />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        /* ══════════════════════════════════════════════════════════════════
           MULTI-COLUMN DENSE GRID VIEW (3 cards per row, no vertical waste)
        ══════════════════════════════════════════════════════════════════ */
        <div className="pb-dense-grid">
          {filteredWatchers.map((watcher) => {
            const symbol = (watcher.symbol || "UNKNOWN")
              .toUpperCase()
              .replace(/\.NS$/, "")
              .replace(/\.BO$/, "");

            const conditionData = getSpecifiedConditions(watcher, symbol);
            const isDeleting = deletingId === watcher.watcher_id;
            const isSelected = selectedIds.has(watcher.watcher_id);

            const ruleType = (watcher.rule_type || watcher.preset || "alert").toLowerCase();
            const tagClass = ruleType.includes("drop")
              ? "drop"
              : ruleType.includes("rise") || ruleType.includes("gain")
              ? "rise"
              : ruleType.includes("target") || ruleType.includes("price")
              ? "target"
              : "prompt";

            return (
              <div
                key={watcher.watcher_id}
                className={`pb-dense-card ${isSelected ? "selected" : ""}`}
              >
                {/* CARD HEADER */}
                <div className="pb-dense-card-header">
                  <div className="pb-dense-card-stock">
                    <input
                      type="checkbox"
                      className="pb-checkbox"
                      checked={isSelected}
                      onChange={() => handleToggleSelect(watcher.watcher_id)}
                      onClick={(e) => e.stopPropagation()}
                    />
                    <div
                      style={{ display: "flex", alignItems: "center", gap: "8px", cursor: "pointer" }}
                      onClick={() => navigate(`/stocks/${symbol}.NS/${symbol.toLowerCase()}`)}
                      title={`View ${symbol} chart`}
                    >
                      <StockLogo
                        symbol={symbol}
                        name={symbol}
                        className="pb-dense-logo"
                        fallbackToAvatar={false}
                      />
                      <div>
                        <div className="pb-table-sym-row">
                          <span className="pb-table-sym">{symbol}</span>
                          <span className="pb-table-exchange">NSE</span>
                        </div>
                        <span className="pb-dense-stock-name">
                          {watcher.name || `${symbol} Alert`}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="pb-dense-card-header-actions">
                    <span className={`pb-tag ${tagClass}`}>
                      {watcher.rule_type || watcher.preset || "Alert"}
                    </span>
                    <button
                      type="button"
                      className="pb-btn-action-delete"
                      onClick={() => handleDeleteWatcher(watcher.watcher_id, symbol)}
                      disabled={isDeleting}
                      title="Delete this alert"
                    >
                      {isDeleting ? (
                        <Loader2 size={13} className="pb-alerts-spinner" />
                      ) : (
                        <Trash2 size={13} />
                      )}
                    </button>
                  </div>
                </div>

                {/* SPECIFIED CONDITIONS */}
                <div className="pb-dense-conditions-wrap">
                  <div className="pb-dense-cond-header">
                    <span className="pb-dense-cond-title">SPECIFIED CONDITION</span>
                    <div className="pb-condition-live-badge">
                      <span className="pb-pulse-dot" />
                      <span>LIVE</span>
                    </div>
                  </div>

                  <div className="pb-table-conditions-cell">
                    {conditionData.conditions.map((cond, idx) => (
                      <div key={cond.id || idx} className="pb-table-cond-item">
                        <div className="pb-table-cond-chip">
                          <span className="pb-chip-type-tag">{cond.badge || "RULE"}</span>
                          <span className="pb-chip-label">{cond.label}:</span>
                          <strong className="pb-chip-expr">{cond.expression}</strong>
                        </div>
                        {idx < conditionData.conditions.length - 1 && (
                          <span className="pb-condition-connector">
                            {conditionData.logic || "AND"}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                </div>

                {/* USER PROMPT */}
                {conditionData.originalPrompt && (
                  <div className="pb-dense-prompt-box">
                    <Quote size={11} className="pb-table-prompt-quote-icon" />
                    <span className="pb-dense-prompt-text">
                      “{conditionData.originalPrompt}”
                    </span>
                  </div>
                )}

                {/* CARD FOOTER */}
                <div className="pb-dense-card-footer">
                  <div className="pb-channels-row mini">
                    {watcher.notify_inapp !== false && <span className="pb-channel-pill inapp">In-App</span>}
                    {watcher.notify_telegram && <span className="pb-channel-pill tg">TG</span>}
                    {watcher.notify_email && <span className="pb-channel-pill email">Mail</span>}
                  </div>

                  <button
                    type="button"
                    className="pb-dense-chart-btn"
                    onClick={() => navigate(`/stocks/${symbol}.NS/${symbol.toLowerCase()}`)}
                  >
                    <span>Chart</span>
                    <ExternalLink size={12} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
