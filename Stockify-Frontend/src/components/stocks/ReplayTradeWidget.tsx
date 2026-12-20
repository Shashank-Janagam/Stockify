import { useState } from "react";
import "./ReplayTradeWidget.css";

interface ReplayTradeWidgetProps {
  initialTab?: "BUY" | "SELL";
  onBusyChange?: (busy: boolean) => void;
  symbol: string;
  companyName: string;
  currentPrice: number;
  simulatedTime: number | null;
  sessionId: number | null;
  heldQty: number;
  simCash: number;
  token: string | null;
  onTradeSuccess: () => void;
}

function formatSimTime(ts: number | null): string {
  if (!ts) return "—";
  try {
    const d = new Date(ts);
    const h = d.getUTCHours();
    const m = d.getUTCMinutes().toString().padStart(2, "0");
    const ampm = h >= 12 ? "PM" : "AM";
    const hour12 = (h % 12 || 12).toString().padStart(2, "0");
    return `${hour12}:${m} ${ampm}`;
  } catch {
    return "—";
  }
}

export default function ReplayTradeWidget({
  initialTab = "BUY",
  onBusyChange,
  symbol,
  companyName,
  currentPrice,
  simulatedTime,
  sessionId,
  heldQty,
  simCash,
  token,
  onTradeSuccess,
}: ReplayTradeWidgetProps) {
  const [tab, setTab] = useState<"BUY" | "SELL">(initialTab);
  const [qty, setQty] = useState<number>(1);
  const [loading, setLoading] = useState<boolean>(false);
  const [statusMsg, setStatusMsg] = useState<{ text: string; type: "success" | "error" } | null>(null);

  const HOST = import.meta.env.VITE_HOST_ADDRESS || "";

  const handleQtyChange = (val: number) => {
    setQty(Math.max(1, isNaN(val) ? 1 : Math.floor(val)));
  };

  const showStatus = (text: string, type: "success" | "error") => {
    setStatusMsg({ text, type });
    setTimeout(() => {
      setStatusMsg(null);
    }, 3500);
  };

  const handleTrade = async () => {
    if (!sessionId) {
      showStatus("Replay session not found", "error");
      return;
    }
    if (qty <= 0) {
      showStatus("Please enter a valid quantity", "error");
      return;
    }
    if (!currentPrice || currentPrice <= 0) {
      showStatus("Waiting for candle price", "error");
      return;
    }

    const totalValue = currentPrice * qty;

    if (tab === "BUY" && simCash < totalValue) {
      showStatus(`Insufficient cash (Required: ₹${totalValue.toFixed(2)})`, "error");
      return;
    }

    if (tab === "SELL" && heldQty < qty) {
      showStatus(`Cannot sell ${qty} shares (Holding: ${heldQty})`, "error");
      return;
    }

    setLoading(true);
    onBusyChange?.(true);
    const endpoint = tab === "BUY" ? "/api/simulation/buy" : "/api/simulation/sell";

    try {
      const res = await fetch(`${HOST}${endpoint}`, {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          symbol,
          quantity: qty,
          product_type: "Delivery",
          simulated_price: currentPrice,
          simulated_time: simulatedTime,
          replay_session_id: sessionId,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Simulation trade failed");
      }

      showStatus(`${tab === "BUY" ? "Bought" : "Sold"} ${qty} shares @ ₹${currentPrice.toFixed(2)}`, "success");

      window.dispatchEvent(
        new CustomEvent("STOCKIFY_ORDER_EXECUTED", {
          detail: {
            side: tab,
            symbol,
            stockName: companyName || symbol,
            quantity: qty,
            price: currentPrice,
            orderType: "Market (Simulation)",
            orderId: data.orderId || Date.now(),
          },
        })
      );

      onTradeSuccess();
    } catch (err: any) {
      showStatus(err.message || "Trade failed", "error");
    } finally {
      setLoading(false);
      onBusyChange?.(false);
    }
  };

  const totalValue = currentPrice > 0 ? (currentPrice * qty).toFixed(2) : "0.00";
  const canSubmit =
    currentPrice > 0 &&
    !loading &&
    (tab === "BUY" ? simCash >= currentPrice * qty : heldQty >= qty);

  return (
    <div className="simulated-order-panel">
      {/* Header */}
      <div className="sop-header">
        <div className="sop-title-wrap">
          <h3 className="sop-title">Simulated Order</h3>
          <p className="sop-subtitle">{companyName || symbol}</p>
        </div>
        <span className="sop-badge">Replay</span>
      </div>

      {/* Metrics Grid */}
      <div className="sop-metrics-grid">
        <div className="sop-metric-item">
          <span className="sop-metric-label">Replay Price</span>
          <span className="sop-metric-val">
            ₹{currentPrice > 0 ? currentPrice.toFixed(2) : "—"}
          </span>
        </div>
        <div className="sop-metric-item">
          <span className="sop-metric-label">Replay Time</span>
          <span className="sop-metric-val">{formatSimTime(simulatedTime)}</span>
        </div>
        <div className="sop-metric-item">
          <span className="sop-metric-label">Available Cash</span>
          <span className="sop-metric-val">
            ₹{simCash.toLocaleString("en-IN", { maximumFractionDigits: 0 })}
          </span>
        </div>
        <div className="sop-metric-item">
          <span className="sop-metric-label">Held Position</span>
          <span className="sop-metric-val highlight">{heldQty} shares</span>
        </div>
      </div>

      {/* Buy / Sell Tab Toggle */}
      <div className="sop-tab-row">
        <button
          type="button"
          className={`sop-tab-btn ${tab === "BUY" ? "active-buy" : ""}`}
          onClick={() => setTab("BUY")}
        >
          BUY
        </button>
        <button
          type="button"
          className={`sop-tab-btn ${tab === "SELL" ? "active-sell" : ""}`}
          onClick={() => setTab("SELL")}
        >
          SELL
        </button>
      </div>

      {/* Quantity Section */}
      <div className="sop-qty-block">
        <span className="sop-field-label">Quantity (Shares)</span>
        <div className="sop-qty-row">
          <div className="sop-qty-stepper">
            <button
              type="button"
              className="sop-step-btn"
              onClick={() => handleQtyChange(qty - 1)}
              disabled={qty <= 1 || loading}
            >
              -
            </button>
            <input
              type="number"
              className="sop-qty-input"
              value={qty}
              min={1}
              onChange={(e) => handleQtyChange(parseInt(e.target.value, 10))}
              disabled={loading}
            />
            <button
              type="button"
              className="sop-step-btn"
              onClick={() => handleQtyChange(qty + 1)}
              disabled={loading}
            >
              +
            </button>
          </div>

          <div className="sop-presets">
            {[1, 5, 10, 25, 50].map((preset) => (
              <button
                key={preset}
                type="button"
                className={`sop-preset-btn ${qty === preset ? "active" : ""}`}
                onClick={() => handleQtyChange(preset)}
                disabled={loading}
              >
                {preset}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Order Summary */}
      <div className="sop-summary-box">
        <div className="sop-summary-row">
          <span>{tab === "BUY" ? "Required Margin" : "Estimated Value"}</span>
          <strong>₹{totalValue}</strong>
        </div>
        <div className="sop-summary-row">
          <span>{tab === "BUY" ? "Available Cash" : "Holding Available"}</span>
          <strong>
            {tab === "BUY"
              ? `₹${simCash.toLocaleString("en-IN", { maximumFractionDigits: 0 })}`
              : `${heldQty} shares`}
          </strong>
        </div>
      </div>

      {/* Submit Button */}
      <button
        type="button"
        className={`sop-submit-btn ${tab === "BUY" ? "btn-buy" : "btn-sell"}`}
        onClick={handleTrade}
        disabled={!canSubmit}
      >
        {loading
          ? "Executing..."
          : tab === "BUY"
          ? `BUY ${qty} ${qty === 1 ? "SHARE" : "SHARES"}`
          : `SELL ${qty} ${qty === 1 ? "SHARE" : "SHARES"}`}
      </button>

      {/* Status Msg */}
      {statusMsg && (
        <div className={`sop-status ${statusMsg.type}`}>{statusMsg.text}</div>
      )}
    </div>
  );
}
