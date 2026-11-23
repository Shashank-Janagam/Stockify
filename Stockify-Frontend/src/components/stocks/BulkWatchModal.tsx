/**
 * BulkWatchModal.tsx
 * ─────────────────────────────────────────────────────────────
 * "Protect everything I care about" in one action.
 *
 * Supports:
 *  1. Baskets (Bank Nifty, Nifty 50, IT, Pharma, Holdings, Watchlist)
 *  2. Multi-selected stocks from table/cards
 *  3. Condition Presets (Drop 5%, Rise 5%, Move ±3%, RSI ≤ 30, Vol Spike, 52W Low)
 *  4. Natural-language prompt parsing ("Alert if any holding drops 4%")
 *  5. Stock exclusions ("Don't alert me for ITC")
 *  6. Delivery channels (In-App, Telegram, WhatsApp, Email)
 * ─────────────────────────────────────────────────────────────
 */

import { useState, useEffect, useMemo, useRef } from "react";
import {
  X,
  Layers,
  Sparkles,
  Check,
  ShieldCheck,
  Bell,
  Loader2,
  TrendingDown,
  TrendingUp,
  Activity,
  Zap,
} from "lucide-react";
import "../../Styles/bulkWatchModal.css";

interface BulkWatchModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialBasketId?: string; // e.g. "bank_nifty", "watchlist", "holdings"
  initialSymbols?: string[]; // from multi-select
  onCreated?: () => void;
}

interface BasketItem {
  id: string;
  name: string;
  category: string;
  icon: string;
  description: string;
  count: number;
  symbols: string[];
}

const MONITOR_URL =
  (import.meta as any).env?.VITE_MONITOR_URL ?? "http://localhost:8001";
const BACKEND_URL =
  (import.meta as any).env?.VITE_HOST_ADDRESS ?? "";

