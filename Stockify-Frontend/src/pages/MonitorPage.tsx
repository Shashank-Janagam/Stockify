import {
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useNavigate } from "react-router-dom";
import BulkGroupCard, { type BulkGroupData } from "../components/stocks/BulkGroupCard";
import { Sparkles, Layers, ArrowRight, Activity, Bot, Trash2 } from "lucide-react";
import "../Styles/Monitor.css";

/* ─── Types ──────────────────────────────────────────────── */
interface WatcherDef {
  watcher_id: string;
  symbol: string;
  strategy: StrategyDef;
  cooldown_seconds: number;
  notify_telegram: boolean;
  notify_whatsapp: boolean;
  whatsapp_number: string;
  created_at: string;
}

interface StrategyDef {
  name: string;
  conditions: ConditionRow[];
}

interface ConditionRow {
  indicator: string;
  operator: string;
  value: number;
}

interface IndicatorSnapshot {
  RSI_14?: number;
  EMA_20?: number;
  EMA_50?: number;
  SMA_20?: number;
  MACD?: number;
  MACD_signal?: number;
  MACD_hist?: number;
  BB_upper?: number;
  BB_middle?: number;
  BB_lower?: number;
  [key: string]: number | undefined;
}

interface WatcherLiveState {
  price: number | null;
  prevPrice: number | null;
  indicators: IndicatorSnapshot;
  candle_count: number;
  timestamp: string | null;
  lastSignal: SignalEvent | null;
  signalExpiry: number | null;
}

interface SignalEvent {
  watcher_id: string;
  symbol: string;
  price: number;
  reason: string;
  indicators: IndicatorSnapshot;
  timestamp: string;
  signal?: string;
}

/* ─── Constants ──────────────────────────────────────────── */
const MONITOR_URL =
  (import.meta as any).env?.VITE_MONITOR_URL ?? "http://localhost:8001";
const WS_URL = MONITOR_URL.replace(/^http/, "ws");
const SIGNAL_DISPLAY_MS = 30_000;

/* ─── Helpers ────────────────────────────────────────────── */
function fmt(n?: number | null, dec = 2) {
  if (n === undefined || n === null || isNaN(n)) return "—";
  return n.toLocaleString("en-IN", {
    minimumFractionDigits: dec,
    maximumFractionDigits: dec,
  });
}

function fmtTime(val: string | number | null) {
  if (!val) return "—";
  try {
    const d = typeof val === "number" ? new Date(val > 1e11 ? val : val * 1000) : new Date(val);
    return isNaN(d.getTime()) ? String(val) : d.toLocaleTimeString("en-IN", { hour12: false });
  } catch {
    return String(val);
  }
}

