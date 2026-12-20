/**
 * QuickWatchModal.tsx
 * ─────────────────────────────────────────────────────────────
 * Minimal AI Watcher Modal.
 *
 * ONLY:
 *  1. Natural Language Prompt Input
 *  2. Real-time AI Decided Result
 *  3. "Apply & Start Watching" Button
 * ─────────────────────────────────────────────────────────────
 */

import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import {
  X,
  Sparkles,
  Check,
  Trash2,
  Loader2,
} from "lucide-react";
import StockLogo from "../common/StockLogo";
import "../../Styles/quickWatchModal.css";

interface QuickWatchModalProps {
  isOpen: boolean;
  onClose: () => void;
  symbol: string;
  companyName: string;
  price: number | null;
  change: number;
  percent: number;
  isFollowing?: boolean;
  onToggleFollow?: () => void;
  onWatchUpdated?: () => void;
}

interface ActiveWatcher {
  watcher_id: string;
  symbol: string;
  strategy?: any;
  last_price?: number;
  last_reason?: string;
  last_signal?: boolean;
  signal_count?: number;
  created_at?: string;
  [key: string]: any;
}

interface ParsedRule {
  summary: string;
  name: string;
  operator: string;
  targetPrice?: number;
  strategy: any;
  conditions: any[];
}

const MONITOR_URL =
  (import.meta as any).env?.VITE_MONITOR_URL ?? "http://localhost:8001";

/**
 * Fast client-side indicator & price parser for instant 0ms typing feedback.
 */
function parseLocalQuick(text: string, symbol: string, currentPrice: number): ParsedRule {
  const conditions: any[] = [];
  const summaries: string[] = [];
  let targetPrice: number | undefined = undefined;

  // 1. RSI Indicator
  const rsiMatch = text.match(/\brsi\b\s*(?:of\s*\(?(\d+)\)?)?\s*(?:is\s*)?(<=|>=|<|>|below|under|above|over|less than|greater than)?\s*(\d+(?:\.\d+)?)/i);
  if (rsiMatch) {
    const period = rsiMatch[1] ? parseInt(rsiMatch[1], 10) : 14;
    const opStr = (rsiMatch[2] || "<=").toLowerCase();
    const val = parseFloat(rsiMatch[3]);
    const comp = /<|below|under|less/.test(opStr) ? "<=" : ">=";
    conditions.push({ indicator: "RSI", params: { period }, comparison: comp, value: val });
    summaries.push(`RSI(${period}) ${comp} ${val}`);
  } else if (/oversold/i.test(text)) {
    conditions.push({ indicator: "RSI", params: { period: 14 }, comparison: "<=", value: 30 });
    summaries.push("RSI(14) <= 30 (Oversold)");
  } else if (/overbought/i.test(text)) {
    conditions.push({ indicator: "RSI", params: { period: 14 }, comparison: ">=", value: 70 });
    summaries.push("RSI(14) >= 70 (Overbought)");
  }

  // 2. Drop %
  const dropMatch = text.match(/(?:drop|fall|down|dip|decrease|loss)s?\s*(?:by\s*)?(\d+(?:\.\d+)?)\s*%/i);
  if (dropMatch) {
    const pct = parseFloat(dropMatch[1]);
    const target = Math.round(currentPrice * (1 - pct / 100) * 100) / 100;
    targetPrice = target;
    conditions.push({ indicator: "PRICE", params: {}, comparison: "<=", value: target });
    summaries.push(`Price <= ₹${target.toLocaleString("en-IN")} (-${pct}%)`);
  }

  // 3. Rise %
  const riseMatch = text.match(/(?:rise|gain|up|climb|jump|increase|surge)s?\s*(?:by\s*)?(\d+(?:\.\d+)?)\s*%/i);
  if (riseMatch && !dropMatch) {
    const pct = parseFloat(riseMatch[1]);
    const target = Math.round(currentPrice * (1 + pct / 100) * 100) / 100;
    targetPrice = target;
    conditions.push({ indicator: "PRICE", params: {}, comparison: ">=", value: target });
    summaries.push(`Price >= ₹${target.toLocaleString("en-IN")} (+${pct}%)`);
  }

  // 4. Target price numbers (e.g. ₹1500, 2800)
  const numMatch = text.match(/(?:₹|rs\.?|inr|price)?\s*(\d+(?:,\d+)*(?:\.\d+)?)/i);
  if (numMatch && !dropMatch && !riseMatch) {
    const rawVal = parseFloat(numMatch[1].replace(/,/g, ""));
    const isRsiVal = rsiMatch && (rawVal === parseFloat(rsiMatch[3]) || rawVal === 14);
    if (!isRsiVal && rawVal > 5) {
      const isBelow = /(below|under|less|drops? to|falls? to|<=|<|dips?)/i.test(text);
      const isAbove = /(above|over|greater|crosses?|reaches?|rises? to|hits?|>=|>)/i.test(text);
      const comp = isBelow || (!isAbove && rawVal < currentPrice) ? "<=" : ">=";
      targetPrice = rawVal;
      conditions.push({ indicator: "PRICE", params: {}, comparison: comp, value: rawVal });
      summaries.push(`Price ${comp} ₹${rawVal.toLocaleString("en-IN")}`);
    }
  }

  // 5. EMA / SMA
  const maMatch = text.match(/\b(\d+)\s*(ema|sma)\b/i);
  if (maMatch) {
    const period = parseInt(maMatch[1], 10);
    const indType = maMatch[2].toUpperCase();
    const comp = /below|under|less|</i.test(text) ? "<=" : ">=";
    conditions.push({ indicator: indType, params: { period }, comparison: comp, value: currentPrice });
    summaries.push(`Price ${comp} ${period} ${indType}`);
  }

  if (conditions.length > 0) {
    const op = text.toLowerCase().includes(" and ") || conditions.length > 1 ? "AND" : "OR";
    return {
      summary: `Alert when ${symbol}: ${summaries.join(" and ")}`,
      name: `${symbol} ${summaries[0] || "Alert"}`,
      operator: op,
      targetPrice,
      strategy: { operator: op, conditions },
      conditions,
    };
  }

  // Fallback default ±3%
  const lower = Math.round(currentPrice * 0.97 * 100) / 100;
  const upper = Math.round(currentPrice * 1.03 * 100) / 100;
  return {
    summary: `Alert if ${symbol} moves ±3% (below ₹${lower.toLocaleString("en-IN")} or above ₹${upper.toLocaleString("en-IN")})`,
    name: `${symbol} ±3% Move`,
    operator: "OR",
    targetPrice: upper,
    strategy: {
      operator: "OR",
      conditions: [
        { indicator: "PRICE", params: {}, comparison: "<=", value: lower },
        { indicator: "PRICE", params: {}, comparison: ">=", value: upper },
      ],
    },
    conditions: [
      { indicator: "PRICE", params: {}, comparison: "<=", value: lower },
      { indicator: "PRICE", params: {}, comparison: ">=", value: upper },
    ],
  };
}