export default function BulkWatchModal({
  isOpen,
  onClose,
  initialBasketId,
  initialSymbols = [],
  onCreated,
}: BulkWatchModalProps) {
  const [tab, setTab] = useState<"baskets" | "prompt">("baskets");
  const [baskets, setBaskets] = useState<BasketItem[]>([]);
  const [selectedBasketId, setSelectedBasketId] = useState<string>(
    initialBasketId || (initialSymbols.length > 0 ? "custom" : "bank_nifty")
  );

  // Active & excluded symbols
  const [activeSymbols, setActiveSymbols] = useState<string[]>(initialSymbols);
  const [excludedSymbols, setExcludedSymbols] = useState<string[]>([]);
  const [newSymbolInput, setNewSymbolInput] = useState("");

  // Preset & threshold
  const [preset, setPreset] = useState<string>("drop_pct");
  const [thresholdPct, setThresholdPct] = useState<number>(5.0);

  // Natural prompt
  const [promptText, setPromptText] = useState("");
  const [parsedPrompt, setParsedPrompt] = useState<any>(null);
  const [isParsingPrompt, setIsParsingPrompt] = useState(false);

  // Channels
  const [notifyInApp, setNotifyInApp] = useState(true);
  const [notifyTelegram, setNotifyTelegram] = useState(true);
  const [notifyWhatsapp, setNotifyWhatsapp] = useState(false);
  const [notifyEmail, setNotifyEmail] = useState(true);

  // User profile
  const [userProfile, setUserProfile] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);

  // 1. Fetch available baskets from Monitor API
  useEffect(() => {
    if (!isOpen) return;

    fetch(`${MONITOR_URL}/api/watchers/baskets`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.baskets) setBaskets(data.baskets);
      })
      .catch(() => {});

    // Fetch user profile for notifications & user ID
    fetch(`${BACKEND_URL}/api/user/profile`, { credentials: "include" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data) {
          setUserProfile(data);
          if (data.notify_telegram !== undefined) setNotifyTelegram(data.notify_telegram);
          if (data.notify_email !== undefined) setNotifyEmail(data.notify_email);
          if (data.notify_whatsapp && data.mobile) setNotifyWhatsapp(true);
        }
      })
      .catch(() => {});
  }, [isOpen]);

  // 2. Fetch user's holdings or watchlist when selected
  useEffect(() => {
    if (!isOpen) return;

    if (initialSymbols && initialSymbols.length > 0) {
      setActiveSymbols(initialSymbols);
      setSelectedBasketId("custom");
      return;
    }

    if (selectedBasketId === "holdings") {
      setLoading(true);
      const uid = userProfile?.id || userProfile?.userId || userProfile?.uid || "";
      const holdingsUrl = uid
        ? `${BACKEND_URL}/api/holdings/symbols?user_id=${uid}`
        : `${BACKEND_URL}/api/holdings`;

      fetch(holdingsUrl, { credentials: "include" })
        .then((r) => (r.ok ? r.json() : null))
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
          setActiveSymbols(syms);
        })
        .catch(() => {
          setActiveSymbols([]);
        })
        .finally(() => setLoading(false));
    } else if (selectedBasketId === "watchlist") {
      setLoading(true);
      const uid = userProfile?.id || userProfile?.userId || userProfile?.uid || "";
      const followedUrl = uid
        ? `${BACKEND_URL}/api/user/followed?user_id=${uid}`
        : `${BACKEND_URL}/api/user/followed`;

      fetch(followedUrl, { credentials: "include" })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          const syms = (data?.followedStocks || [])
            .map((s: any) => (s.symbol || s)?.replace(/\.(NS|BO)$/i, "").toUpperCase())
            .filter(Boolean);
          setActiveSymbols(syms);
        })
        .catch(() => {
          setActiveSymbols([]);
        })
        .finally(() => setLoading(false));
    } else {
      // Find predefined basket
      const found = baskets.find((b) => b.id === selectedBasketId);
      if (found && found.symbols) {
        // Predefined list from API returns sample, fetch full or use defaults
        const defaults: Record<string, string[]> = {
          bank_nifty: [
            "HDFCBANK", "ICICIBANK", "SBIN", "AXISBANK", "KOTAKBANK",
            "PNB", "BANKBARODA", "INDUSINDBK", "AUBANK", "FEDERALBNK",
            "IDFCFIRSTB", "BANDHANBNK",
          ],
          nifty_50: [
            "RELIANCE", "TCS", "HDFCBANK", "INFY", "ICICIBANK", "BHARTIARTL",
            "ITC", "SBIN", "LT", "HINDUNILVR", "BAJFINANCE", "TATAMOTORS",
            "MARUTI", "SUNPHARMA", "AXISBANK", "KOTAKBANK", "NTPC", "ONGC",
          ],
          nifty_it: ["TCS", "INFY", "HCLTECH", "WIPRO", "TECHM", "LTIM", "PERSISTENT", "COFORGE"],
          nifty_pharma: ["SUNPHARMA", "CIPLA", "DRREDDY", "DIVISLAB", "APOLLOHOSP", "ZYDUSLIFE"],
          nifty_auto: ["TATAMOTORS", "MARUTI", "M&M", "BAJAJ-AUTO", "EICHERMOT", "HEROMOTOCO"],
          nifty_energy: ["RELIANCE", "NTPC", "ONGC", "POWERGRID", "COALINDIA", "BPCL"],
        };
        setActiveSymbols(defaults[selectedBasketId] || found.symbols || []);
      }
    }
    setExcludedSymbols([]);
  }, [selectedBasketId, baskets, isOpen, initialSymbols]);

  // 3. Natural prompt parsing debounce
  const promptTimerRef = useRef<any>(null);
  useEffect(() => {
    const text = promptText.trim();
    if (!text || tab !== "prompt") {
      setParsedPrompt(null);
      return;
    }

    if (promptTimerRef.current) clearTimeout(promptTimerRef.current);
    setIsParsingPrompt(true);

    promptTimerRef.current = setTimeout(async () => {
      try {
        const res = await fetch(`${MONITOR_URL}/api/watchers/bulk/parse-prompt`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ prompt: text, user_id: userProfile?.id }),
        });
        if (res.ok) {
          const data = await res.json();
          setParsedPrompt(data);
          if (data.preset) setPreset(data.preset);
          if (data.threshold_pct) setThresholdPct(data.threshold_pct);
          if (data.basket_id && data.basket_id !== selectedBasketId) {
            setSelectedBasketId(data.basket_id);
          }
        }
      } catch {
      } finally {
        setIsParsingPrompt(false);
      }
    }, 350);

    return () => {
      if (promptTimerRef.current) clearTimeout(promptTimerRef.current);
    };
  }, [promptText, tab, userProfile]);

  // Exclude / Include stock toggle
  const toggleExcludeStock = (sym: string) => {
    if (excludedSymbols.includes(sym)) {
      setExcludedSymbols((prev) => prev.filter((s) => s !== sym));
    } else {
      setExcludedSymbols((prev) => [...prev, sym]);
    }
  };

  // Add custom symbol to the list
  const handleAddCustomSymbol = () => {
    const clean = newSymbolInput.trim().toUpperCase().replace(/\.(NS|BO)$/i, "");
    if (!clean) return;
    if (!activeSymbols.includes(clean)) {
      setActiveSymbols((prev) => [...prev, clean]);
    }
    setNewSymbolInput("");
  };

  // Filtered list of symbols that will be monitored
  const monitoredSymbols = useMemo(() => {
    return activeSymbols.filter((s) => !excludedSymbols.includes(s));
  }, [activeSymbols, excludedSymbols]);

  // Handle Form Submission
  const handleSubmit = async () => {
    if (monitoredSymbols.length === 0) {
      if (selectedBasketId === "holdings") {
        setFeedback({
          type: "error",
          text: "You have 0 open holdings in your portfolio. Buy delivery stocks first or choose a market basket.",
        });
      } else if (selectedBasketId === "watchlist") {
        setFeedback({
          type: "error",
          text: "Your watchlist is empty. Star stocks in PaperBull first to monitor your watchlist.",
        });
      } else {
        setFeedback({ type: "error", text: "Please select at least 1 stock to monitor." });
      }
      return;
    }

    setSubmitting(true);
    setFeedback(null);

    const payload = {
      basket_id: selectedBasketId,
      symbols: monitoredSymbols,
      preset: preset,
      threshold_pct: thresholdPct,
      prompt: tab === "prompt" ? promptText : undefined,
      name:
        parsedPrompt?.name ||
        `${selectedBasketId.replace("_", " ").toUpperCase()} · ${
          preset === "drop_pct"
            ? `Drop ≥ ${thresholdPct}%`
            : preset === "rise_pct"
            ? `Rise ≥ ${thresholdPct}%`
            : preset === "daily_move"
            ? `Move ±${thresholdPct}%`
            : preset === "rsi_oversold"
            ? "RSI ≤ 30"
            : preset === "volume_spike"
            ? "Volume Spike (2x)"
            : "52-Week Low"
        }`,
      notify_inapp: notifyInApp,
      notify_telegram: notifyTelegram,
      notify_whatsapp: notifyWhatsapp,
      notify_email: notifyEmail,
      email: userProfile?.email,
      whatsapp_number: userProfile?.mobile,
      telegram_chat_id: userProfile?.telegram_chat_id,
      user_id: userProfile?.id || userProfile?.userId || userProfile?.uid,
      cooldown_sec: 300,
    };

    try {
      const res = await fetch(`${MONITOR_URL}/api/watchers/bulk`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || "Failed to create bulk alert group");
      }

      const data = await res.json();
      setFeedback({
        type: "success",
        text: `✅ ${data.message || "Bulk monitoring group activated!"}`,
      });

      setTimeout(() => {
        onCreated?.();
        onClose();
      }, 1000);
    } catch (err: any) {
      setFeedback({
        type: "error",
        text: err?.message || "Failed to connect to monitor service",
      });
    } finally {
      setSubmitting(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="bwm-overlay" onClick={onClose}>
      <div className="bwm-modal" onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <div className="bwm-header">
          <div className="bwm-title-row">
            <div className="bwm-icon-badge">
              <ShieldCheck size={24} />
            </div>
            <div>
              <h2 style={{ margin: "0 0 2px 0", fontSize: "1.25rem", fontWeight: 800 }}>
                Bulk Market Monitoring
              </h2>
              <p style={{ margin: 0, fontSize: "0.85rem", color: "#64748b" }}>
                Protect and watch multiple stocks in one action
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            style={{
              border: "none",
              background: "#f1f5f9",
              borderRadius: "50%",
              width: "32px",
              height: "32px",
              cursor: "pointer",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              color: "#64748b",
            }}
          >
            <X size={18} />
          </button>
        </div>

        {/* Modal Body */}
        <div className="bwm-body">
          {/* Navigation Mode Tabs */}
          <div className="bwm-nav-tabs">
            <button
              className={`bwm-nav-tab ${tab === "baskets" ? "active" : ""}`}
              onClick={() => setTab("baskets")}
            >
              <Layers size={16} /> Ready-Made Baskets
            </button>
            <button
              className={`bwm-nav-tab ${tab === "prompt" ? "active" : ""}`}
              onClick={() => setTab("prompt")}
            >
              <Sparkles size={16} color="#8b5cf6" /> Natural Language AI
            </button>
          </div>

          {tab === "prompt" ? (
            /* Tab: Plain English Prompt */
            <div>
              <div className="bwm-section-label">Type in plain words</div>
              <div
                style={{
                  position: "relative",
                  background: "#f8fafc",
                  borderRadius: "16px",
                  border: "1.5px solid #e2e8f0",
                  padding: "12px 14px",
                }}
              >
                <textarea
                  rows={3}
                  value={promptText}
                  onChange={(e) => setPromptText(e.target.value)}
                  placeholder="e.g. 'Alert me if any of my holdings drop more than 4%' or 'Tell me when any bank stock hits volume spike'"
                  style={{
                    width: "100%",
                    border: "none",
                    outline: "none",
                    background: "transparent",
                    resize: "none",
                    fontSize: "0.95rem",
                    color: "#0f172a",
                    fontFamily: "inherit",
                  }}
                />
                {isParsingPrompt && (
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "6px",
                      fontSize: "0.8rem",
                      color: "#8b5cf6",
                      marginTop: "6px",
                    }}
                  >
                    <Loader2 size={13} className="animate-spin" />
                    AI analyzing group and conditions...
                  </div>
                )}
              </div>

              {/* Confirmation Card */}
              {parsedPrompt && (
                <div
                  style={{
                    marginTop: "12px",
                    padding: "12px 16px",
                    background: "#f5f3ff",
                    borderRadius: "14px",
                    border: "1px solid #ddd6fe",
                    display: "flex",
                    alignItems: "center",
                    gap: "12px",
                  }}
                >
                  <Sparkles size={20} color="#7c3aed" style={{ flexShrink: 0 }} />
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: "0.82rem", fontWeight: 700, color: "#6d28d9" }}>
                      AI Confirmation
                    </div>
                    <div style={{ fontSize: "0.94rem", fontWeight: 700, color: "#1e1b4b" }}>
                      {parsedPrompt.confirmation_text || parsedPrompt.summary}
                    </div>
                  </div>
                </div>
              )}
            </div>
          ) : (
            /* Tab: Baskets Selection */
            <div>
              <div className="bwm-section-label">
                <span>1. Select Basket or Group</span>
                <span style={{ fontWeight: 500, fontSize: "0.8rem" }}>
                  {loading ? "Loading stocks..." : `${monitoredSymbols.length} stocks ready`}
                </span>
              </div>
              <div className="bwm-baskets-grid">
                {/* Holdings & Watchlist first */}
                <div
                  className={`bwm-basket-card ${selectedBasketId === "holdings" ? "selected" : ""}`}
                  onClick={() => setSelectedBasketId("holdings")}
                >
                  <div style={{ fontSize: "20px", marginBottom: "4px" }}>💼</div>
                  <div style={{ fontSize: "0.9rem", fontWeight: 800 }}>My Holdings</div>
                  <div style={{ fontSize: "0.75rem", color: "#64748b" }}>Portfolio stocks</div>
                </div>

                <div
                  className={`bwm-basket-card ${selectedBasketId === "watchlist" ? "selected" : ""}`}
                  onClick={() => setSelectedBasketId("watchlist")}
                >
                  <div style={{ fontSize: "20px", marginBottom: "4px" }}>⭐</div>
                  <div style={{ fontSize: "0.9rem", fontWeight: 800 }}>My Watchlist</div>
                  <div style={{ fontSize: "0.75rem", color: "#64748b" }}>Saved favorites</div>
                </div>

                <div
                  className={`bwm-basket-card ${selectedBasketId === "bank_nifty" ? "selected" : ""}`}
                  onClick={() => setSelectedBasketId("bank_nifty")}
                >
                  <div style={{ fontSize: "20px", marginBottom: "4px" }}>🏦</div>
                  <div style={{ fontSize: "0.9rem", fontWeight: 800 }}>Bank Nifty</div>
                  <div style={{ fontSize: "0.75rem", color: "#64748b" }}>12 Bank leaders</div>
                </div>

                <div
                  className={`bwm-basket-card ${selectedBasketId === "nifty_50" ? "selected" : ""}`}
                  onClick={() => setSelectedBasketId("nifty_50")}
                >
                  <div style={{ fontSize: "20px", marginBottom: "4px" }}>🇮🇳</div>
                  <div style={{ fontSize: "0.9rem", fontWeight: 800 }}>Nifty 50</div>
                  <div style={{ fontSize: "0.75rem", color: "#64748b" }}>50 Bluechips</div>
                </div>

                <div
                  className={`bwm-basket-card ${selectedBasketId === "nifty_it" ? "selected" : ""}`}
                  onClick={() => setSelectedBasketId("nifty_it")}
                >
                  <div style={{ fontSize: "20px", marginBottom: "4px" }}>💻</div>
                  <div style={{ fontSize: "0.9rem", fontWeight: 800 }}>Nifty IT</div>
                  <div style={{ fontSize: "0.75rem", color: "#64748b" }}>Tech giants</div>
                </div>

                <div
                  className={`bwm-basket-card ${selectedBasketId === "nifty_pharma" ? "selected" : ""}`}
                  onClick={() => setSelectedBasketId("nifty_pharma")}
                >
                  <div style={{ fontSize: "20px", marginBottom: "4px" }}>💊</div>
                  <div style={{ fontSize: "0.9rem", fontWeight: 800 }}>Pharma</div>
                  <div style={{ fontSize: "0.75rem", color: "#64748b" }}>Healthcare</div>
                </div>

                <div
                  className={`bwm-basket-card ${selectedBasketId === "nifty_auto" ? "selected" : ""}`}
                  onClick={() => setSelectedBasketId("nifty_auto")}
                >
                  <div style={{ fontSize: "20px", marginBottom: "4px" }}>🚗</div>
                  <div style={{ fontSize: "0.9rem", fontWeight: 800 }}>Auto</div>
                  <div style={{ fontSize: "0.75rem", color: "#64748b" }}>Motor & EV</div>
                </div>

                <div
                  className={`bwm-basket-card ${selectedBasketId === "custom" ? "selected" : ""}`}
                  onClick={() => setSelectedBasketId("custom")}
                >
                  <div style={{ fontSize: "20px", marginBottom: "4px" }}>🎯</div>
                  <div style={{ fontSize: "0.9rem", fontWeight: 800 }}>Multi-Select</div>
                  <div style={{ fontSize: "0.75rem", color: "#64748b" }}>Custom stocks</div>
                </div>
              </div>
            </div>
          )}

          {/* 2. Choose What To Watch For (Condition Presets) */}
          <div>
            <div className="bwm-section-label">2. Tell me when a stock</div>
            <div className="bwm-presets-grid">
              <button
                type="button"
                className={`bwm-preset-chip ${preset === "drop_pct" ? "selected" : ""}`}
                onClick={() => setPreset("drop_pct")}
              >
                <TrendingDown size={17} color="#dc2626" />
                <span>Drops {thresholdPct}%</span>
              </button>

              <button
                type="button"
                className={`bwm-preset-chip ${preset === "rise_pct" ? "selected" : ""}`}
                onClick={() => setPreset("rise_pct")}
              >
                <TrendingUp size={17} color="#16a34a" />
                <span>Rises {thresholdPct}%</span>
              </button>

              <button
                type="button"
                className={`bwm-preset-chip ${preset === "daily_move" ? "selected" : ""}`}
                onClick={() => setPreset("daily_move")}
              >
                <Activity size={17} color="#2563eb" />
                <span>Moves ±{thresholdPct}%</span>
              </button>

              <button
                type="button"
                className={`bwm-preset-chip ${preset === "volume_spike" ? "selected" : ""}`}
                onClick={() => setPreset("volume_spike")}
              >
                <Zap size={17} color="#f59e0b" />
                <span>Volume Spike (2x)</span>
              </button>

              <button
                type="button"
                className={`bwm-preset-chip ${preset === "rsi_oversold" ? "selected" : ""}`}
                onClick={() => setPreset("rsi_oversold")}
              >
                <Activity size={17} color="#7c3aed" />
                <span>RSI ≤ 30 (Oversold)</span>
              </button>

              <button
                type="button"
                className={`bwm-preset-chip ${preset === "low_52w" ? "selected" : ""}`}
                onClick={() => setPreset("low_52w")}
              >
                <TrendingDown size={17} color="#e11d48" />
                <span>52-Week Low</span>
              </button>
            </div>

            {/* Threshold Quick Chips for Drop / Rise / Move */}
            {["drop_pct", "rise_pct", "daily_move"].includes(preset) && (
              <div style={{ display: "flex", alignItems: "center", gap: "8px", marginTop: "12px" }}>
                <span style={{ fontSize: "0.82rem", color: "#64748b", fontWeight: 600 }}>
                  Sensitivity:
                </span>
                {[3, 4, 5, 7, 10].map((val) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setThresholdPct(val)}
                    style={{
                      border: "none",
                      background: thresholdPct === val ? "#16a34a" : "#f1f5f9",
                      color: thresholdPct === val ? "#ffffff" : "#475569",
                      padding: "4px 10px",
                      borderRadius: "8px",
                      fontSize: "0.82rem",
                      fontWeight: 700,
                      cursor: "pointer",
                    }}
                  >
                    {val}%
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* 3. Covered Stocks & Exclusions */}
          <div>
            <div className="bwm-section-label">
              <span>
                3. Covered Stocks ({monitoredSymbols.length} active
                {excludedSymbols.length > 0 ? `, ${excludedSymbols.length} excluded` : ""})
              </span>
              <span style={{ fontSize: "0.78rem", fontWeight: 500, color: "#64748b" }}>
                Click '✕' to exclude any stock
              </span>
            </div>

            <div
              style={{
                background: "#f8fafc",
                borderRadius: "14px",
                border: "1px solid #e2e8f0",
                padding: "10px 12px",
              }}
            >
              {activeSymbols.length === 0 ? (
                <div
                  style={{
                    padding: "16px 12px",
                    textAlign: "center",
                    borderRadius: "10px",
                    background: selectedBasketId === "holdings" ? "#fef2f2" : "#fefce8",
                    border:
                      selectedBasketId === "holdings" ? "1px dashed #fca5a5" : "1px dashed #fde047",
                    marginBottom: "10px",
                  }}
                >
                  <div
                    style={{
                      fontSize: "0.9rem",
                      fontWeight: 700,
                      color: selectedBasketId === "holdings" ? "#991b1b" : "#854d0e",
                    }}
                  >
                    {selectedBasketId === "holdings"
                      ? "💼 0 open holdings found in portfolio"
                      : "⭐ Your watchlist is currently empty"}
                  </div>
                  <div
                    style={{
                      fontSize: "0.8rem",
                      color: selectedBasketId === "holdings" ? "#b91c1c" : "#a16207",
                      marginTop: "4px",
                    }}
                  >
                    {selectedBasketId === "holdings"
                      ? "You do not have any open delivery positions yet. Buy stocks first, or choose a market basket above (like Nifty 50 or Bank Nifty)."
                      : "Star stocks in PaperBull to add them to your watchlist, or choose a sectoral basket above."}
                  </div>
                </div>
              ) : (
                <div className="bwm-stock-tags">
                  {activeSymbols.map((sym) => {
                    const isExcluded = excludedSymbols.includes(sym);
                    return (
                      <span
                        key={sym}
                        className={`bwm-stock-pill ${isExcluded ? "excluded" : ""}`}
                      >
                        {sym}
                        <button
                          type="button"
                          className="bwm-remove-tag"
                          onClick={() => toggleExcludeStock(sym)}
                          title={isExcluded ? "Click to include" : `Don't alert me for ${sym}`}
                        >
                          {isExcluded ? <Check size={12} /> : <X size={12} />}
                        </button>
                      </span>
                    );
                  })}
                </div>
              )}

              {/* Add Custom Stock */}
              <div style={{ display: "flex", gap: "8px", marginTop: "10px" }}>
                <input
                  type="text"
                  value={newSymbolInput}
                  onChange={(e) => setNewSymbolInput(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleAddCustomSymbol()}
                  placeholder="Add another stock (e.g. ITC, ZOMATO)..."
                  style={{
                    flex: 1,
                    padding: "6px 12px",
                    borderRadius: "8px",
                    border: "1px solid #cbd5e1",
                    fontSize: "0.85rem",
                    outline: "none",
                  }}
                />
                <button
                  type="button"
                  onClick={handleAddCustomSymbol}
                  style={{
                    padding: "6px 12px",
                    background: "#0f172a",
                    color: "#ffffff",
                    border: "none",
                    borderRadius: "8px",
                    fontSize: "0.82rem",
                    fontWeight: 700,
                    cursor: "pointer",
                  }}
                >
                  + Add
                </button>
              </div>
            </div>
          </div>

          {/* 4. Notification Channels */}
          <div>
            <div className="bwm-section-label">4. Notify Me Via</div>
            <div className="bwm-channels-row">
              <button
                type="button"
                className={`bwm-channel-btn ${notifyInApp ? "checked" : ""}`}
                onClick={() => setNotifyInApp(!notifyInApp)}
              >
                <Bell size={16} /> In-App Push
                {notifyInApp && <Check size={14} color="#16a34a" />}
              </button>

              <button
                type="button"
                className={`bwm-channel-btn ${notifyTelegram ? "checked" : ""}`}
                onClick={() => setNotifyTelegram(!notifyTelegram)}
              >
                <span>✈️</span> Telegram
                {notifyTelegram && <Check size={14} color="#16a34a" />}
              </button>

              <button
                type="button"
                className={`bwm-channel-btn ${notifyEmail ? "checked" : ""}`}
                onClick={() => setNotifyEmail(!notifyEmail)}
              >
                <span>✉️</span> Email
                {notifyEmail && <Check size={14} color="#16a34a" />}
              </button>

              <button
                type="button"
                className={`bwm-channel-btn ${notifyWhatsapp ? "checked" : ""}`}
                onClick={() => setNotifyWhatsapp(!notifyWhatsapp)}
              >
                <span>💬</span> WhatsApp
                {notifyWhatsapp && <Check size={14} color="#16a34a" />}
              </button>
            </div>
          </div>

          {/* Feedback message */}
          {feedback && (
            <div
              style={{
                padding: "10px 14px",
                borderRadius: "10px",
                fontSize: "0.9rem",
                fontWeight: 600,
                background: feedback.type === "success" ? "#f0fdf4" : "#fef2f2",
                color: feedback.type === "success" ? "#15803d" : "#b91c1c",
                border: `1px solid ${feedback.type === "success" ? "#bbf7d0" : "#fecaca"}`,
              }}
            >
              {feedback.text}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="bwm-footer">
          <div style={{ fontSize: "0.86rem", color: "#64748b" }}>
            Ready to protect <b>{monitoredSymbols.length} stocks</b> with 1 tap.
          </div>
          <button
            type="button"
            className="bwm-submit-btn"
            onClick={handleSubmit}
            disabled={submitting || monitoredSymbols.length === 0}
          >
            {submitting ? (
              <>
                <Loader2 size={16} className="animate-spin" /> Activating...
              </>
            ) : monitoredSymbols.length === 0 && selectedBasketId === "holdings" ? (
              <>
                <ShieldCheck size={18} /> 0 Holdings In Portfolio
              </>
            ) : monitoredSymbols.length === 0 && selectedBasketId === "watchlist" ? (
              <>
                <ShieldCheck size={18} /> Watchlist Is Empty
              </>
            ) : (
              <>
                <ShieldCheck size={18} /> Turn On Bulk Protection
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
