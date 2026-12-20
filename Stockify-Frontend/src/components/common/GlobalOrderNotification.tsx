import { useEffect, useState, useRef, useContext, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { useWebSocket } from "../../context/WebSocketContext";
import { AuthContext } from "../../auth/AuthProvider";
import StockLogo from "./StockLogo";

export type OrderNotificationData = {
  kind: "ORDER";
  id: string;
  symbol: string;
  stockName?: string;
  side: "BUY" | "SELL";
  quantity?: number;
  price?: number;
  orderType?: string;
  orderId?: string | number;
  isStoploss?: boolean;
  pnl?: number;
};

export type AlertNotificationData = {
  kind: "ALERT";
  id: string;
  symbol: string;
  stockName?: string;
  price?: number;
  reason: string;
  strategyName?: string;
  indicators?: Record<string, any>;
  timestamp?: string | number;
};

export type AppNotification = OrderNotificationData | AlertNotificationData;

// Subtle pleasant chime for trade fill
const playSuccessSound = () => {
  try {
    const AudioContext = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioContext) return;
    const ctx = new AudioContext();

    const osc1 = ctx.createOscillator();
    const gain1 = ctx.createGain();
    osc1.type = "sine";
    osc1.frequency.setValueAtTime(587.33, ctx.currentTime);
    gain1.gain.setValueAtTime(0.04, ctx.currentTime);
    gain1.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.12);
    osc1.connect(gain1);
    gain1.connect(ctx.destination);
    osc1.start(ctx.currentTime);
    osc1.stop(ctx.currentTime + 0.12);

    const osc2 = ctx.createOscillator();
    const gain2 = ctx.createGain();
    osc2.type = "sine";
    osc2.frequency.setValueAtTime(880, ctx.currentTime + 0.07);
    gain2.gain.setValueAtTime(0.05, ctx.currentTime + 0.07);
    gain2.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.3);
    osc2.connect(gain2);
    gain2.connect(ctx.destination);
    osc2.start(ctx.currentTime + 0.07);
    osc2.stop(ctx.currentTime + 0.3);
  } catch (_) {}
};

// Distinct golden chime for technical indicator / price alert trigger
const playAlertSound = () => {
  try {
    const AudioContext = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioContext) return;
    const ctx = new AudioContext();

    // Stage 1: Note E5 (659.25 Hz)
    const osc1 = ctx.createOscillator();
    const gain1 = ctx.createGain();
    osc1.type = "sine";
    osc1.frequency.setValueAtTime(659.25, ctx.currentTime);
    gain1.gain.setValueAtTime(0.06, ctx.currentTime);
    gain1.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.18);
    osc1.connect(gain1);
    gain1.connect(ctx.destination);
    osc1.start(ctx.currentTime);
    osc1.stop(ctx.currentTime + 0.18);

    // Stage 2: Note B5 (987.77 Hz)
    const osc2 = ctx.createOscillator();
    const gain2 = ctx.createGain();
    osc2.type = "sine";
    osc2.frequency.setValueAtTime(987.77, ctx.currentTime + 0.09);
    gain2.gain.setValueAtTime(0.07, ctx.currentTime + 0.09);
    gain2.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.42);
    osc2.connect(gain2);
    gain2.connect(ctx.destination);
    osc2.start(ctx.currentTime + 0.09);
    osc2.stop(ctx.currentTime + 0.42);
  } catch (_) {}
};