export default function QuickWatchModal({
  isOpen,
  onClose,
  symbol,
  companyName,
  price,
  change,
  percent,
  onWatchUpdated,
}: QuickWatchModalProps) {
  const cleanSym = useMemo(
    () => (symbol || "").toUpperCase().replace(/\.NS$/, "").replace(/\.BO$/, ""),
    [symbol]
  );
  const currentPrice = price || 1000;

  // Active watchers for this stock
  const [activeWatchers, setActiveWatchers] = useState<ActiveWatcher[]>([]);

  // User profile
  const [userProfile, setUserProfile] = useState<{
    email?: string;
    mobile?: string;
    telegram_chat_id?: string;
    notify_email?: boolean;
    notify_whatsapp?: boolean;
    notify_telegram?: boolean;
  } | null>(null);

  // Pure Prompt & AI Decided Result
  const [promptText, setPromptText] = useState("");
  const [parsedCard, setParsedCard] = useState<ParsedRule | null>(null);
  const [isParsingAI, setIsParsingAI] = useState(false);

  // Feedback & Loading
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(
    null
  );

  const debounceTimerRef = useRef<any>(null);

  // Load existing watchers for this stock
  const loadActiveWatchers = useCallback(async () => {
    if (!cleanSym) return;
    try {
      const res = await fetch(`${MONITOR_URL}/api/watchers/for-symbol/${cleanSym}`);
      if (res.ok) {
        const data = await res.json();
        setActiveWatchers(data.watchers || []);
      }
    } catch {
      /* ignore if offline */
    }
  }, [cleanSym]);

  useEffect(() => {
    if (isOpen) {
      loadActiveWatchers();
      setFeedback(null);

      // Default prompt rule if empty
      if (!promptText) {
        const def = parseLocalQuick("", cleanSym, currentPrice);
        setParsedCard(def);
      }

      // Auto-load User Notification Settings from profile
      const HOST = (import.meta as any).env?.VITE_HOST_ADDRESS || "";
      fetch(`${HOST}/api/user/profile`, { credentials: "include" })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (data) setUserProfile(data);
        })
        .catch(() => {});
    }
  }, [isOpen, cleanSym, currentPrice, loadActiveWatchers]);

  // Real-time AI Condition Parser with Debouncing
  useEffect(() => {
    const text = promptText.trim();
    if (!text) {
      const def = parseLocalQuick("", cleanSym, currentPrice);
      setParsedCard(def);
      setIsParsingAI(false);
      return;
    }

    // 1. Instant local parse for immediate response
    const immediate = parseLocalQuick(text, cleanSym, currentPrice);
    setParsedCard(immediate);

    // 2. Debounced AI parsing via Monitor Service (Groq LLM)
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }

    setIsParsingAI(true);
    debounceTimerRef.current = setTimeout(async () => {
      try {
        const res = await fetch(`${MONITOR_URL}/api/watchers/parse-prompt`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            prompt: text,
            symbol: cleanSym,
            current_price: currentPrice,
          }),
        });

        if (res.ok) {
          const data = await res.json();
          const parsed = data.parsed || data;
          if (parsed && parsed.strategy && parsed.strategy.conditions) {
            setParsedCard({
              summary: parsed.summary || immediate.summary,
              name: parsed.name || immediate.name,
              operator: parsed.operator || immediate.operator,
              targetPrice: parsed.target_price,
              strategy: parsed.strategy,
              conditions: parsed.strategy.conditions || [],
            });
          }
        }
      } catch {
        // Retain local parsed fallback smoothly
      } finally {
        setIsParsingAI(false);
      }
    }, 350);

    return () => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    };
  }, [promptText, cleanSym, currentPrice]);

  // Execute Rule Creation
  const handleCreateRule = async () => {
    setSubmitting(true);
    setFeedback(null);

    const activePrompt = promptText.trim() || `Alert on ±3% move on ${cleanSym}`;
    const ruleToUse = parsedCard || parseLocalQuick(activePrompt, cleanSym, currentPrice);

    const payload = {
      symbol: cleanSym,
      rule_type: "prompt",
      current_price: currentPrice,
      prompt: activePrompt,
      name: ruleToUse.name,
      strategy: ruleToUse.strategy,
      notify_telegram: userProfile?.notify_telegram !== false,
      notify_whatsapp: Boolean(userProfile?.notify_whatsapp && userProfile?.mobile),
      notify_email: userProfile?.notify_email !== false,
      email: userProfile?.email,
      whatsapp_number: userProfile?.mobile,
      telegram_chat_id: userProfile?.telegram_chat_id,
      notify_dashboard: true,
      user_id: (userProfile as any)?.id || (userProfile as any)?.userId || (userProfile as any)?.uid,
      cooldown_sec: 300,
    };

    try {
      const res = await fetch(`${MONITOR_URL}/api/watchers/quick-rule`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err?.detail || "Failed to create watcher");
      }

      const data = await res.json();
      setFeedback({
        type: "success",
        text: `✅ ${data.summary || "Smart alert activated!"} Watching live.`,
      });

      setPromptText("");
      await loadActiveWatchers();
      onWatchUpdated?.();
    } catch (err: any) {
      setFeedback({
        type: "error",
        text: err?.message || "Could not connect to monitor service.",
      });
    } finally {
      setSubmitting(false);
    }
  };

  // Delete active watcher
  const handleDeleteWatcher = async (watcherId: string) => {
    try {
      const res = await fetch(`${MONITOR_URL}/api/watchers/${watcherId}`, {
        method: "DELETE",
      });
      if (res.ok) {
        setActiveWatchers((prev) => prev.filter((w) => w.watcher_id !== watcherId));
        onWatchUpdated?.();
      }
    } catch {
      /* ignore */
    }
  };

  if (!isOpen) return null;

  const isPos = change >= 0;

  return (
    <div className="qwm-overlay" onClick={onClose}>
      <div className="qwm-card" style={{ maxWidth: 480 }} onClick={(e) => e.stopPropagation()}>
        {/* ── HEADER ── */}
        <div className="qwm-header">
          <div className="qwm-header-stock">
            <StockLogo
              symbol={cleanSym}
              name={companyName}
              className="qwm-stock-logo"
              fallbackToAvatar={true}
            />
            <div className="qwm-header-info">
              <span className="qwm-co-name">{companyName || cleanSym}</span>
              <div className="qwm-meta-row">
                <span className="qwm-sym">{cleanSym} · NSE</span>
                <span className="qwm-live-price">
                  ₹{currentPrice.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                </span>
                <span className={`qwm-live-pct ${isPos ? "pos" : "neg"}`}>
                  {isPos ? "▲" : "▼"} {Math.abs(percent || 0).toFixed(2)}%
                </span>
              </div>
            </div>
          </div>
          <button className="qwm-close-btn" onClick={onClose} title="Close">
            <X size={18} />
          </button>
        </div>

        {/* ── BODY ── */}
        <div className="qwm-body" style={{ gap: 16 }}>
          {/* Feedback message */}
          {feedback && (
            <div className={`qwm-feedback-msg ${feedback.type}`}>
              {feedback.text}
            </div>
          )}

          {/* Active Watchers Banner (if any) */}
          {activeWatchers.length > 0 && (
            <div className="qwm-active-banner">
              <div className="qwm-active-title">
                <span>Active Watchers on {cleanSym} ({activeWatchers.length})</span>
                <span style={{ fontSize: 10, opacity: 0.8 }}>Live</span>
              </div>
              <div className="qwm-active-list">
                {activeWatchers.map((w) => {
                  let isMet = false;
                  let reason =
                    w.last_reason ||
                    "Actively monitoring live ticks...";

                  // If we have live currentPrice, dynamically evaluate the condition display
                  if (currentPrice && currentPrice > 0 && reason.includes("CURRENT PRICE")) {
                    const match = reason.match(/(<=|>=|<|>)\s*₹?([\d,.]+)/);
                    if (match) {
                      const op = match[1];
                      const target = parseFloat(match[2].replace(/,/g, ""));
                      if (op === "<=") isMet = currentPrice <= target;
                      else if (op === ">=") isMet = currentPrice >= target;
                      else if (op === "<") isMet = currentPrice < target;
                      else if (op === ">") isMet = currentPrice > target;

                      reason = `CURRENT PRICE (₹${currentPrice.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}) ${op} ₹${target.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} [${isMet ? "MET" : "PENDING"}]`;
                    }
                  }

                  const isTriggered = Boolean(
                    w.last_signal || (w.signal_count && w.signal_count > 0) || isMet
                  );
                  if (isTriggered && !w.last_reason) {
                    reason = "Alert condition satisfied!";
                  }
                  return (
                    <div
                      key={w.watcher_id}
                      className="qwm-active-item"
                      style={{ flexDirection: "column", alignItems: "stretch", gap: "4px" }}
                    >
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                        }}
                      >
                        <span className="qwm-active-rule" style={{ fontWeight: 600 }}>
                          🔔 {w.watcher_id.split("_").slice(1, -1).join(" ") || "Live Alert"}
                        </span>
                        <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                          <span
                            style={{
                              fontSize: "10.5px",
                              fontWeight: 600,
                              padding: "2px 7px",
                              borderRadius: "999px",
                              background: isTriggered ? "var(--pb-positive-bg, #dcfce7)" : "var(--pb-blue-bg, #e0f2fe)",
                              color: isTriggered ? "var(--pb-positive, #166534)" : "var(--pb-blue, #0369a1)",
                            }}
                          >
                            {isTriggered ? "🚨 Triggered" : "⏳ Watching"}
                          </span>
                          <button
                            className="qwm-del-btn"
                            onClick={() => handleDeleteWatcher(w.watcher_id)}
                            title="Cancel alert"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </div>
                      <div
                        style={{
                          fontSize: "11px",
                          color: isTriggered ? "var(--pb-positive, #15803d)" : "var(--pb-body, #475569)",
                          background: isTriggered ? "var(--pb-positive-bg, #f0fdf4)" : "var(--pb-soft, #f8fafc)",
                          padding: "4px 8px",
                          borderRadius: "6px",
                          border: "1px solid",
                          borderColor: isTriggered ? "var(--pb-edge, #bbf7d0)" : "var(--pb-line, #e2e8f0)",
                          display: "flex",
                          flexDirection: "column",
                          gap: "3px",
                        }}
                      >
                        <div>{reason}</div>
                        {w.indicators && Object.keys(w.indicators).length > 0 && (
                          <div style={{ fontSize: "10px", color: "var(--pb-muted, #6b7280)", fontFamily: "monospace" }}>
                            {w.indicators.RSI !== undefined && `RSI: ${w.indicators.RSI}  `}
                            {w.indicators.EMA_20 !== undefined && `EMA20: ₹${w.indicators.EMA_20}  `}
                            {w.indicators.SMA_20 !== undefined && `SMA20: ₹${w.indicators.SMA_20}  `}
                            {w.indicators.MACD !== undefined && `MACD: ${w.indicators.MACD}`}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* ── 1. PROMPT INPUT ── */}
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <label
                style={{
                  fontSize: 12,
                  fontWeight: 700,
                  color: "var(--pb-ink, #0f172a)",
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                }}
              >
                <Sparkles size={15} color="#7c3aed" />
                Prompt PaperBull AI
              </label>
              {isParsingAI && (
                <span
                  style={{
                    fontSize: 11,
                    color: "var(--pb-purple, #7c3aed)",
                    display: "flex",
                    alignItems: "center",
                    gap: 4,
                  }}
                >
                  <Loader2 size={12} className="animate-spin" /> AI Deciding...
                </span>
              )}
            </div>

            <div className="qwm-prompt-input-wrap" style={{ borderColor: "#c084fc", background: "var(--pb-surface, #ffffff)", padding: "4px 12px" }}>
              <input
                type="text"
                className="qwm-prompt-input"
                value={promptText}
                onChange={(e) => setPromptText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !submitting) {
                    handleCreateRule();
                  }
                }}
                placeholder="e.g. Alert when RSI < 30 and price drops 5%"
                autoFocus
                style={{ fontSize: 13.5 }}
              />
              {promptText && (
                <button
                  className="qwm-del-btn"
                  onClick={() => setPromptText("")}
                  title="Clear input"
                >
                  <X size={14} />
                </button>
              )}
            </div>
          </div>

          {/* ── 2. AI DECIDED RESULT & APPLY BUTTON ── */}
          {parsedCard && (
            <div
              className="qwm-confirm-card"
              style={{
                flexDirection: "column",
                alignItems: "stretch",
                gap: 12,
                background: "var(--pb-purple-bg, #faf5ff)",
                border: "1.5px solid #c084fc",
                borderRadius: 12,
                padding: 14,
              }}
            >
              <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
                <div
                  style={{
                    background: "#7c3aed",
                    color: "#ffffff",
                    padding: 6,
                    borderRadius: 8,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    marginTop: 2,
                  }}
                >
                  <Check size={16} strokeWidth={2.5} />
                </div>
                <div style={{ flex: 1 }}>
                  <div
                    style={{
                      fontSize: 11,
                      fontWeight: 800,
                      color: "#6b21a8",
                      textTransform: "uppercase",
                      letterSpacing: "0.05em",
                      marginBottom: 3,
                    }}
                  >
                    AI Decision
                  </div>
                  <div style={{ fontSize: 13.5, fontWeight: 700, color: "var(--pb-ink, #0f172a)", lineHeight: 1.4 }}>
                    {parsedCard.summary}
                  </div>

                  {/* Indicator Chips */}
                  {parsedCard.conditions && parsedCard.conditions.length > 0 && (
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8 }}>
                      {parsedCard.conditions.map((c, i) => (
                        <span
                          key={i}
                          style={{
                            fontSize: 11,
                            fontWeight: 700,
                            background: "var(--pb-surface, #ffffff)",
                            color: "#4c1d95",
                            padding: "3px 8px",
                            borderRadius: 5,
                            border: "1px solid var(--pb-edge, #ddd6fe)",
                            fontFamily: "monospace",
                          }}
                        >
                          {c.indicator === "CLOSE" ? "PRICE" : c.indicator} {c.params?.period ? `(${c.params.period})` : ""} {c.comparison} {typeof c.value === "number" ? (["CLOSE", "PRICE"].includes(c.indicator) ? `₹${c.value.toLocaleString("en-IN")}` : c.value) : JSON.stringify(c.value)}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Apply Button */}
              <button
                className="qwm-confirm-btn"
                disabled={submitting}
                onClick={handleCreateRule}
                style={{
                  width: "100%",
                  padding: "11px 16px",
                  fontSize: 13.5,
                  fontWeight: 700,
                  borderRadius: 9,
                  background: "#7c3aed",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 8,
                  boxShadow: "0 2px 8px rgba(124, 58, 237, 0.25)",
                }}
              >
                <Sparkles size={16} />
                <span>{submitting ? "Applying..." : "Apply & Start Watching"}</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