function fmtDateTime(iso: string) {
  try {
    return new Date(iso).toLocaleString("en-IN", {
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  } catch {
    return iso;
  }
}

function getSymbolInitials(symbol: string) {
  return symbol.slice(0, 3).toUpperCase();
}

function inferSignalType(reason: string, signal?: string): "buy" | "sell" | "neutral" {
  const s = (signal ?? reason ?? "").toUpperCase();
  if (s.includes("BUY") || s.includes("LONG") || s.includes("BULL"))
    return "buy";
  if (s.includes("SELL") || s.includes("SHORT") || s.includes("BEAR"))
    return "sell";
  return "neutral";
}

function getRsiClass(rsi?: number) {
  if (rsi === undefined) return "";
  if (rsi >= 70) return "chip-rsi-high";
  if (rsi <= 30) return "chip-rsi-low";
  return "";
}

function getMacdClass(hist?: number) {
  if (hist === undefined) return "";
  return hist > 0 ? "chip-macd-bull" : "chip-macd-bear";
}

function emptyLive(): WatcherLiveState {
  return {
    price: null,
    prevPrice: null,
    indicators: {},
    candle_count: 0,
    timestamp: null,
    lastSignal: null,
    signalExpiry: null,
  };
}

/* ─── Main Monitor Page ─────────────────────────────────── */
export default function MonitorPage() {
  const navigate = useNavigate();

  /* Watchers list from REST */
  const [watchers, setWatchers] = useState<WatcherDef[]>([]);
  /* Live state keyed by watcher_id */
  const [liveMap, setLiveMap] = useState<Map<string, WatcherLiveState>>(new Map());
  /* Signal history */
  const [signals, setSignals] = useState<SignalEvent[]>([]);
  /* WS health */
  const [wsStatus, setWsStatus] = useState<"connecting" | "connected" | "disconnected">("connecting");
  /* Price flash set (watcher_id → "up" | "down") */
  const [priceFlash, setPriceFlash] = useState<Map<string, "up" | "down">>(new Map());
  /* Bulk Alert Groups State */
  const [bulkGroups, setBulkGroups] = useState<BulkGroupData[]>([]);

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const signalTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  /* ── REST: load watchers ───────────────────────────────── */
  const loadWatchers = useCallback(async () => {
    try {
      const r = await fetch(`${MONITOR_URL}/api/watchers/`);
      if (!r.ok) return;
      const res = await r.json();
      const list: WatcherDef[] = Array.isArray(res) ? res : (res?.watchers ?? []);
      setWatchers(list);
      setLiveMap((prev) => {
        const next = new Map(prev);
        list.forEach((w: any) => {
          const cur = next.get(w.watcher_id) ?? emptyLive();
          next.set(w.watcher_id, {
            ...cur,
            price: w.last_price ?? cur.price,
            indicators: (w.indicators && Object.keys(w.indicators).length > 0) ? w.indicators : cur.indicators,
            candle_count: w.candle_count ?? cur.candle_count,
          });
        });
        return next;
      });
    } catch {
      /* silently ignore — WS will carry data */
    }
  }, []);

  const loadSignals = useCallback(async () => {
    try {
      const r = await fetch(`${MONITOR_URL}/api/signals/`);
      if (!r.ok) return;
      const res = await r.json();
      const list: SignalEvent[] = Array.isArray(res) ? res : (res?.signals ?? []);
      setSignals(list.slice(0, 50));
    } catch {}
  }, []);

  const loadBulkGroups = useCallback(async () => {
    try {
      const r = await fetch(`${MONITOR_URL}/api/watchers/groups`);
      if (!r.ok) return;
      const res = await r.json();
      setBulkGroups(res.groups || []);
    } catch {}
  }, []);

  /* ── WebSocket ────────────────────────────────────────── */
  const connectWS = useCallback(() => {
    if (wsRef.current) {
      wsRef.current.onclose = null;
      wsRef.current.close();
    }
    setWsStatus("connecting");
    const ws = new WebSocket(`${WS_URL}/ws/dashboard`);
    wsRef.current = ws;

    ws.onopen = () => setWsStatus("connected");

    ws.onmessage = (ev) => {
      let msg: any;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }

      switch (msg.type) {
        case "connected": {
          const serverWatchers: WatcherDef[] = Array.isArray(msg?.watchers) ? msg.watchers : [];
          setWatchers((prev) => {
            const ids = new Set(prev.map((w) => w.watcher_id));
            const merged = [...prev];
            serverWatchers.forEach((sw) => {
              if (!ids.has(sw.watcher_id)) merged.push(sw);
            });
            return merged;
          });
          setLiveMap((prev) => {
            const next = new Map(prev);
            serverWatchers.forEach((sw: any) => {
              const cur = next.get(sw.watcher_id) ?? emptyLive();
              next.set(sw.watcher_id, {
                ...cur,
                price: sw.last_price ?? cur.price,
                indicators: (sw.indicators && Object.keys(sw.indicators).length > 0) ? sw.indicators : cur.indicators,
                candle_count: sw.candle_count ?? cur.candle_count,
              });
            });
            return next;
          });
          break;
        }

        case "TICK": {
          const { watcher_id, price } = msg;
          setLiveMap((prev) => {
            const next = new Map(prev);
            const cur = next.get(watcher_id) ?? emptyLive();
            const prevPrice = cur.price;
            next.set(watcher_id, {
              ...cur,
              price,
              prevPrice,
              timestamp: msg.timestamp ?? null,
            });
            return next;
          });
          const prevState = liveMap.get(watcher_id);
          if (prevState?.price !== null) {
            const dir = price >= (prevState?.price ?? price) ? "up" : "down";
            setPriceFlash((prev) => {
              const n = new Map(prev);
              n.set(watcher_id, dir);
              return n;
            });
            setTimeout(() => {
              setPriceFlash((prev) => {
                const n = new Map(prev);
                n.delete(watcher_id);
                return n;
              });
            }, 600);
          }
          break;
        }

        case "INDICATORS": {
          const { watcher_id, price, indicators, candle_count, timestamp } = msg;
          setLiveMap((prev) => {
            const next = new Map(prev);
            const cur = next.get(watcher_id) ?? emptyLive();
            next.set(watcher_id, {
              ...cur,
              price: price ?? cur.price,
              indicators: indicators ?? cur.indicators,
              candle_count: candle_count ?? cur.candle_count,
              timestamp: timestamp ?? cur.timestamp,
            });
            return next;
          });
          break;
        }

        case "SIGNAL": {
          const sig: SignalEvent = {
            watcher_id: msg.watcher_id,
            symbol: msg.symbol,
            price: msg.price,
            reason: msg.reason,
            indicators: msg.indicators ?? {},
            timestamp: msg.timestamp,
            signal: msg.signal,
          };
          setLiveMap((prev) => {
            const next = new Map(prev);
            const cur = next.get(sig.watcher_id) ?? emptyLive();
            const expiry = Date.now() + SIGNAL_DISPLAY_MS;
            next.set(sig.watcher_id, {
              ...cur,
              lastSignal: sig,
              signalExpiry: expiry,
            });
            return next;
          });
          const existing = signalTimers.current.get(sig.watcher_id);
          if (existing) clearTimeout(existing);
          const t = setTimeout(() => {
            setLiveMap((prev) => {
              const next = new Map(prev);
              const cur = next.get(sig.watcher_id);
              if (cur) next.set(sig.watcher_id, { ...cur, lastSignal: null, signalExpiry: null });
              return next;
            });
            signalTimers.current.delete(sig.watcher_id);
          }, SIGNAL_DISPLAY_MS);
          signalTimers.current.set(sig.watcher_id, t);
          setSignals((prev) => [sig, ...prev].slice(0, 50));
          break;
        }

        default:
          break;
      }
    };

    ws.onerror = () => setWsStatus("disconnected");
    ws.onclose = () => {
      setWsStatus("disconnected");
      if (reconnectTimer.current) clearTimeout(reconnectTimer.current);
      reconnectTimer.current = setTimeout(connectWS, 3000);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    loadWatchers();
    loadSignals();
    loadBulkGroups();
    connectWS();
    return () => {
      if (wsRef.current) {
        wsRef.current.onclose = null;
        wsRef.current.close();
      }
      if (reconnectTimer.current) clearTimeout(reconnectTimer.current);
      signalTimers.current.forEach((t) => clearTimeout(t));
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /* ── Remove/Delete single watcher ─────────────────────── */
  const handleRemove = async (watcherId: string) => {
    if (!window.confirm("Delete this watcher?")) return;
    try {
      await fetch(`${MONITOR_URL}/api/watchers/${watcherId}`, {
        method: "DELETE",
      });
    } catch {}
    setWatchers((prev) => prev.filter((w) => w.watcher_id !== watcherId));
    setLiveMap((prev) => {
      const next = new Map(prev);
      next.delete(watcherId);
      return next;
    });
  };

  const handleOpenAegisWithPrompt = (promptText: string) => {
    navigate(`/aegis?prompt=${encodeURIComponent(promptText)}`);
  };

  /* ── Stats ───────────────────────────────────────────── */
  const totalActive = watchers.length;
  const totalSignals = signals.length;

  return (
    <div className="mon-page">
      {/* ── Hero ── */}
      <div className="mon-hero">
        <div className="mon-hero-left">
          <div className="mon-hero-icon">
            <Activity size={22} />
          </div>
          <div>
            <h1 className="mon-hero-title">Live Market Monitor</h1>
            <p className="mon-hero-sub">Real-time indicators & safety alerts orchestrated by AEGIS</p>
          </div>
        </div>
        <div className="mon-hero-badges">
          <span className={`mon-badge ${wsStatus === "connected" ? "mon-badge-connected" : "mon-badge-disconnected"}`}>
            <span className="mon-badge-dot" />
            {wsStatus === "connected" ? "Connected" : wsStatus === "connecting" ? "Connecting…" : "Disconnected"}
          </span>
          <span className="mon-badge mon-badge-count">
            {bulkGroups.length} Group{bulkGroups.length !== 1 ? "s" : ""}
          </span>
          <span className="mon-badge mon-badge-count">
            {totalActive} Watcher{totalActive !== 1 ? "s" : ""}
          </span>
          {totalSignals > 0 && (
            <span className="mon-badge" style={{ background: "#fef9c3", color: "#b45309", border: "1px solid #fde68a" }}>
              {totalSignals} Signal{totalSignals !== 1 ? "s" : ""}
            </span>
          )}
        </div>
      </div>

      {/* ── Main Layout: Left Aegis Hub + Right Active Monitors ── */}
      <div className="mon-layout">
        {/* ── Left Sidebar: Aegis AI Monitoring Control Card (No Manual User Inputs) ── */}
        <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
          <div
            className="mon-card"
            style={{
              background: "linear-gradient(145deg, #ffffff 0%, #f8fafc 100%)",
              border: "1.5px solid #e2e8f0",
              boxShadow: "0 8px 24px -4px rgba(0, 0, 0, 0.06)",
            }}
          >
            {/* Aegis Header Banner */}
            <div
              style={{
                padding: "20px 20px 16px",
                background: "linear-gradient(135deg, rgba(139, 92, 246, 0.1) 0%, rgba(16, 185, 129, 0.08) 100%)",
                borderBottom: "1px solid rgba(139, 92, 246, 0.15)",
                display: "flex",
                alignItems: "center",
                gap: "12px",
              }}
            >
              <div
                style={{
                  width: "40px",
                  height: "40px",
                  borderRadius: "12px",
                  background: "linear-gradient(135deg, #7c3aed, #10b981)",
                  color: "#ffffff",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  boxShadow: "0 4px 12px rgba(124, 58, 237, 0.3)",
                  flexShrink: 0,
                }}
              >
                <Bot size={22} />
              </div>
              <div>
                <h3 style={{ margin: 0, fontSize: "1.05rem", fontWeight: 800, color: "#0f172a" }}>
                  AEGIS AI Sentinel
                </h3>
                <span style={{ fontSize: "0.8rem", color: "#6d28d9", fontWeight: 600 }}>
                  Autonomous Market Copilot
                </span>
              </div>
            </div>

            <div style={{ padding: "18px 20px" }}>
              <p style={{ margin: "0 0 14px", fontSize: "0.86rem", color: "#475569", lineHeight: "1.55" }}>
                All stock monitoring, bulk basket protection, and indicator rules are <b>managed completely by AEGIS AI</b>.
              </p>

              <div
                style={{
                  padding: "10px 12px",
                  borderRadius: "10px",
                  background: "#f1f5f9",
                  fontSize: "0.78rem",
                  color: "#64748b",
                  marginBottom: "16px",
                  lineHeight: "1.4",
                }}
              >
                🛡️ You can review live ticks and <b>delete current monitors</b> below. To create or change monitors, ask Aegis in plain English.
              </div>

              {/* Prompt Suggestions */}
              <div style={{ marginBottom: "18px" }}>
                <span
                  style={{
                    display: "block",
                    fontSize: "0.78rem",
                    fontWeight: 700,
                    color: "#64748b",
                    textTransform: "uppercase",
                    letterSpacing: "0.5px",
                    marginBottom: "8px",
                  }}
                >
                  Ask Aegis to monitor:
                </span>
                <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                  {[
                    "Protect my holdings if any drops 5%",
                    "Watch Bank Nifty for volume spikes",
                    "Alert me if TCS drops below 3500",
                    "Monitor my watchlist for ±3% moves",
                    "Notify when Nifty 50 hits 52-week low",
                  ].map((p, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => handleOpenAegisWithPrompt(p)}
                      style={{
                        textAlign: "left",
                        background: "#ffffff",
                        border: "1px solid #e2e8f0",
                        borderRadius: "10px",
                        padding: "8px 12px",
                        fontSize: "0.82rem",
                        color: "#334155",
                        cursor: "pointer",
                        transition: "all 0.15s ease",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "6px",
                      }}
                      onMouseEnter={(e) => {
                        e.currentTarget.style.borderColor = "#a855f7";
                        e.currentTarget.style.color = "#7c3aed";
                        e.currentTarget.style.background = "#faf5ff";
                      }}
                      onMouseLeave={(e) => {
                        e.currentTarget.style.borderColor = "#e2e8f0";
                        e.currentTarget.style.color = "#334155";
                        e.currentTarget.style.background = "#ffffff";
                      }}
                    >
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        "{p}"
                      </span>
                      <ArrowRight size={13} color="#94a3b8" />
                    </button>
                  ))}
                </div>
              </div>

              {/* Primary Action Button */}
              <button
                type="button"
                onClick={() => navigate("/aegis")}
                style={{
                  width: "100%",
                  border: "none",
                  borderRadius: "12px",
                  background: "linear-gradient(135deg, #7c3aed 0%, #6d28d9 100%)",
                  color: "#ffffff",
                  padding: "12px 16px",
                  fontSize: "0.92rem",
                  fontWeight: 700,
                  cursor: "pointer",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: "8px",
                  boxShadow: "0 4px 14px rgba(124, 58, 237, 0.35)",
                  transition: "transform 0.15s ease",
                }}
                onMouseEnter={(e) => (e.currentTarget.style.transform = "translateY(-1px)")}
                onMouseLeave={(e) => (e.currentTarget.style.transform = "translateY(0)")}
              >
                <Sparkles size={16} /> Open Aegis Copilot <ArrowRight size={16} />
              </button>
            </div>
          </div>
        </div>

        {/* ── Right Content: Active Monitors (Bulk Groups & Single Watchers with Delete Buttons) ── */}
        <div style={{ display: "flex", flexDirection: "column", gap: "24px" }}>
          {/* 1. Bulk Alert Groups */}
          <div
            style={{
              background: "#ffffff",
              borderRadius: "20px",
              border: "1px solid #e2e8f0",
              padding: "20px 24px",
              boxShadow: "0 4px 16px -2px rgba(0, 0, 0, 0.04)",
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                marginBottom: "16px",
                flexWrap: "wrap",
                gap: "12px",
              }}
            >
              <div>
                <h2
                  style={{
                    margin: 0,
                    fontSize: "1.18rem",
                    fontWeight: 800,
                    color: "#0f172a",
                    display: "flex",
                    alignItems: "center",
                    gap: "8px",
                  }}
                >
                  <Layers size={20} color="#16a34a" />
                  Bulk Alert Groups
                  <span
                    style={{
                      fontSize: "0.78rem",
                      fontWeight: 700,
                      background: "#f1f5f9",
                      color: "#475569",
                      padding: "2px 8px",
                      borderRadius: "100px",
                    }}
                  >
                    {bulkGroups.length}
                  </span>
                </h2>
                <p style={{ margin: "2px 0 0 0", fontSize: "0.85rem", color: "#64748b" }}>
                  All bulk safety monitors currently active. Tap the trash icon on any card to delete.
                </p>
              </div>
            </div>

            {/* Groups list or Empty State */}
            {bulkGroups.length === 0 ? (
              <div
                style={{
                  padding: "28px 20px",
                  textAlign: "center",
                  background: "#f8fafc",
                  borderRadius: "14px",
                  border: "1px dashed #cbd5e1",
                }}
              >
                <div style={{ fontSize: "28px", marginBottom: "6px" }}>📁</div>
                <div style={{ fontSize: "0.95rem", fontWeight: 700, color: "#0f172a" }}>
                  No bulk alert groups active
                </div>
                <div style={{ fontSize: "0.84rem", color: "#64748b", marginTop: "2px" }}>
                  Ask Aegis: <i>"Protect my holdings if any drops 5%"</i> or <i>"Watch Bank Nifty"</i> to turn on group monitoring.
                </div>
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                {bulkGroups.map((grp) => (
                  <BulkGroupCard
                    key={grp.group_id}
                    group={grp}
                    onUpdated={() => {
                      loadBulkGroups();
                      loadWatchers();
                    }}
                    onDeleted={() => {
                      loadBulkGroups();
                      loadWatchers();
                    }}
                  />
                ))}
              </div>
            )}
          </div>

          {/* 2. Active Single Watchers */}
          <div>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                marginBottom: "14px",
              }}
            >
              <div>
                <h3 style={{ margin: 0, fontSize: "1.1rem", fontWeight: 800, color: "#0f172a" }}>
                  Active Stock Watchers ({watchers.length})
                </h3>
                <span style={{ fontSize: "0.82rem", color: "#64748b" }}>
                  Live ticks and indicators. Click "Remove" to delete any watcher.
                </span>
              </div>
            </div>

            {watchers.length === 0 ? (
              <div className="mon-card">
                <div className="mon-empty">
                  <div className="mon-empty-icon">📡</div>
                  <div className="mon-empty-text">No active single watchers</div>
                  <div className="mon-empty-sub">
                    Ask Aegis: <i>"Alert me when TCS RSI drops below 30"</i> to start watching.
                  </div>
                </div>
              </div>
            ) : (
              <div className="mon-watcher-grid">
                {watchers.map((w) => (
                  <WatcherCard
                    key={w.watcher_id}
                    watcher={w}
                    live={liveMap.get(w.watcher_id) ?? emptyLive()}
                    flash={priceFlash.get(w.watcher_id) ?? null}
                    onRemove={() => handleRemove(w.watcher_id)}
                  />
                ))}
              </div>
            )}
          </div>

          {/* 3. Signal History */}
          <div className="mon-card">
            <div className="mon-card-header">
              <h2 className="mon-card-title">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z" />
                </svg>
                Signal History
              </h2>
              {signals.length > 0 && (
                <button
                  className="mon-btn-sm mon-btn-danger"
                  onClick={async () => {
                    await fetch(`${MONITOR_URL}/api/signals/clear`, { method: "DELETE" }).catch(() => {});
                    setSignals([]);
                  }}
                >
                  Clear History
                </button>
              )}
            </div>
            {signals.length === 0 ? (
              <div className="mon-empty" style={{ padding: "32px 24px" }}>
                <div className="mon-empty-icon" style={{ fontSize: 28 }}>⚡</div>
                <div className="mon-empty-text">No signals fired yet</div>
                <div className="mon-empty-sub">Signals appear here when condition triggers are met</div>
              </div>
            ) : (
              <div className="mon-history-scroll">
                <table className="mon-history-table">
                  <thead>
                    <tr>
                      <th>Time</th>
                      <th>Symbol</th>
                      <th>Price</th>
                      <th>Signal</th>
                      <th>Reason</th>
                    </tr>
                  </thead>
                  <tbody>
                    {signals.map((sig, idx) => {
                      const type = inferSignalType(sig.reason, sig.signal);
                      return (
                        <tr key={`${sig.watcher_id}-${sig.timestamp}-${idx}`}>
                          <td style={{ color: "#64748b", whiteSpace: "nowrap" }}>
                            {fmtDateTime(sig.timestamp)}
                          </td>
                          <td className="mon-history-symbol">{sig.symbol}</td>
                          <td style={{ fontVariantNumeric: "tabular-nums" }}>
                            ₹{fmt(sig.price)}
                          </td>
                          <td>
                            <span className={`mon-signal-pill ${type}`}>
                              {type === "buy" ? "▲ BUY" : type === "sell" ? "▼ SELL" : "● SIGNAL"}
                            </span>
                          </td>
                          <td className="mon-history-reason" title={sig.reason}>
                            {sig.reason}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ─── Watcher Card ───────────────────────────────────────── */
interface WatcherCardProps {
  watcher: WatcherDef;
  live: WatcherLiveState;
  flash: "up" | "down" | null;
  onRemove: () => void;
}

function WatcherCard({ watcher, live, flash, onRemove }: WatcherCardProps) {
  const { symbol } = watcher;
  const indicators = live.indicators ?? {};
  const { price, timestamp, lastSignal } = live;

  const priceClass = flash
    ? flash === "up"
      ? "mon-price flash-up"
      : "mon-price flash-down"
    : "mon-price";

  const chips: { label: string; value: number | undefined; extraClass: string }[] = [
    { label: "RSI", value: indicators.RSI_14, extraClass: getRsiClass(indicators.RSI_14) },
    { label: "EMA20", value: indicators.EMA_20, extraClass: "" },
    { label: "EMA50", value: indicators.EMA_50, extraClass: "" },
    { label: "MACD", value: indicators.MACD, extraClass: getMacdClass(indicators.MACD_hist) },
  ];

  return (
    <div className={`mon-watcher-card${lastSignal ? " mon-signal-active" : ""}`}>
      {/* Header */}
      <div className="mon-watcher-header">
        <div className="mon-watcher-symbol">
          <div className="mon-symbol-avatar">{getSymbolInitials(symbol)}</div>
          <div>
            <div className="mon-symbol-name">{symbol}</div>
            <div className="mon-symbol-exchange">NSE / BSE</div>
          </div>
        </div>
        <div className="mon-watcher-actions">
          <span
            className={`mon-status-dot ${price !== null ? "active" : "waiting"}`}
            title={price !== null ? "Live data flowing" : "Waiting for tick…"}
          />
          <button
            className="mon-btn-sm mon-btn-danger"
            onClick={onRemove}
            title="Delete this watcher"
          >
            <Trash2 size={13} style={{ marginRight: "3px" }} />
            Delete
          </button>
        </div>
      </div>

      {/* Price */}
      <div className="mon-price-area">
        <div>
          <div className={priceClass}>
            {price !== null ? `₹${fmt(price)}` : (
              <span className="mon-sk mon-sk-price" style={{ display: "block" }} />
            )}
          </div>
          {timestamp && (
            <div className="mon-timestamp">Last tick: {fmtTime(timestamp)}</div>
          )}
        </div>
      </div>

      {/* Indicators row */}
      <div className="mon-indicators-row">
        {chips.map((c) => (
          <span
            key={c.label}
            className={`mon-chip ${c.extraClass}`}
          >
            <span className="mon-chip-label">{c.label}</span>
            <span className="mon-chip-val">{fmt(c.value)}</span>
          </span>
        ))}
      </div>

      {/* Active Signal Alert */}
      {lastSignal && (
        <div className="mon-signal-banner">
          <span className="mon-signal-banner-icon">⚡</span>
          <span className="mon-signal-banner-text">{lastSignal.reason}</span>
        </div>
      )}
    </div>
  );
}