export default function GlobalOrderNotification() {
  const { user } = useContext(AuthContext);
  const { lastMessage, subscribe, isConnected } = useWebSocket();
  const navigate = useNavigate();

  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const lastKeyRef = useRef<string | null>(null);

  // Subscribe to USER_EVENTS globally so executions & alerts are received on ANY page
  useEffect(() => {
    if (user && isConnected) {
      subscribe("USER_EVENTS");
    }
  }, [user, isConnected, subscribe]);

  const removeNotification = useCallback((id: string) => {
    setNotifications((prev) => prev.filter((n) => n.id !== id));
  }, []);

  // ── Dispatch Handler: Order Execution ──────────────────────────────────────
  const triggerOrderNotification = useCallback(
    (data: {
      symbol: string;
      stockName?: string;
      side?: "BUY" | "SELL";
      quantity?: number;
      price?: number;
      orderType?: string;
      orderId?: string | number;
      isStoploss?: boolean;
      pnl?: number;
    }) => {
      if (!data.symbol) return;
      const cleanSym = data.symbol.replace(/\.(NS|BO)$/i, "").trim().toUpperCase();
      const dedupKey = `ORDER_${data.orderId || ""}_${data.side || ""}_${cleanSym}_${data.quantity || ""}`;

      if (dedupKey && lastKeyRef.current === dedupKey) return;
      lastKeyRef.current = dedupKey;

      setTimeout(() => {
        if (lastKeyRef.current === dedupKey) lastKeyRef.current = null;
      }, 4000);

      const notifId = `order_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
      const newNotif: OrderNotificationData = {
        kind: "ORDER",
        id: notifId,
        symbol: cleanSym,
        stockName: data.stockName || cleanSym,
        side: data.side || "BUY",
        quantity: data.quantity ?? 1,
        price: data.price ? Number(data.price) : 0,
        orderType: data.orderType || "Market",
        orderId: data.orderId,
        isStoploss: data.isStoploss,
        pnl: data.pnl != null ? Number(data.pnl) : undefined,
      };

      setNotifications((prev) => [newNotif, ...prev.slice(0, 2)]);
      playSuccessSound();

      // If SELL notification arrived without pnl from WS/custom event, fetch latest order's realized_pnl
      if (newNotif.side === "SELL" && newNotif.pnl == null) {
        const host = import.meta.env.VITE_HOST_ADDRESS || "";
        fetch(`${host}/api/holdings/orders?page=1&limit=5`, { credentials: "include" })
          .then((r) => (r.ok ? r.json() : null))
          .then((resData) => {
            const list = Array.isArray(resData) ? resData : resData?.orders || resData?.trades || [];
            const match = list.find(
              (o: any) =>
                (data.orderId && String(o.id || o.order_id) === String(data.orderId)) ||
                (String(o.side || "").toUpperCase() === "SELL" &&
                  String(o.symbol || "").replace(/\.(NS|BO)$/i, "").toUpperCase() === cleanSym)
            );
            const resolvedPnl = match?.realized_pnl ?? match?.realizedPnl ?? match?.pnl;
            if (resolvedPnl != null && !isNaN(Number(resolvedPnl))) {
              setNotifications((prev) =>
                prev.map((n) => (n.id === notifId ? { ...n, pnl: Number(resolvedPnl) } : n))
              );
            }
          })
          .catch(() => {});
      }

      setTimeout(() => {
        removeNotification(notifId);
      }, 7000);
    },
    [removeNotification]
  );

  // ── Dispatch Handler: Watcher / Indicator Alert ────────────────────────────
  const triggerAlertNotification = useCallback(
    (data: {
      symbol: string;
      stockName?: string;
      price?: number;
      reason?: string;
      strategyName?: string;
      indicators?: Record<string, any>;
      timestamp?: string | number;
    }) => {
      if (!data.symbol) return;
      const cleanSym = data.symbol.replace(/\.(NS|BO)$/i, "").trim().toUpperCase();
      const reasonText = data.reason || "Smart price condition triggered";
      const dedupKey = `ALERT_${cleanSym}_${reasonText}`;

      if (lastKeyRef.current === dedupKey) return;
      lastKeyRef.current = dedupKey;

      setTimeout(() => {
        if (lastKeyRef.current === dedupKey) lastKeyRef.current = null;
      }, 5000);

      const notifId = `alert_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
      const newNotif: AlertNotificationData = {
        kind: "ALERT",
        id: notifId,
        symbol: cleanSym,
        stockName: data.stockName || cleanSym,
        price: data.price != null ? Number(data.price) : undefined,
        reason: reasonText,
        strategyName: data.strategyName || "Watch Alert",
        indicators: data.indicators || {},
        timestamp: data.timestamp || Date.now(),
      };

      setNotifications((prev) => [newNotif, ...prev.slice(0, 2)]);
      playAlertSound();

      setTimeout(() => {
        removeNotification(notifId);
      }, 8000);
    },
    [removeNotification]
  );

  // 1. Listen for live WebSocket messages (ORDER_EXECUTED & ALERT_TRIGGERED)
  useEffect(() => {
    if (!lastMessage) return;

    if (lastMessage.type === "ORDER_EXECUTED") {
      if (lastMessage.status && lastMessage.status !== "EXECUTED") return;
      if (lastMessage.category === "AEGIS_AGENT") return;
      const isStoploss = lastMessage.isStoploss === true || lastMessage.category === "STOPLOSS";
      const isAegis = lastMessage.category === "AEGIS";

      let orderTypeDisplay = lastMessage.orderType || "Market";
      if (isStoploss) {
        orderTypeDisplay = "Stoploss";
      } else if (isAegis) {
        orderTypeDisplay = "Aegis AI";
      }

      triggerOrderNotification({
        symbol: lastMessage.symbol,
        stockName: lastMessage.stockName,
        side: lastMessage.side,
        quantity: lastMessage.quantity,
        price: lastMessage.price,
        orderType: orderTypeDisplay,
        orderId: lastMessage.orderId,
        isStoploss,
        pnl: lastMessage.pnl ?? lastMessage.realizedPnl ?? lastMessage.profit,
      });
    } else if (lastMessage.type === "ORDER_FAILED") {
      triggerAlertNotification({
        symbol: lastMessage.symbol || "ORDER",
        stockName: lastMessage.stockName || lastMessage.symbol || "Order",
        reason: lastMessage.message || lastMessage.error || "Order execution failed",
        strategyName: "Order Rejected",
        timestamp: new Date().toISOString(),
      });
    } else if (
      lastMessage.type === "ALERT_TRIGGERED" ||
      lastMessage.type === "SIGNAL" ||
      lastMessage.category === "ALERT"
    ) {
      triggerAlertNotification({
        symbol: lastMessage.symbol,
        stockName: lastMessage.stockName,
        price: lastMessage.price,
        reason: lastMessage.reason,
        strategyName: lastMessage.strategyName || lastMessage.strategy_name,
        indicators: lastMessage.indicators,
        timestamp: lastMessage.timestamp,
      });
    }
  }, [lastMessage, triggerOrderNotification, triggerAlertNotification]);

  // 2. Listen for custom dispatch events (simulation order executions & alerts)
  useEffect(() => {
    const handleCustomOrder = (e: any) => {
      if (e.detail) {
        triggerOrderNotification(e.detail);
      }
    };
    const handleCustomAlert = (e: any) => {
      if (e.detail) {
        triggerAlertNotification(e.detail);
      }
    };

    window.addEventListener("STOCKIFY_ORDER_EXECUTED", handleCustomOrder);
    window.addEventListener("STOCKIFY_ALERT_TRIGGERED", handleCustomAlert);

    return () => {
      window.removeEventListener("STOCKIFY_ORDER_EXECUTED", handleCustomOrder);
      window.removeEventListener("STOCKIFY_ALERT_TRIGGERED", handleCustomAlert);
    };
  }, [triggerOrderNotification, triggerAlertNotification]);

  if (notifications.length === 0) return null;

  return (
    <div
      style={{
        position: "fixed",
        top: "24px",
        right: "24px",
        zIndex: 999999,
        display: "flex",
        flexDirection: "column",
        gap: "14px",
        pointerEvents: "none",
        width: "410px",
        maxWidth: "92vw",
      }}
    >
      <style>{`
        @keyframes slideInCard {
          0% { transform: translateY(-20px) scale(0.97); opacity: 0; }
          100% { transform: translateY(0) scale(1); opacity: 1; }
        }
        .pb-notif-card {
          pointer-events: auto;
          transition: transform 0.2s cubic-bezier(0.16, 1, 0.3, 1), box-shadow 0.2s ease;
        }
        .pb-notif-card:hover {
          transform: translateY(-2px);
          box-shadow: 0 22px 50px -10px rgba(0, 0, 0, 0.14), 0 6px 20px -2px rgba(0, 0, 0, 0.06);
        }
      `}</style>

      {notifications.map((notif) => {
        if (notif.kind === "ORDER") {
          const isBuy = notif.side === "BUY";
          const qty = Number(notif.quantity) || 1;
          const unitPrice = Number(notif.price) || 0;
          const totalPriceVal = (qty * unitPrice).toLocaleString("en-IN", {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          });
          const formattedUnitPrice = unitPrice.toLocaleString("en-IN", {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          });
          const hasPnl = !isBuy && notif.pnl != null && !isNaN(Number(notif.pnl));
          const pnlVal = hasPnl ? Number(notif.pnl) : 0;
          const isPositivePnl = hasPnl && pnlVal >= 0;
          const isNegativePnl = hasPnl && pnlVal < 0;

          // Color theme: BUY = indigo; SELL = green if P&L >= 0, red if P&L < 0, slate while resolving
          const statusColor = isBuy ? "#4f46e5" : isPositivePnl ? "#16a34a" : isNegativePnl ? "#dc2626" : "#475569";
          const bannerBg = isBuy ? "#eef2ff" : isPositivePnl ? "#eafaf1" : isNegativePnl ? "#fef2f2" : "#f1f5f9";
          const bannerStroke = isBuy ? "#4f46e5" : isPositivePnl ? "#10b981" : isNegativePnl ? "#ef4444" : "#64748b";
          const bannerDivider = isBuy
            ? "rgba(79, 70, 229, 0.25)"
            : isPositivePnl
            ? "rgba(16, 185, 129, 0.3)"
            : isNegativePnl
            ? "rgba(239, 68, 68, 0.3)"
            : "rgba(100, 116, 139, 0.25)";
          const bannerTextColor = isBuy ? "#3730a3" : isPositivePnl ? "#047857" : isNegativePnl ? "#b91c1c" : "#334155";
          const displayName =
            notif.stockName && notif.stockName !== notif.symbol
              ? notif.stockName
              : notif.symbol;

          return (
            <div
              key={notif.id}
              className="pb-notif-card"
              style={{
                background: "var(--pb-surface, #ffffff)",
                borderRadius: "24px",
                border: "1px solid var(--pb-line, #f0f2f5)",
                boxShadow:
                  "0 18px 45px -8px rgba(0, 0, 0, 0.1), 0 4px 16px -2px rgba(0, 0, 0, 0.04)",
                animation: "slideInCard 0.35s cubic-bezier(0.16, 1, 0.3, 1) forwards",
                padding: "22px 24px",
                fontFamily:
                  "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
                color: "var(--pb-ink, #0f172a)",
                cursor: "pointer",
              }}
              onClick={() => {
                navigate(`/stocks/${notif.symbol}`);
                removeNotification(notif.id);
              }}
              title="Click to view stock details"
            >
              {/* Top Row: Logo + Title + Status + "Just now" */}
              <div
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  justifyContent: "space-between",
                  gap: "14px",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "14px",
                    flex: 1,
                    minWidth: 0,
                  }}
                >
                  <div
                    style={{
                      width: "56px",
                      height: "56px",
                      minWidth: "56px",
                      borderRadius: "16px",
                      border: "1px solid var(--pb-line, #edf0f4)",
                      background: "var(--pb-surface, #ffffff)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      padding: "4px",
                      overflow: "hidden",
                    }}
                  >
                    <StockLogo
                      symbol={notif.symbol}
                      fallbackToAvatar={true}
                      style={{
                        width: "100%",
                        height: "100%",
                        objectFit: "contain",
                      }}
                    />
                  </div>

                  <div style={{ flex: 1, minWidth: 0 }}>
                    <h3
                      style={{
                        margin: "0 0 5px 0",
                        fontSize: "1.15rem",
                        fontWeight: 800,
                        color: "var(--pb-ink, #0f172a)",
                        lineHeight: 1.25,
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                      }}
                    >
                      {displayName}
                    </h3>

                    <div style={{ display: "flex", alignItems: "center", gap: "7px" }}>
                      <div
                        style={{
                          width: "18px",
                          height: "18px",
                          borderRadius: "50%",
                          background: statusColor,
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          flexShrink: 0,
                        }}
                      >
                        <svg
                          width="11"
                          height="11"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="#ffffff"
                          strokeWidth="3.6"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <polyline points="20 6 9 17 4 12" />
                        </svg>
                      </div>

                      <span
                        style={{
                          fontSize: "0.98rem",
                          fontWeight: 700,
                          color: statusColor,
                          letterSpacing: "-0.01em",
                        }}
                      >
                        {notif.isStoploss
                          ? "Stop-loss order executed"
                          : isBuy
                          ? "Buy order executed"
                          : "Sell order executed"}
                      </span>
                    </div>
                  </div>
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <span
                    style={{
                      fontSize: "0.85rem",
                      color: "var(--pb-muted, #94a3b8)",
                      fontWeight: 500,
                      whiteSpace: "nowrap",
                    }}
                  >
                    Just now
                  </span>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      removeNotification(notif.id);
                    }}
                    style={{
                      border: "none",
                      background: "transparent",
                      color: "var(--pb-muted, #94a3b8)",
                      cursor: "pointer",
                      padding: "2px",
                      borderRadius: "6px",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                    title="Dismiss"
                  >
                    <svg
                      width="15"
                      height="15"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <line x1="18" y1="6" x2="6" y2="18" />
                      <line x1="6" y1="6" x2="18" y2="18" />
                    </svg>
                  </button>
                </div>
              </div>

              {/* Thin Divider */}
              <div
                style={{
                  height: "1px",
                  background: "var(--pb-hover, #f1f5f9)",
                  margin: "16px 0 14px 0",
                }}
              />

              {/* Metrics Grid */}
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                }}
              >
                <div style={{ flex: 1, textAlign: "left" }}>
                  <div
                    style={{
                      fontSize: "0.88rem",
                      color: "var(--pb-muted, #64748b)",
                      fontWeight: 500,
                      marginBottom: "3px",
                    }}
                  >
                    Quantity
                  </div>
                  <div
                    style={{
                      fontSize: "1.12rem",
                      color: "var(--pb-ink, #0f172a)",
                      fontWeight: 800,
                      letterSpacing: "-0.01em",
                    }}
                  >
                    {qty} {qty === 1 ? "share" : "shares"}
                  </div>
                </div>

                <div
                  style={{
                    width: "1px",
                    height: "32px",
                    background: "var(--pb-hover, #f1f5f9)",
                    margin: "0 12px",
                  }}
                />

                <div style={{ flex: 1.1, textAlign: "left" }}>
                  <div
                    style={{
                      fontSize: "0.88rem",
                      color: "var(--pb-muted, #64748b)",
                      fontWeight: 500,
                      marginBottom: "3px",
                    }}
                  >
                    Price
                  </div>
                  <div
                    style={{
                      fontSize: "1.12rem",
                      color: "var(--pb-ink, #0f172a)",
                      fontWeight: 800,
                      letterSpacing: "-0.01em",
                    }}
                  >
                    ₹{formattedUnitPrice}
                  </div>
                </div>

                <div
                  style={{
                    width: "1px",
                    height: "32px",
                    background: "var(--pb-hover, #f1f5f9)",
                    margin: "0 12px",
                  }}
                />

                <div style={{ flex: 1, textAlign: "left" }}>
                  <div
                    style={{
                      fontSize: "0.88rem",
                      color: "var(--pb-muted, #64748b)",
                      fontWeight: 500,
                      marginBottom: "3px",
                    }}
                  >
                    Order type
                  </div>
                  <div
                    style={{
                      fontSize: "1.12rem",
                      color: "var(--pb-ink, #0f172a)",
                      fontWeight: 800,
                      letterSpacing: "-0.01em",
                    }}
                  >
                    {notif.orderType || "Market"}
                  </div>
                </div>
              </div>

              {/* Total / P&L Banner */}
              <div
                style={{
                  marginTop: "14px",
                  background: bannerBg,
                  borderRadius: "14px",
                  padding: "11px 16px",
                  display: "flex",
                  alignItems: "center",
                }}
              >
                <svg
                  width="22"
                  height="22"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke={bannerStroke}
                  strokeWidth="2.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  style={{ flexShrink: 0 }}
                >
                  {isBuy || isPositivePnl ? (
                    <>
                      <polyline points="23 6 13.5 15.5 8.5 10.5 1 18" />
                      <polyline points="17 6 23 6 23 12" />
                    </>
                  ) : (
                    <>
                      <polyline points="23 18 13.5 8.5 8.5 13.5 1 6" />
                      <polyline points="17 18 23 18 23 12" />
                    </>
                  )}
                </svg>

                <div
                  style={{
                    width: "1.5px",
                    height: "18px",
                    background: bannerDivider,
                    margin: "0 14px",
                  }}
                />

                <div
                  style={{
                    fontSize: "1.18rem",
                    fontWeight: 800,
                    color: bannerTextColor,
                    letterSpacing: "-0.02em",
                  }}
                >
                  {!isBuy && hasPnl
                    ? `P&L: ${isPositivePnl ? "+" : "-"}₹${Math.abs(pnlVal).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} · Total: ₹${totalPriceVal}`
                    : `Total: ₹${totalPriceVal}`}
                </div>
              </div>
            </div>
          );
        }

        // ── WATCHER / INDICATOR ALERT CARD ────────────────────────────────────
        const formattedPrice =
          notif.price != null
            ? Number(notif.price).toLocaleString("en-IN", {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              })
            : null;

        const displayName =
          notif.stockName && notif.stockName !== notif.symbol
            ? notif.stockName
            : notif.symbol;

        const indicatorKeys = notif.indicators
          ? Object.keys(notif.indicators).slice(0, 3)
          : [];

        return (
          <div
            key={notif.id}
            className="pb-notif-card"
            style={{
              background: "var(--pb-surface, #ffffff)",
              borderRadius: "24px",
              border: "1px solid var(--pb-edge, #fed7aa)",
              boxShadow:
                "0 20px 48px -10px rgba(245, 158, 11, 0.16), 0 4px 16px -2px rgba(0, 0, 0, 0.05)",
              animation: "slideInCard 0.35s cubic-bezier(0.16, 1, 0.3, 1) forwards",
              padding: "20px 22px",
              fontFamily:
                "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
              color: "var(--pb-ink, #0f172a)",
              cursor: "pointer",
              position: "relative",
              overflow: "hidden",
            }}
            onClick={() => {
              navigate(`/stocks/${notif.symbol}`);
              removeNotification(notif.id);
            }}
            title="Click to open stock details and trade"
          >
            {/* Top Amber Accent Line */}
            <div
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                right: 0,
                height: "4px",
                background: "linear-gradient(90deg, #f59e0b, #ef4444, #8b5cf6)",
              }}
            />

            {/* Top Row: Logo + Stock Name + Alert Pill + Close */}
            <div
              style={{
                display: "flex",
                alignItems: "flex-start",
                justifyContent: "space-between",
                gap: "12px",
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "12px",
                  flex: 1,
                  minWidth: 0,
                }}
              >
                <div
                  style={{
                    width: "52px",
                    height: "52px",
                    minWidth: "52px",
                    borderRadius: "15px",
                    border: "1px solid #fde68a",
                    background: "var(--pb-surface, #ffffff)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    padding: "4px",
                    overflow: "hidden",
                  }}
                >
                  <StockLogo
                    symbol={notif.symbol}
                    fallbackToAvatar={true}
                    style={{
                      width: "100%",
                      height: "100%",
                      objectFit: "contain",
                    }}
                  />
                </div>

                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                    <h3
                      style={{
                        margin: 0,
                        fontSize: "1.12rem",
                        fontWeight: 800,
                        color: "var(--pb-ink, #0f172a)",
                        lineHeight: 1.2,
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                      }}
                    >
                      {displayName}
                    </h3>
                    <span
                      style={{
                        fontSize: "0.78rem",
                        fontWeight: 700,
                        color: "var(--pb-muted, #64748b)",
                        background: "var(--pb-hover, #f1f5f9)",
                        padding: "2px 6px",
                        borderRadius: "6px",
                      }}
                    >
                      {notif.symbol}
                    </span>
                  </div>

                  {/* Pulsing Alert Badge */}
                  <div
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "6px",
                      marginTop: "5px",
                      background: "var(--pb-amber-bg, #fffbeb)",
                      border: "1px solid #fef08a",
                      borderRadius: "100px",
                      padding: "3px 10px",
                    }}
                  >
                    <span
                      style={{
                        width: "8px",
                        height: "8px",
                        borderRadius: "50%",
                        background: "#f59e0b",
                        boxShadow: "0 0 8px #f59e0b",
                        display: "inline-block",
                      }}
                    />
                    <span
                      style={{
                        fontSize: "0.82rem",
                        fontWeight: 800,
                        color: "var(--pb-amber, #b45309)",
                        letterSpacing: "-0.01em",
                      }}
                    >
                      Condition Met
                    </span>
                  </div>
                </div>
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <span
                  style={{
                    fontSize: "0.82rem",
                    color: "var(--pb-muted, #94a3b8)",
                    fontWeight: 500,
                    whiteSpace: "nowrap",
                  }}
                >
                  Just now
                </span>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    removeNotification(notif.id);
                  }}
                  style={{
                    border: "none",
                    background: "transparent",
                    color: "var(--pb-muted, #94a3b8)",
                    cursor: "pointer",
                    padding: "2px",
                    borderRadius: "6px",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                  title="Dismiss"
                >
                  <svg
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              </div>
            </div>

            {/* Condition Reason Callout */}
            <div
              style={{
                marginTop: "14px",
                padding: "10px 14px",
                background: "var(--pb-amber-bg, #fefce8)",
                borderRadius: "12px",
                border: "1px solid #fef08a",
                borderLeft: "4px solid #f59e0b",
                display: "flex",
                alignItems: "center",
                gap: "10px",
              }}
            >
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="#d97706"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                style={{ flexShrink: 0 }}
              >
                <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
                <path d="M13.73 21a2 2 0 0 1-3.46 0" />
              </svg>
              <div
                style={{
                  fontSize: "0.92rem",
                  fontWeight: 700,
                  color: "var(--pb-amber, #92400e)",
                  lineHeight: 1.35,
                  wordBreak: "break-word",
                }}
              >
                {notif.reason}
              </div>
            </div>

            {/* Metrics Info Row */}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                marginTop: "14px",
                paddingTop: "12px",
                borderTop: "1px solid var(--pb-line, #f1f5f9)",
              }}
            >
              {formattedPrice && (
                <div style={{ flex: 1 }}>
                  <div
                    style={{
                      fontSize: "0.82rem",
                      color: "var(--pb-muted, #64748b)",
                      fontWeight: 500,
                      marginBottom: "2px",
                    }}
                  >
                    Trigger Price
                  </div>
                  <div
                    style={{
                      fontSize: "1.15rem",
                      fontWeight: 800,
                      color: "var(--pb-ink, #0f172a)",
                      letterSpacing: "-0.01em",
                    }}
                  >
                    ₹{formattedPrice}
                  </div>
                </div>
              )}

              <div style={{ flex: 1.3, textAlign: formattedPrice ? "right" : "left" }}>
                <div
                  style={{
                    fontSize: "0.82rem",
                    color: "var(--pb-muted, #64748b)",
                    fontWeight: 500,
                    marginBottom: "2px",
                  }}
                >
                  Strategy
                </div>
                <div
                  style={{
                    fontSize: "0.95rem",
                    fontWeight: 700,
                    color: "var(--pb-body, #334155)",
                    whiteSpace: "nowrap",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                  }}
                >
                  {notif.strategyName || "Smart Watcher"}
                </div>
              </div>
            </div>

            {/* Indicator Pills if available */}
            {indicatorKeys.length > 0 && (
              <div
                style={{
                  display: "flex",
                  gap: "6px",
                  flexWrap: "wrap",
                  marginTop: "10px",
                }}
              >
                {indicatorKeys.map((k) => {
                  const val = notif.indicators?.[k];
                  const formattedVal =
                    typeof val === "number" ? val.toFixed(2) : String(val ?? "");
                  return (
                    <span
                      key={k}
                      style={{
                        fontSize: "0.76rem",
                        fontWeight: 700,
                        background: "var(--pb-hover, #f1f5f9)",
                        color: "var(--pb-body, #475569)",
                        padding: "2px 8px",
                        borderRadius: "6px",
                      }}
                    >
                      {k}: {formattedVal}
                    </span>
                  );
                })}
              </div>
            )}

            {/* Click to Trade Action Pill */}
            <div
              style={{
                marginTop: "12px",
                background: "#0f172a",
                borderRadius: "12px",
                padding: "9px 14px",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                color: "#ffffff",
                transition: "background 0.15s ease",
              }}
            >
              <span
                style={{
                  fontSize: "0.88rem",
                  fontWeight: 700,
                  letterSpacing: "-0.01em",
                }}
              >
                View Stock & Trade
              </span>
              <span style={{ fontSize: "1rem", fontWeight: 800 }}>→</span>
            </div>
          </div>
        );
      })}
    </div>
  );
}
