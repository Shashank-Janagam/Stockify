import "../../Styles/orderPanel.css";
import { useState, useEffect, useRef } from "react";
import { useContext } from "react";
import { AuthContext } from "../../auth/AuthProvider";
const imageinvest = "https://mystockifyassets.blob.core.windows.net/assets/imageinv.png";
import AddMoneyCard from "../funds/AddMoneyCard";

type OrderPanelProps = {
  depthDraft?: {side:"BUY"|"SELL"; price:number} | null;
  clearDraft?: () => void;
  inSheet?: boolean;
  onBusyChange?: (busy: boolean) => void;
  symbol: string;
  companyName: string;
  price: number;
  changePercent: number;
  fullExchangeName: "NSE" | "BSE";
  onLoginClick: () => void;
  rerefresh: () => void;
  trades: Trade[];
  availableQty: number;
  intradayQty?: number;
  deliveryQty?: number;
  refresh: number;
  onBuySellChange?: (type: "BUY" | "SELL") => void;
  onModeChange?: (mode: "Delivery" | "Intraday") => void;
  onQtyChange?: (qty: number) => void;
  onSubmit?: (data: {
    type: "BUY" | "SELL";
    mode: "Delivery" | "Intraday";
    qty: number;
  }) => void;
  isSimulation?: boolean;
  simulatedTime?: number | null;
  replaySessionId?: number | null;
  initialTab?: "BUY" | "SELL";
  initialMode?: "Delivery" | "Intraday";
  initialQty?: number | string;
};

type Balance = {
  cash: number;
  blocked: number;
};

type Trade = {
  side: "BUY" | "SELL";
  quantity: number;
  pricePerShare: number;
  createdAtIST: string;
};

