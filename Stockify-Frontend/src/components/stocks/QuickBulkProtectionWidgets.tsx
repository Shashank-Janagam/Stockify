/**
 * QuickBulkProtectionWidgets.tsx
 * ─────────────────────────────────────────────────────────────
 * User-facing 1-action protection widgets:
 *  1. Watchlist toggle ("Alert me on all: [ ON ]")
 *  2. Protect my holdings ("You hold 18 stocks. Protect them with: [ Turn on ]")
 * ─────────────────────────────────────────────────────────────
 */

import { useState, useEffect } from "react";
import {
  ShieldCheck,
  Star,
  Briefcase,
  Check,
  Loader2,
} from "lucide-react";

const MONITOR_URL =
  (import.meta as any).env?.VITE_MONITOR_URL ?? "http://localhost:8001";
const BACKEND_URL =
  (import.meta as any).env?.VITE_HOST_ADDRESS ?? "";

/* ─────────────────────────────────────────────────────────────
   1. WATCHLIST PROTECTION TOGGLE
───────────────────────────────────────────────────────────── */
export function WatchlistProtectionWidget({ onUpdated }: { onUpdated?: () => void }) {
  const [watchlistCount, setWatchlistCount] = useState<number>(0);
  const [watchlistSymbols, setWatchlistSymbols] = useState<string[]>([]);
  const [isAlertOn, setIsAlertOn] = useState(false);
  const [activeGroupId, setActiveGroupId] = useState<string | null>(null);

  const [sensitivity, setSensitivity] = useState<number>(3.0);
  const [viaPush, setViaPush] = useState(true);
  const [viaTelegram, setViaTelegram] = useState(false);
  const [loading, setLoading] = useState(false);
  const [userId, setUserId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Check user's watchlist & existing bulk groups
  useEffect(() => {
    fetch(`${BACKEND_URL}/api/user/profile`, { credentials: "include" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.id) setUserId(String(data.id));
      })
      .catch(() => {});

    fetch(`${BACKEND_URL}/api/user/followed`, { credentials: "include" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        const list = data?.followedStocks || [];
        setWatchlistCount(list.length);
        setWatchlistSymbols(
          list
            .map((s: any) => (s.symbol || s)?.replace(/\.(NS|BO)$/i, "").toUpperCase())
            .filter(Boolean)
        );
      })
      .catch(() => {});

    // Check if a watchlist bulk group already exists
    fetch(`${MONITOR_URL}/api/watchers/groups`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        const match = (data?.groups || []).find((g: any) => g.basket_id === "watchlist");
        if (match) {
          setIsAlertOn(match.active);
          setActiveGroupId(match.group_id);
          if (match.threshold_pct) setSensitivity(match.threshold_pct);
        }
      })
      .catch(() => {});
  }, []);

  const handleToggle = async () => {
    setErrorMessage(null);
    if (!isAlertOn && watchlistSymbols.length === 0) {
      setErrorMessage("Your watchlist is empty. Star stocks in PaperBull first.");
      return;
    }

    setLoading(true);
    try {
      if (isAlertOn && activeGroupId) {
        // Turn OFF
        await fetch(`${MONITOR_URL}/api/watchers/groups/${activeGroupId}/toggle`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ active: false }),
        });
        setIsAlertOn(false);
      } else if (!isAlertOn && activeGroupId) {
        // Turn ON existing
        await fetch(`${MONITOR_URL}/api/watchers/groups/${activeGroupId}/toggle`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ active: true }),
        });
        setIsAlertOn(true);
      } else {
        // Create new watchlist group with real symbols
        const res = await fetch(`${MONITOR_URL}/api/watchers/bulk`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            basket_id: "watchlist",
            symbols: watchlistSymbols,
            user_id: userId,
            preset: "daily_move",
            threshold_pct: sensitivity,
            name: `My Watchlist · Move ±${sensitivity}%`,
            notify_inapp: viaPush,
            notify_telegram: viaTelegram,
          }),
        });
        if (res.ok) {
          const data = await res.json();
          setIsAlertOn(true);
          setActiveGroupId(data?.group?.group_id);
        } else {
          const err = await res.json().catch(() => ({}));
          setErrorMessage(err.detail || "Failed to create watchlist alerts");
        }
      }
      onUpdated?.();
    } catch (err) {
      console.error("Watchlist alert toggle failed:", err);
      setErrorMessage("Could not connect to monitor service");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      style={{
        background: "var(--pb-surface, #ffffff)",
        borderRadius: "18px",
        border: "1.5px solid var(--pb-line, #e2e8f0)",
        padding: "18px 22px",
        boxShadow: "0 4px 16px -2px rgba(0, 0, 0, 0.04)",
        fontFamily: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
      }}
    >
      {/* Top Row: Watchlist Name + Toggle Switch */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          <div
            style={{
              width: "36px",
              height: "36px",
              borderRadius: "10px",
              background: "var(--pb-amber-bg, #fef9c3)",
              color: "var(--pb-amber, #a16207)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Star size={18} />
          </div>
          <div>
            <h4 style={{ margin: 0, fontSize: "1.05rem", fontWeight: 800, color: "var(--pb-ink, #0f172a)" }}>
              My Watchlist ({watchlistCount || "—"} stocks)
            </h4>
            <span style={{ fontSize: "0.82rem", color: "var(--pb-muted, #64748b)" }}>
              Alert me automatically on all covered stocks
            </span>
          </div>
        </div>

        {/* 1-Tap Toggle */}
        <button
          type="button"
          onClick={handleToggle}
          disabled={loading || (!isAlertOn && watchlistCount === 0)}
          title={!isAlertOn && watchlistCount === 0 ? "Star stocks first to turn on watchlist alerts" : ""}
          style={{
            border: "none",
            borderRadius: "100px",
            padding: "6px 16px",
            fontSize: "0.85rem",
            fontWeight: 800,
            cursor: !isAlertOn && watchlistCount === 0 ? "not-allowed" : "pointer",
            display: "flex",
            alignItems: "center",
            gap: "6px",
            background: isAlertOn ? "#16a34a" : (!isAlertOn && watchlistCount === 0 ? "#e2e8f0" : "#f1f5f9"),
            color: isAlertOn ? "#ffffff" : (!isAlertOn && watchlistCount === 0 ? "#94a3b8" : "#475569"),
            transition: "all 0.15s ease",
          }}
        >
          {loading ? (
            <Loader2 size={14} className="animate-spin" />
          ) : isAlertOn ? (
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
      </div>

      {errorMessage && (
        <div style={{ marginTop: "10px", fontSize: "0.82rem", color: "var(--pb-negative, #dc2626)", fontWeight: 600 }}>
          {errorMessage}
        </div>
      )}

      {/* Sub-controls */}
      <div
        style={{
          marginTop: "14px",
          paddingTop: "12px",
          borderTop: "1px solid var(--pb-line, #f1f5f9)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: "12px",
        }}
      >
        {/* Moves sensitivity */}
        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <span style={{ fontSize: "0.82rem", color: "var(--pb-muted, #64748b)", fontWeight: 600 }}>
            Notify when a stock moves:
          </span>
          {[3, 5].map((pct) => (
            <button
              key={pct}
              type="button"
              onClick={() => setSensitivity(pct)}
              style={{
                border: "none",
                background: sensitivity === pct ? "#0f172a" : "var(--pb-hover, #f1f5f9)",
                color: sensitivity === pct ? "#ffffff" : "var(--pb-body, #475569)",
                padding: "3px 10px",
                borderRadius: "8px",
                fontSize: "0.8rem",
                fontWeight: 700,
                cursor: "pointer",
              }}
            >
              ±{pct}%
            </button>
          ))}
        </div>

        {/* Via channels */}
        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <span style={{ fontSize: "0.82rem", color: "var(--pb-muted, #64748b)", fontWeight: 600 }}>Via:</span>
          <button
            type="button"
            onClick={() => setViaPush(!viaPush)}
            style={{
              border: "1px solid var(--pb-line, #e2e8f0)",
              background: viaPush ? "var(--pb-positive-bg, #f0fdf4)" : "var(--pb-surface, #ffffff)",
              color: viaPush ? "var(--pb-positive, #15803d)" : "var(--pb-muted, #64748b)",
              padding: "3px 8px",
              borderRadius: "6px",
              fontSize: "0.8rem",
              fontWeight: 600,
              cursor: "pointer",
              display: "flex",
              alignItems: "center",
              gap: "4px",
            }}
          >
            {viaPush && <Check size={12} />} Push
          </button>

          <button
            type="button"
            onClick={() => setViaTelegram(!viaTelegram)}
            style={{
              border: "1px solid var(--pb-line, #e2e8f0)",
              background: viaTelegram ? "var(--pb-positive-bg, #f0fdf4)" : "var(--pb-surface, #ffffff)",
              color: viaTelegram ? "var(--pb-positive, #15803d)" : "var(--pb-muted, #64748b)",
              padding: "3px 8px",
              borderRadius: "6px",
              fontSize: "0.8rem",
              fontWeight: 600,
              cursor: "pointer",
              display: "flex",
              alignItems: "center",
              gap: "4px",
            }}
          >
            {viaTelegram && <Check size={12} />} Telegram
          </button>
        </div>
      </div>
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────
   2. PROTECT MY HOLDINGS WIDGET
───────────────────────────────────────────────────────────── */
export function HoldingsProtectionWidget({ onUpdated }: { onUpdated?: () => void }) {
  const [holdingsCount, setHoldingsCount] = useState<number>(0);
  const [holdingsSymbols, setHoldingsSymbols] = useState<string[]>([]);
  const [isProtected, setIsProtected] = useState(false);
  const [activeGroupId, setActiveGroupId] = useState<string | null>(null);

  const [alertDrop5, setAlertDrop5] = useState(true);
  const [alertLow52w, setAlertLow52w] = useState(true);
  const [dailySummary, setDailySummary] = useState(false);
  const [loading, setLoading] = useState(false);
  const [userId, setUserId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    // 1. Fetch user profile
    fetch(`${BACKEND_URL}/api/user/profile`, { credentials: "include" })
      .then((r) => (r.ok ? r.json() : null))
      .then((profile) => {
        const uid = profile?.id || profile?.userId || profile?.uid;
        if (uid) setUserId(String(uid));

        // 2. Fetch real holdings from PostgreSQL positions
        const holdingsUrl = uid
          ? `${BACKEND_URL}/api/holdings/symbols?user_id=${uid}`
          : `${BACKEND_URL}/api/holdings`;

        return fetch(holdingsUrl, { credentials: "include" });
      })
      .then((r) => (r?.ok ? r.json() : []))
      .then((data) => {
        let syms: string[] = [];
        if (Array.isArray(data)) {
          syms = data
            .map((h: any) => h.symbol?.replace(/\.(NS|BO)$/i, "").toUpperCase())
            .filter(Boolean);
        } else if (data?.symbols && Array.isArray(data.symbols)) {
          syms = data.symbols
            .map((s: any) => (s?.symbol || s)?.replace(/\.(NS|BO)$/i, "").toUpperCase())
            .filter(Boolean);
        } else if (data?.holdings && Array.isArray(data.holdings)) {
          syms = data.holdings
            .map((h: any) => h.symbol?.replace(/\.(NS|BO)$/i, "").toUpperCase())
            .filter(Boolean);
        }
        setHoldingsCount(syms.length);
        setHoldingsSymbols(syms);
      })
      .catch(() => {
        setHoldingsCount(0);
        setHoldingsSymbols([]);
      });

    // Check if holdings bulk group already exists
    fetch(`${MONITOR_URL}/api/watchers/groups`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        const match = (data?.groups || []).find((g: any) => g.basket_id === "holdings");
        if (match) {
          setIsProtected(match.active);
          setActiveGroupId(match.group_id);
        }
      })
      .catch(() => {});
  }, []);

  const handleTurnOn = async () => {
    setErrorMessage(null);
    if (!isProtected && holdingsSymbols.length === 0) {
      setErrorMessage(
        "You have 0 open holdings in your portfolio. Buy delivery stocks first or choose a market basket."
      );
      return;
    }

    setLoading(true);
    try {
      if (isProtected && activeGroupId) {
        await fetch(`${MONITOR_URL}/api/watchers/groups/${activeGroupId}/toggle`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ active: false }),
        });
        setIsProtected(false);
      } else if (!isProtected && activeGroupId) {
        await fetch(`${MONITOR_URL}/api/watchers/groups/${activeGroupId}/toggle`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ active: true }),
        });
        setIsProtected(true);
      } else {
        // Create new holdings protection with REAL symbols
        const res = await fetch(`${MONITOR_URL}/api/watchers/bulk`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            basket_id: "holdings",
            symbols: holdingsSymbols,
            user_id: userId,
            preset: alertDrop5 ? "drop_pct" : "low_52w",
            threshold_pct: 5.0,
            name: "My Holdings Protection · Drop ≥ 5%",
            notify_inapp: true,
            notify_telegram: true,
          }),
        });
        if (res.ok) {
          const data = await res.json();
          setIsProtected(true);
          setActiveGroupId(data?.group?.group_id);
        } else {
          const err = await res.json().catch(() => ({}));
          setErrorMessage(err.detail || "Failed to turn on holdings protection");
        }
      }
      onUpdated?.();
    } catch (err) {
      console.error("Holdings protection failed:", err);
      setErrorMessage("Could not connect to monitor service");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      style={{
        background: "var(--pb-surface, #ffffff)",
        borderRadius: "18px",
        border: isProtected ? "1.5px solid var(--pb-edge, #bbf7d0)" : "1.5px solid var(--pb-line, #e2e8f0)",
        padding: "18px 22px",
        boxShadow: "0 4px 16px -2px rgba(0, 0, 0, 0.04)",
        fontFamily: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
      }}
    >
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "14px" }}>
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <div
              style={{
                width: "36px",
                height: "36px",
                borderRadius: "10px",
                background: "var(--pb-positive-bg, #dcfce7)",
                color: "var(--pb-positive, #15803d)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Briefcase size={18} />
            </div>
            <div>
              <h4 style={{ margin: 0, fontSize: "1.05rem", fontWeight: 800, color: "var(--pb-ink, #0f172a)" }}>
                You hold {holdingsCount} {holdingsCount === 1 ? "stock" : "stocks"}
              </h4>
              <span style={{ fontSize: "0.82rem", color: "var(--pb-muted, #64748b)" }}>
                Protect your open positions with automated safety triggers
              </span>
            </div>
          </div>

          {/* Checkboxes */}
          <div style={{ marginTop: "14px", display: "flex", flexDirection: "column", gap: "8px" }}>
            <label
              style={{
                display: "flex",
                alignItems: "center",
                gap: "8px",
                fontSize: "0.88rem",
                color: "var(--pb-body, #334155)",
                cursor: "pointer",
                fontWeight: 600,
              }}
            >
              <input
                type="checkbox"
                checked={alertDrop5}
                onChange={(e) => setAlertDrop5(e.target.checked)}
                style={{ accentColor: "#16a34a", width: "16px", height: "16px" }}
              />
              Alert if any drops 5% in a day
            </label>

            <label
              style={{
                display: "flex",
                alignItems: "center",
                gap: "8px",
                fontSize: "0.88rem",
                color: "var(--pb-body, #334155)",
                cursor: "pointer",
                fontWeight: 600,
              }}
            >
              <input
                type="checkbox"
                checked={alertLow52w}
                onChange={(e) => setAlertLow52w(e.target.checked)}
                style={{ accentColor: "#16a34a", width: "16px", height: "16px" }}
              />
              Alert if any hits a new 52-week low
            </label>

            <label
              style={{
                display: "flex",
                alignItems: "center",
                gap: "8px",
                fontSize: "0.88rem",
                color: "var(--pb-muted, #64748b)",
                cursor: "pointer",
              }}
            >
              <input
                type="checkbox"
                checked={dailySummary}
                onChange={(e) => setDailySummary(e.target.checked)}
                style={{ accentColor: "#16a34a", width: "16px", height: "16px" }}
              />
              Daily summary digest at 9:00 AM
            </label>
          </div>

          {holdingsCount === 0 && !isProtected && (
            <div style={{ marginTop: "10px", fontSize: "0.8rem", color: "var(--pb-muted, #64748b)" }}>
              💡 No open holdings found. Buy delivery stocks first or choose a ready-made basket.
            </div>
          )}

          {errorMessage && (
            <div style={{ marginTop: "10px", fontSize: "0.82rem", color: "var(--pb-negative, #dc2626)", fontWeight: 600 }}>
              {errorMessage}
            </div>
          )}
        </div>

        {/* Turn on Button */}
        <button
          type="button"
          onClick={handleTurnOn}
          disabled={loading || (!isProtected && holdingsCount === 0)}
          title={!isProtected && holdingsCount === 0 ? "Buy delivery stocks first to turn on holdings protection" : ""}
          style={{
            border: "none",
            borderRadius: "12px",
            padding: "9px 18px",
            fontSize: "0.88rem",
            fontWeight: 800,
            cursor: !isProtected && holdingsCount === 0 ? "not-allowed" : "pointer",
            background: isProtected ? "#16a34a" : (!isProtected && holdingsCount === 0 ? "#e2e8f0" : "#0f172a"),
            color: !isProtected && holdingsCount === 0 ? "var(--pb-muted, #94a3b8)" : "#ffffff",
            display: "flex",
            alignItems: "center",
            gap: "8px",
            boxShadow: isProtected ? "0 4px 12px rgba(22, 163, 74, 0.25)" : "none",
          }}
        >
          {loading ? (
            <Loader2 size={16} className="animate-spin" />
          ) : isProtected ? (
            <>
              <Check size={16} /> Protected (ON)
            </>
          ) : (
            <>
              <ShieldCheck size={16} /> {holdingsCount === 0 ? "0 Holdings" : "Turn On"}
            </>
          )}
        </button>
      </div>
    </div>
  );
}