export default function OrderPanel({
  depthDraft, clearDraft,
  inSheet = false,
  onBusyChange,
  trades,
  symbol,
  price,
  companyName,
  fullExchangeName,
  onLoginClick,
  changePercent,
  onBuySellChange,
  onModeChange,
  onQtyChange,
  onSubmit,
  availableQty,
  intradayQty = 0,
  deliveryQty = 0,
  refresh,
  rerefresh,
  isSimulation = false,
  simulatedTime = null,
  replaySessionId = null,
  initialTab = "BUY",
  initialMode = "Delivery",
  initialQty = "",
}: OrderPanelProps) {
  const [tab, setTab] = useState<"BUY" | "SELL">(initialTab);
  const [mode, setMode] = useState<"Delivery" | "Intraday">(initialMode);
  const [qty, setQty] = useState<string>(initialQty !== "" && initialQty != null ? String(initialQty) : "");
  const currentAvailable = mode === "Delivery" ? deliveryQty : intradayQty;
  const [slEnabled, setSlEnabled] = useState(false);
  const [trailMode, setTrailMode] = useState(false);
  const [slType, setSlType] = useState<"PRICE" | "PERCENT">("PERCENT");
  const [slValue, setSlValue] = useState<string>("");
  const [orderType, setOrderType] = useState<"Market" | "Limit">("Market");
  const [limitPrice, setLimitPrice] = useState<string>("");

  const HOST = import.meta.env.VITE_HOST_ADDRESS || "";

  const [showAddMoney, setShowAddMoney] = useState(false);
  const [loading, setLoading] = useState(false);
  const [orderFeedback, setOrderFeedback] = useState<{ type: "pending" | "success" | "error"; text: string } | null>(null);
  const inFlightRef = useRef(false);
  const pendingKeyRef = useRef<string | null>(null);
  const { user } = useContext(AuthContext);
  const [token, setToken] = useState<string | null>(null);
  const [balance, setBalance] = useState<Balance | null>(null);
  const qtyNum = Number(qty);
  const supportsLimit = !isSimulation && fullExchangeName === "NSE" && !/\.BO$/i.test(symbol);
  useEffect(() => {
    if (!depthDraft || !supportsLimit || inFlightRef.current) return;
    setTab(depthDraft.side);
    setSlEnabled(false);
    setOrderType("Limit");
    setLimitPrice(depthDraft.price.toFixed(2));
    setOrderFeedback(null);
    clearDraft?.();
  }, [depthDraft, supportsLimit, clearDraft]);
  const isLimit = orderType === "Limit";
  const invalidLimit = isLimit && (!supportsLimit || !/^\d{1,9}(\.\d{1,2})?$/.test(limitPrice) || Number(limitPrice) <= 0);
  const unitPrice = isLimit ? Number(limitPrice) : price;
  const approxReq = Number((qtyNum * unitPrice).toFixed(2));
  const trailing = slEnabled && trailMode && tab === "SELL" && supportsLimit;
  const trigger = slType === "PRICE" ? (trailing ? price - Number(slValue) : Number(slValue))
    : price * (1 + (tab === "BUY" ? 1 : -1) * Number(slValue) / 100);
  const triggerPrice = Number(trigger.toFixed(2));
  const invalidTrigger = slEnabled && (!(Number(slValue) > 0) || !Number.isFinite(triggerPrice) || triggerPrice <= 0 || (trailing && (triggerPrice >= price || !/^\d{1,9}(\.\d{1,2})?$/.test(slValue))));
  const [StockChange, setStockChange] = useState<number>(0);
  const [StockChangePercent, setStockChangePercent] = useState<number>(0);

  const HOST_ADDR = HOST;

  useEffect(() => {
    pendingKeyRef.current = null;
  }, [symbol, tab, qty, mode, orderType, limitPrice, slEnabled, slType, slValue, trailing]);

  async function submitManualOrder(side: "BUY" | "SELL") {
    if (!user || !token || inFlightRef.current) return;
    inFlightRef.current = true;
    setOrderFeedback(null);
    let clearPendingKey = false;

    try {
      setLoading(true);
      onBusyChange?.(true);
      const finalQty = qtyNum;
      if (!Number.isSafeInteger(finalQty) || finalQty <= 0) {
        alert("Enter a valid quantity");
        return;
      }

      if (invalidTrigger || invalidLimit) return;

      const idempotencyKey =
        pendingKeyRef.current ||
        `manual_${typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}_${Math.random().toString(36).slice(2)}`}`;
      pendingKeyRef.current = idempotencyKey;

      const endpoint = isSimulation
        ? (side === "BUY" ? "/api/simulation/buy" : "/api/simulation/sell")
        : (side === "BUY" ? "/api/orderExecution/buy" : "/api/sellstock/sell");

      const payload: any = {
        symbol,
        quantity: finalQty,
        ...(isLimit ? { order_type: "LIMIT", limit_price: unitPrice } : {}),
        sl_enabled: slEnabled,
        sl_price: slEnabled ? triggerPrice : 0,
        ...(trailing ? { trailing: { unit: slType === "PRICE" ? "INR" : "PERCENT", value: Number(slValue) } } : {}),
        product_type: mode,
        idempotency_key: idempotencyKey,
      };
      if (isSimulation) {
        payload.simulated_price = price;
        payload.simulated_time = simulatedTime;
        payload.replay_session_id = replaySessionId;
      }

      const res = await fetch(`${HOST_ADDR}${endpoint}`, {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify(payload),
      });

      const data = await res.json();
      // Preserve the key on network and server errors so a retry is safe.
      clearPendingKey = res.status < 500;

      if (!res.ok) throw new Error(data.error || "Order failed");
      console.log("Order placed:", data);

      const backendStatus = String(data.status || "PENDING").toUpperCase();
      if (backendStatus === "EXECUTED" || backendStatus === "PENDING") {
        setOrderFeedback({ type: "success", text: trailing && data.sl_price ? `Trailing stop placed at ₹${Number(data.sl_price).toFixed(2)} · Manage in Orders` : isLimit ? `Limit order placed at ₹${unitPrice.toFixed(2)} · Manage in Orders` : "Order placed" });
      } else {
        setOrderFeedback({ type: "error", text: `Order ${backendStatus}` });
      }

      if (isSimulation && backendStatus === "EXECUTED") {
        window.dispatchEvent(
          new CustomEvent("STOCKIFY_ORDER_EXECUTED", {
            detail: {
              side,
              symbol,
              stockName: companyName || symbol,
              quantity: finalQty,
              price,
              orderType: "Market",
              orderId: data.orderId,
            },
          })
        );
      }
      setQty("");
    } catch (err: any) {
      console.error("Failed to place order", err);
      const msg = err?.message || "Failed to place order";
      setOrderFeedback({ type: "error", text: msg });
      if (!inSheet) alert(msg);
    } finally {
      if (clearPendingKey) {
        pendingKeyRef.current = null;
      }
      inFlightRef.current = false;
      setLoading(false);
      onBusyChange?.(false);
      rerefresh();
      setTimeout(rerefresh, 600);
      setTimeout(rerefresh, 1800);
    }
  }

  async function placeOrder() {
    await submitManualOrder("BUY");
  }

  async function sellShares() {
    await submitManualOrder("SELL");
  }

  useEffect(() => {
    if (!user || typeof user.getIdToken !== "function") return;
    let mounted = true;
    const fetchToken = async () => {
      try {
        const jwt = await user.getIdToken();
        if (mounted) setToken(jwt);
      } catch (err) {
        console.error("Failed to fetch token", err);
      }
    };
    fetchToken();
    return () => { mounted = false; };
  }, [user]);

  useEffect(() => {
    if (!trades || availableQty <= 0) return;
    let remainingQty = availableQty;
    let invested = 0;
    let pnl = 0;
    const buys = trades
      .filter((t) => t.side === "BUY")
      .sort(
        (a, b) =>
          new Date(b.createdAtIST).getTime() -
          new Date(a.createdAtIST).getTime()
      );
    for (const lot of buys) {
      if (remainingQty <= 0) break;
      const q = Math.min(lot.quantity, remainingQty);
      invested += q * lot.pricePerShare;
      pnl += q * (price - lot.pricePerShare);
      remainingQty -= q;
    }
    setStockChange(pnl);
    setStockChangePercent(invested > 0 ? (pnl / invested) * 100 : 0);
  }, [trades, price, availableQty]);

  useEffect(() => {
    if (!token) return;

    // If simulation mode is active but session not yet created, show sim starting balance
    if (isSimulation && !replaySessionId) {
      setBalance({ cash: 100000, blocked: 0 });
      return;
    }

    let mounted = true;
    const fetchBalance = async () => {
      try {
        const url = isSimulation
          ? `/api/simulation/balance?session_id=${replaySessionId}`
          : "/api/getBalance/getBalance";
        const res = await fetch(`${HOST_ADDR}${url}`, {
          method: "GET",
          credentials: "include",
        });
        if (!res.ok) throw new Error("Failed to fetch balance");
        const data = await res.json();
        if (mounted) setBalance(data);
      } catch (err) {
        console.error(err);
      }
    };
    fetchBalance();
    return () => { mounted = false; };
  }, [token, refresh, isSimulation, replaySessionId]);

  const handleSimReset = async () => {
    try {
      const res = await fetch(`${HOST_ADDR}/api/simulation/reset-wallet`, {
        method: "POST",
        credentials: "include",
      });
      if (res.ok) rerefresh();
    } catch(err) {
      console.error(err);
    }
  };

  let warning = inSheet ? "Market prices can change before execution." : "Market order might be subject to price fluctuation";
  if (trailing) warning = "The stop rises with new highs and never moves down. Fill price may vary.";
  if (isLimit) {
    const duration = mode === "Delivery" ? "Until filled or cancelled" : "Weekdays until 15:15 IST";
    warning = `${tab === "BUY" ? "Buy at or below" : "Sell at or above"} ₹${unitPrice.toFixed(2)} · ${duration}`;
  }
  if (invalidLimit) {
    warning = supportsLimit ? "Enter a positive limit price with up to two decimals" : "Select Market for this instrument";
  } else if (tab === "SELL" && qtyNum > currentAvailable) {
    warning = `You don't have enough ${mode} shares to sell`;
  } else if (tab === "BUY" && balance && approxReq > balance.cash) {
    warning = "Insufficient balance";
  } else if (invalidTrigger) {
    warning = slType === "PERCENT" && !price ? "Waiting for a market price" : "Enter a valid stop trigger";
  } else if (slEnabled && price > 0 && (tab === "BUY" ? triggerPrice <= price : triggerPrice >= price)) {
    warning = "This stop may trigger immediately.";
  }
  const estimatedValue = !invalidLimit && unitPrice > 0
    ? "₹" + approxReq.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : "—";

  /* ─── NOT LOGGED IN ─── */
  if (!user) {
    return (
      <div className="login-cta">
        <div className="cta-illustration">
          <img src={imageinvest} alt="Invest illustration" />
        </div>
        <h2 className="cta-title">Want to invest in this stock?</h2>
        <p className="cta-subtitle">
          Open a free Demat account in minutes to start investing in stocks.
        </p>
        <button className="cta-button buy-mode" onClick={onLoginClick}>
          Buy now
        </button>
      </div>
    );
  }

  /* ─── ADD MONEY FLOW ─── */
  if (showAddMoney) {
    return (
      <AddMoneyCard
        initialAmount={approxReq - (balance?.cash ?? 0)}
        onPaymentSuccess={() => {
          setShowAddMoney(false);
          rerefresh();
        }}
      />
    );
  }

  const isBuy = tab === "BUY";

  return (
    <div className="order-panel">
      {isSimulation && (
        <div style={{ backgroundColor: '#f59e0b', color: 'white', padding: '6px 12px', fontSize: '0.85rem', fontWeight: 'bold', borderRadius: '4px', textAlign: 'center', marginBottom: '12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span>SIMULATION MODE</span>
          <button onClick={handleSimReset} title="Reset simulation wallet" style={{background: 'none', border: 'none', color: 'white', cursor: 'pointer', fontSize: '1.2rem', padding: 0}}>↻</button>
        </div>
      )}

      {/* ── HEADER ── */}
      {inSheet ? (
        <div className="sheet-quote">
          <span>{companyName || symbol}</span>
          <strong>{price > 0 ? "₹" + price.toLocaleString("en-IN", {minimumFractionDigits: 2, maximumFractionDigits: 2}) : "—"}</strong>
          <small>{fullExchangeName} · {availableQty} held</small>
          <small className={changePercent >= 0 ? "pos" : "neg"}>{changePercent > 0 ? "+" : ""}{changePercent.toFixed(2)}%</small>
        </div>
      ) : <div className="op-header">
        <h2>{companyName}</h2>
        <p>
          {fullExchangeName} : ₹{price.toFixed(2)}{" "}
          <span className={changePercent >= 0 ? "pos" : "neg"}>
            ({changePercent.toFixed(2)}%)
          </span>

          {availableQty > 0 && (
            <>
              <br />
              <div className="holding-info-container">
                <div className="holding-row primary">
                  <span className="label">Total Holdings</span>
                  <span className="val">{availableQty}</span>
                </div>
                <div className="holding-grid">
                  <div className="holding-sub">
                    <span className="label">Intraday</span>
                    <span className="val">{intradayQty}</span>
                  </div>
                  <div className="holding-sub">
                    <span className="label">Delivery</span>
                    <span className="val">{deliveryQty}</span>
                  </div>
                </div>
              </div>

              {/* Live P&L */}
              <p
                className={`stock-caption ${
                  StockChange >= 0 ? "pos" : "neg"
                }`}
                style={{ marginTop: 4 }}
              >
                {StockChange >= 0 ? "You're up by " : "You're down by "}
                <strong>
                  ₹
                  {Math.abs(StockChange).toLocaleString("en-IN", {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}
                </strong>{" "}
                ({StockChangePercent >= 0 ? "+" : "-"}
                {Math.abs(StockChangePercent).toLocaleString("en-IN", {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}
                %)
              </p>
            </>
          )}
        </p>
      </div>}

      {/* ── BUY / SELL TABS ── */}
      <div className="border-tabs">
        <div className="op-tabs">
          <button
            className={isBuy ? "active buy" : ""}
            disabled={loading}
            onClick={() => { setOrderFeedback(null); setTrailMode(false); setTab("BUY"); onBuySellChange?.("BUY"); }}
          >
            BUY
          </button>
          <button
            className={!isBuy ? "active sell" : ""}
            disabled={loading}
            onClick={() => { setOrderFeedback(null); setTab("SELL"); onBuySellChange?.("SELL"); }}
          >
            SELL
          </button>
        </div>
      </div>

      {/* ── PRODUCT & ORDER TYPES (Consolidated Row) ── */}
      <div className="op-options mixed">
        <div className="op-group">
          <button
            className={mode === "Delivery" ? "selected" : ""}
            onClick={() => { setMode("Delivery"); onModeChange?.("Delivery"); }}
          >
            Delivery
          </button>
          <button
            className={mode === "Intraday" ? "selected" : ""}
            onClick={() => { setMode("Intraday"); onModeChange?.("Intraday"); }}
          >
            Intraday
          </button>
        </div>

        <div className="op-group" role="group" aria-label="Order type">
          {(["Market", "Limit", "Stop"] as const).map((type) => {
            if (type === "Limit" && !supportsLimit) return null;
            const selected = slEnabled ? type === "Stop" : type === orderType;
            return (
              <button key={type} className={selected ? "selected" : ""} aria-pressed={selected}
                aria-label={type === "Stop" ? "Stop loss" : type}
                onClick={() => {
                  setOrderFeedback(null);
                  setTrailMode(false);
                  setSlEnabled(type === "Stop");
                  setOrderType(type === "Limit" ? "Limit" : "Market");
                  if (type === "Limit" && !limitPrice && price > 0) setLimitPrice(price.toFixed(2));
                }}>
                {type === "Stop" ? "SL" : type}
              </button>
            );
          })}
        </div>
      </div>

      {/* ── QTY — stepper ── */}
      <div className="op-field">
        <div className="type">
          <div className="Qty">{inSheet ? "Quantity" : "Qty"}</div>
          <div className="Stype">{inSheet ? (slEnabled ? "Stop loss" : orderType) : fullExchangeName}</div>
        </div>
        <div className="input-wrapper" style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <button
            className="stepper-btn left"
            aria-label="Decrease quantity"
            onClick={() => {
              const n = Math.max(0, qtyNum - 1);
              setQty(n > 0 ? String(n) : "");
              onQtyChange?.(n);
            }}
          >−</button>
          <input
            type="number"
            aria-label="Quantity"
            value={qty}
            inputMode="numeric"
            className="qty-input"
            placeholder="0"
            style={{ borderRadius: 0, textAlign: "center", width: "100%" }}
            onChange={(e) => {
              const val = e.target.value;
              if (val === "") { setQty(""); onQtyChange?.(0); return; }
              if (Number(val) < 0) return;
              setQty(val);
              onQtyChange?.(Number(val));
            }}
          />
          <button
            className="stepper-btn right"
            aria-label="Increase quantity"
            onClick={() => {
              const n = qtyNum + 1;
              setQty(String(n));
              onQtyChange?.(n);
            }}
          >+</button>
        </div>
      </div>

      {/* ── PRICE field ── */}
      {(!inSheet || isLimit) && <div className="op-field">
        <div className="type">
          <div className="Qty">Price</div>
          <div className="Stype">{orderType}</div>
        </div>
        <div className="input-wrapper" style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          {orderType === "Market" ? (
            <button className="market-btn" style={{ flex: 1 }}>
              At market · ₹{price.toFixed(2)}
            </button>
          ) : (
            <>
              <button
                aria-label="Decrease limit price"
                className="stepper-btn left"
                onClick={() => {
                  const n = Math.max(0, Number(limitPrice || price) - 0.05);
                  setLimitPrice(n.toFixed(2));
                }}
              >−</button>
              <input
                type="number"
                aria-label="Limit price"
                inputMode="decimal"
                min="0.01"
                step="0.01"
                aria-invalid={invalidLimit}
                value={limitPrice}
                placeholder={price.toFixed(2)}
                className="qty-input"
                style={{ borderRadius: 0, textAlign: "center", width: "100%" }}
                onChange={(e) => {
                  if (Number(e.target.value) < 0) return;
                  setLimitPrice(e.target.value);
                }}
              />
              <button
                aria-label="Increase limit price"
                className="stepper-btn right"
                onClick={() => {
                  const n = Number(limitPrice || price) + 0.05;
                  setLimitPrice(n.toFixed(2));
                }}
              >+</button>
            </>
          )}
        </div>
      </div>}

      {/* ── STOPLOSS INPUT ── */}
      {slEnabled && (
        <>
          {!isBuy && supportsLimit && <div className="op-group" style={{alignSelf:"center", margin:"8px auto 0", width:"fit-content"}} role="group" aria-label="Stop loss type">
            {["Fixed", "Trailing"].map((label, i) => (
              <button key={label} type="button" aria-pressed={trailing === !!i}
                className={trailing === !!i ? "selected" : ""}
                onClick={() => { setTrailMode(!!i); setSlValue(""); }}>{label}</button>
            ))}
          </div>}
          <div className="op-field sl-field">
          <div className="type">
            <div className="Qty">{trailing ? "Trail distance" : "SL Trigger"}</div>
            <button type="button" aria-label="Switch trigger units"
              className="sl-toggle"
              onClick={() => setSlType(slType === "PRICE" ? "PERCENT" : "PRICE")}
            >
              {slType === "PRICE" ? (trailing ? "₹" : "Price") : "%"} ⇋
            </button>
          </div>
          <div className="input-wrapper">
            <input
              type="number"
              value={slValue}
              inputMode="decimal"
              aria-label={trailing ? "Trail distance" : slType === "PRICE" ? "Trigger price" : "Trigger percentage"}
              placeholder={trailing ? "Distance" : slType === "PRICE" ? "Trigger Price" : "Percentage %"}
              className="qty-input"
              onChange={(e) => {
                if (Number(e.target.value) < 0) return;
                setSlValue(e.target.value);
              }}
            />
            {!invalidTrigger && (
              <div className="sl-hint">
                {trailing ? "Initial stop" : isBuy ? "Buy at or above" : "Sell at or below"} ₹{triggerPrice.toFixed(2)}
              </div>
            )}
          </div>
          </div>
        </>
      )}

      {/* ── FOOTER ── */}
      <div className="footer">
        <div className="op-warning">{warning}</div>

        <div className="line" />

        <div className="op-footer">
          <div className="money">
            {isBuy ? (
              <>
                <div className="money-row">
                  <span className="money-label">Balance</span>
                  <span className="money-val">{balance ? "₹" + balance.cash.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "—"}</span>
                </div>
                <div className="money-row">
                  <span className="money-label">{isLimit ? "Maximum cost" : "Estimated cost"}</span>
                  <span className="money-val req">{estimatedValue}</span>
                </div>
              </>
            ) : (
              <>
                <div className="money-row">
                  <span className="money-label">Available ({mode})</span>
                  <span className="money-val">{currentAvailable} shares</span>
                </div>
                <div className="money-row">
                  <span className="money-label">{isLimit ? "Minimum value" : "Estimated value"}</span>
                  <span className="money-val sell">{estimatedValue}</span>
                </div>
              </>
            )}
          </div>

          <div className="order-submit">
          {orderFeedback && (
            <div
              role="status"
              style={{
                fontSize: "12px",
                fontWeight: 600,
                padding: "7px 10px",
                borderRadius: "8px",
                marginBottom: "8px",
                background:
                  orderFeedback.type === "success"
                    ? "rgba(16, 185, 129, 0.12)"
                    : orderFeedback.type === "pending"
                      ? "rgba(245, 158, 11, 0.12)"
                      : "rgba(239, 68, 68, 0.12)",
                color:
                  orderFeedback.type === "success"
                    ? "var(--pb-positive, #059669)"
                    : orderFeedback.type === "pending"
                      ? "var(--pb-amber, #d97706)"
                      : "var(--pb-negative, #dc2626)",
              }}
            >
              {orderFeedback.text}
            </div>
          )}

          <button
            className={`cta-button ${isBuy ? 'buy-mode' : 'sell-mode'}`}
            disabled={
              loading ||
              invalidLimit || invalidTrigger || !Number.isSafeInteger(qtyNum) ||
              (inSheet && (!token || (isBuy && !balance))) ||
              Number(qty) <= 0 ||
              (tab === "SELL" && Number(qty) > currentAvailable)
            }
            onClick={async () => {
              if (loading) return;
              if (isBuy) {
                if (approxReq > (balance?.cash ?? 0)) {
                  setShowAddMoney(true);
                  return;
                }
                await placeOrder();
              }
              if (!isBuy) {
                if (Number(qty) > availableQty) return;
                await sellShares();
              }
              onSubmit?.({ type: tab, mode, qty: Number(qty) });
            }}
          >
            {loading ? (
              <span className="btn-loader" />
            ) : isBuy ? (
              balance && approxReq > balance.cash
                ? "Add Money"
                : `Buy${qtyNum > 0 ? ` ${qtyNum}` : ""}`
            ) : (
              `Sell${qtyNum > 0 ? ` ${qtyNum}` : ""}`
            )}
          </button>
          </div>
        </div>
      </div>
    </div>
  );
}
