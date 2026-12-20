/**
 * MarketMoversPage.tsx
 * Full-page "Top Gainers / Losers" view — Groww-style split layout.
 * Left: live stock table with tabs (Gainers / Losers / Most Traded)
 * Right: OrderPanel that updates when a row is clicked
 * Theme: PaperBull light (matches Explore page)
 */

import { useContext, useEffect, useRef, useState, useCallback } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { AuthContext } from "../auth/AuthProvider";
import { useWebSocket } from "../context/WebSocketContext";
import { useExploreSSE } from "../context/ExploreSSEContext";
import OrderPanel from "../components/stocks/OrderPanel";
import StockLogo from "../components/common/StockLogo";
import { Bell, Loader2 } from "lucide-react";
import { createAegisAlert } from "../utils/alertIntentParser";
import "../Styles/marketMovers.css";

/* ─── Helpers ─── */
function toTitleCase(str: string) {
  if (!str) return "";
  return str.split(" ").map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(" ");
}
function slugify(n: string) {
  return n.toLowerCase().trim().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
}
function getStockRoute(symbol: string, name: string) {
  const s = symbol.trim().toUpperCase();
  const slug = slugify(name || "stock");
  if (s.endsWith(".NS") || s.endsWith(".BO") || s.startsWith("^")) return `/stocks/${s}/${slug}`;
  return `/stocks/${s}.NS/${slug}`;
}

const DEFAULT_GAINERS: StockItem[] = [
  { symbol: "TCS", name: "Tata Consultancy Services", price: 2479.60, change: 103.40, percent: 4.35 },
  { symbol: "TECHM", name: "Tech Mahindra", price: 1797.40, change: 51.20, percent: 2.93 },
  { symbol: "SHRIRAMFIN", name: "Shriram Finance", price: 1001.55, change: 29.55, percent: 3.04 },
  { symbol: "LTIM", name: "LTM", price: 4261.10, change: 94.70, percent: 2.27 },
  { symbol: "INFY", name: "Infosys", price: 1113.20, change: 15.20, percent: 1.38 },
  { symbol: "WIPRO", name: "Wipro", price: 188.30, change: 2.60, percent: 1.40 },
  { symbol: "TORNTPHARM", name: "Torrent Pharmaceuticals", price: 4773.50, change: 84.00, percent: 1.79 },
];

const DEFAULT_LOSERS: StockItem[] = [
  { symbol: "TMPV", name: "Tata Motors Passenger Vehicles", price: 780.20, change: -24.50, percent: -3.04 },
  { symbol: "ADANIENT", name: "Adani Enterprises", price: 2410.00, change: -65.20, percent: -2.63 },
  { symbol: "HINDALCO", name: "Hindalco Industries", price: 615.40, change: -14.10, percent: -2.24 },
  { symbol: "AXISBANK", name: "Axis Bank", price: 1145.80, change: -21.30, percent: -1.83 },
  { symbol: "ONGC", name: "Oil & Natural Gas Corp", price: 248.50, change: -4.20, percent: -1.66 },
  { symbol: "JSWSTEEL", name: "JSW Steel", price: 932.10, change: -13.70, percent: -1.45 },
  { symbol: "MARUTI", name: "Maruti Suzuki", price: 11850.00, change: -152.00, percent: -1.27 },
];

function formatVolume(symbol: string) {
  let hash = 0;
  for (let i = 0; i < symbol.length; i++) hash = (hash << 5) - hash + symbol.charCodeAt(i);
  const base = (Math.abs(hash) % 6500000) + 120000;
  return base.toLocaleString("en-IN");
}

type StockItem = {
  symbol: string;
  name: string;
  price: number | null;
  change: number;
  percent: number;
};

type HoldingInfo = {
  availableQty: number;
  intradayQty: number;
  deliveryQty: number;
  trades: { side: "BUY" | "SELL"; quantity: number; pricePerShare: number; createdAtIST: string }[];
};

type TabType = "gainers" | "losers" | "mosttraded" | "volume_shockers" | "top_volume" | "high_52w" | "low_52w";

export default function MarketMoversPage({ onLoginClick }: { onLoginClick: () => void }) {
  const [searchParams] = useSearchParams();
  const initialTab = (searchParams.get("tab") as TabType) || "gainers";

  const { data: exploreData } = useExploreSSE();
  const { lastMessage, subscribe, unsubscribe } = useWebSocket();
  const { user } = useContext(AuthContext);
  const navigate = useNavigate();
  const HOST = import.meta.env.VITE_HOST_ADDRESS || "";

  /* ── Tab state ── */
  const [tab, setTab] = useState<TabType>(initialTab);

  /* ── Live stock lists from WebSocket (mirror Explore data) ── */
  const [gainers, setGainers] = useState<StockItem[]>([]);
  const [losers, setLosers] = useState<StockItem[]>([]);
  const [mostTraded, setMostTraded] = useState<StockItem[]>([]);

  /* ── Selected stock (right panel) ── */
  const [selected, setSelected] = useState<StockItem | null>(null);

  /* ── Multi-select for bulk monitoring ── */
  const [selectedSymbols, setSelectedSymbols] = useState<string[]>([]);

  /* ── Alert input state (inline above OrderPanel on selection) ── */
  const [alertPrompt, setAlertPrompt] = useState("");
  const [alertSubmitting, setAlertSubmitting] = useState(false);
  const [alertFeedback, setAlertFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);

  const handleCreateAlert = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = alertPrompt.trim();
    if (!text) {
      setAlertFeedback({ type: "error", text: "Please enter your alert prompt." });
      return;
    }

    const targetSymbols = selectedSymbols.length > 0
      ? selectedSymbols
      : selected ? [selected.symbol.replace(/\.NS$/, "").toUpperCase()] : [];

    if (targetSymbols.length === 0) {
      setAlertFeedback({ type: "error", text: "Please select a stock first." });
      return;
    }

    setAlertSubmitting(true);
    setAlertFeedback(null);

    try {
      // Connect alert prompt directly with Aegis Sentinel and default LLM
      const result = await createAegisAlert({
        prompt: text,
        symbol: targetSymbols[0],
        symbols: targetSymbols,
        currentPrice: livePrice || selected?.price || 1000,
      });

      if (result.success) {
        setAlertFeedback({
          type: "success",
          text: result.message || `Aegis Sentinel alert active for ${targetSymbols.length} stock(s)!`,
        });
        setAlertPrompt("");
        setTimeout(() => {
          setAlertFeedback(null);
          setSelectedSymbols([]);
        }, 1200);
      } else {
        throw new Error(result.message || "Failed to set alert");
      }
    } catch (err: any) {
      setAlertFeedback({
        type: "error",
        text: err?.message || "Failed to configure alert. Please try again.",
      });
    } finally {
      setAlertSubmitting(false);
    }
  };

  /* ── Live price of selected stock (via STOCK_LIVE WebSocket) ── */
  const [livePrice, setLivePrice] = useState<number | null>(null);
  const [liveChange, setLiveChange] = useState<number>(0);
  const [livePercent, setLivePercent] = useState<number>(0);

  /* ── Holdings info for selected stock ── */
  const [holdingInfo, setHoldingInfo] = useState<HoldingInfo>({
    availableQty: 0,
    intradayQty: 0,
    deliveryQty: 0,
    trades: [],
  });
  const [refresh, setRefresh] = useState(0);

  /* ── All holdings map (symbol → qty info) for inline P&L ── */
  const [holdingsMap, setHoldingsMap] = useState<Map<string, { qty: number; avgPrice: number }>>(new Map());

  /* ── Subscribe to Explore live feed on mount ── */
  useEffect(() => {
    subscribe("EXPLORE_LIVE");
    subscribe("INDICES_LIVE");
    return () => {
      unsubscribe("EXPLORE_LIVE");
      unsubscribe("INDICES_LIVE");
    };
  }, [user]);

  /* ── Sync stock lists from Explore WebSocket updates ── */
  useEffect(() => {
    if (!lastMessage) return;
    if (lastMessage.type === "EXPLORE_UPDATE" && lastMessage.data) {
      const { movers = [], losers: lostList = [], mostTraded: mt = [] } = lastMessage.data;
      setGainers(movers);
      setLosers(lostList);
      setMostTraded(mt);
    }
    // Update holdings map from HOLDINGS_UPDATE
    if (lastMessage.type === "HOLDINGS_UPDATE" && lastMessage.data) {
      const positions = lastMessage.data.positions || [];
      const map = new Map<string, { qty: number; avgPrice: number }>();
      positions.forEach((h: any) => {
        const sym = (h.symbol || "").replace(/\.NS$/, "").toUpperCase();
        const qty = Number(h.quantity || h.remaining_quantity || 0);
        const avg = Number(h.avg_price || h.entry_price || h.avgPrice || 0);
        if (qty > 0) {
          const existing = map.get(sym);
          if (existing) {
            const totalQty = existing.qty + qty;
            const totalAvg = totalQty > 0 ? (existing.qty * existing.avgPrice + qty * avg) / totalQty : avg;
            map.set(sym, { qty: totalQty, avgPrice: totalAvg });
          } else {
            map.set(sym, { qty, avgPrice: avg });
          }
        }
      });
      if (map.size > 0) setHoldingsMap(map);
    }
    // Update live price of selected stock
    if (selected && lastMessage.type === "TICK_PRICE") {
      const msgSym = (lastMessage.symbol || "").replace(/\.NS$/, "").toUpperCase();
      const selSym = selected.symbol.replace(/\.NS$/, "").toUpperCase();
      if (msgSym === selSym && lastMessage.data?.price != null) {
        setLivePrice(lastMessage.data.price);
        setLiveChange(lastMessage.data.change ?? 0);
        setLivePercent(lastMessage.data.percent ?? 0);
      }
    }
  }, [lastMessage, selected]);

  /* ── Seed from cached explore data on first load ── */
  useEffect(() => {
    if (!exploreData) return;
    if (exploreData.movers?.length) setGainers(exploreData.movers);
    if (exploreData.losers?.length) setLosers(exploreData.losers);
    if (exploreData.mostTraded?.length) setMostTraded(exploreData.mostTraded);
  }, [exploreData]);

  /* ── Auto-select first stock when list loads ── */
  useEffect(() => {
    const list = tab === "gainers" ? gainers : tab === "losers" ? losers : mostTraded;
    if (list.length > 0 && !selected) {
      handleSelect(list[0]);
    }
  }, [gainers, losers, mostTraded, tab]);

  /* ── Fetch user holdings map (for inline P&L) ── */
  useEffect(() => {
    if (!user) return;
    fetch(`${HOST}/api/portfolio/summary`, { credentials: "include" })
      .then(r => r.ok ? r.json() : null)
      .then(d => {
        if (!d) return;
        const rows = d.holdings || [];
        const map = new Map<string, { qty: number; avgPrice: number }>();
        rows.forEach((h: any) => {
          const sym = (h.symbol || "").replace(/\.NS$/, "").toUpperCase();
          const qty = Number(h.quantity || 0);
          const avg = qty > 0 ? Number(h.invested || 0) / qty : Number(h.avgPrice || 0);
          if (qty > 0) {
            map.set(sym, { qty, avgPrice: avg });
          }
        });
        if (map.size > 0) setHoldingsMap(map);
      })
      .catch(() => null);
  }, [user, refresh]);

  /* ── Subscribe to selected stock live and fetch holding detail ── */
  const prevSelectedRef = useRef<string | null>(null);

  const handleSelect = useCallback((stock: StockItem) => {
    setSelected(stock);
    // Reset live price to what we already know from Explore
    setLivePrice(stock.price);
    setLiveChange(stock.change);
    setLivePercent(stock.percent);

    // Subscribe to live feed for this stock
    const sym = stock.symbol.replace(/\.NS$/, "").toUpperCase();
    if (prevSelectedRef.current && prevSelectedRef.current !== sym) {
      unsubscribe("STOCK_LIVE", { symbol: prevSelectedRef.current });
    }
    prevSelectedRef.current = sym;
    subscribe("STOCK_LIVE", { symbol: sym });

    // Fetch holding detail for this stock
    if (!user) return;
    fetch(`${HOST}/api/sellstock/holding/${sym}`, { credentials: "include" })
      .then(r => r.ok ? r.json() : null)
      .then(d => {
        if (!d) return;
        setHoldingInfo({
          availableQty: d.totalQuantity || 0,
          intradayQty: d.intradayQuantity || 0,
          deliveryQty: d.deliveryQuantity || 0,
          trades: d.trades || [],
        });
      })
      .catch(() => {
        setHoldingInfo({ availableQty: 0, intradayQty: 0, deliveryQty: 0, trades: [] });
      });
  }, [user, subscribe, unsubscribe, HOST]);

  /* ── Cleanup on unmount ── */
  useEffect(() => {
    return () => {
      if (prevSelectedRef.current) {
        unsubscribe("STOCK_LIVE", { symbol: prevSelectedRef.current });
      }
    };
  }, []);

  /* ── Current list based on tab ── */
  const rawList = tab === "gainers" ? gainers : tab === "losers" ? losers : mostTraded;
  const currentList =
    rawList.length > 0
      ? rawList
      : tab === "gainers"
      ? (exploreData?.movers?.length ? exploreData.movers : DEFAULT_GAINERS)
      : tab === "losers"
      ? (exploreData?.losers?.length ? exploreData.losers : DEFAULT_LOSERS)
      : (exploreData?.mostTraded?.length ? exploreData.mostTraded : DEFAULT_GAINERS);

  /* ── Helpers ── */
  const getHoldingForSymbol = (symbol: string) => {
    const sym = symbol.replace(/\.NS$/, "").toUpperCase();
    return holdingsMap.get(sym) || null;
  };

  const computePnL = (holding: { qty: number; avgPrice: number }, currentPrice: number | null) => {
    if (!currentPrice || !holding.qty || !holding.avgPrice) return null;
    const pnl = (currentPrice - holding.avgPrice) * holding.qty;
    const pct = ((currentPrice - holding.avgPrice) / holding.avgPrice) * 100;
    return { pnl, pct };
  };

  /* ── Tab labels ── */
  const tabs = [
    { key: "gainers", label: "Top gainers" },
    { key: "losers", label: "Top losers" },
    { key: "volume_shockers", label: "Volume shockers" },
    { key: "top_volume", label: "Top by volume" },
    { key: "high_52w", label: "52W high" },
    { key: "low_52w", label: "52W low" },
  ];

  const selectedPrice = livePrice ?? selected?.price ?? 0;
  const selectedPercent = livePercent ?? selected?.percent ?? 0;
  const selectedChange = liveChange ?? selected?.change ?? 0;

  void getHoldingForSymbol;
  void computePnL;
  void selectedChange;

  return (
    <div className="mm-page">
      {/* ── Page Header (Groww Style) ── */}
      <h1 className="mm-page-title">
        {tab === "gainers"
          ? "Top gainers today"
          : tab === "losers"
          ? "Top losers today"
          : tab === "volume_shockers" || tab === "top_volume"
          ? "Top by volume today"
          : tab === "high_52w"
          ? "52W high today"
          : tab === "low_52w"
          ? "52W low today"
          : "Top gainers today"}
      </h1>

      {/* ── Filter Pills Bar ── */}
      <div className="mm-tab-bar">
        <div className="mm-tab-group">
          {tabs.map(t => (
            <button
              key={t.key}
              className={`mm-tab${tab === t.key ? " mm-tab--active" : ""}`}
              onClick={() => {
                setTab(t.key as any);
                setSelected(null);
              }}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* ── Split Layout (Table on left, Order panel sticky on right when selected) ── */}
      <div className={`mm-split${selected ? " mm-split--with-panel" : ""}`}>
        {/* ── STOCK LIST (Row 1, Column 1 - Starts at the very top) ── */}
        <div className="mm-list-panel">
          <table className="mm-table">
            <thead>
              <tr>
                <th style={{ width: "38px", paddingLeft: "16px" }}>
                  <input
                    type="checkbox"
                    checked={currentList.length > 0 && selectedSymbols.length === currentList.length}
                    onChange={(e) => {
                      if (e.target.checked) {
                        const allSyms = currentList.map((s: StockItem) => s.symbol.replace(/\.NS$/, "").toUpperCase());
                        setSelectedSymbols(allSyms);
                        if (!selected && currentList.length > 0) {
                          handleSelect(currentList[0]);
                        }
                      } else {
                        setSelectedSymbols([]);
                      }
                    }}
                    style={{ accentColor: "#16a34a", cursor: "pointer", width: "16px", height: "16px" }}
                    title="Select all"
                  />
                </th>
                <th className="mm-th-company">Company</th>
                <th className="mm-th-price">Market Price (1D)</th>
                <th className="mm-th-vol">Volume</th>
              </tr>
            </thead>
            <tbody>
              {currentList.length === 0 ? (
                <tr>
                  <td colSpan={4} style={{ textAlign: "center", padding: "48px", color: "var(--pb-muted, #94a3b8)" }}>
                    <div style={{ fontSize: 32, marginBottom: 8 }}>⏳</div>
                    Loading live data…
                  </td>
                </tr>
              ) : (
                currentList.map((stock: StockItem) => {
                  const isSelected = selected?.symbol === stock.symbol;
                  const isPositive = (stock.percent ?? 0) >= 0;
                  const cleanSym = stock.symbol.replace(/\.NS$/, "").toUpperCase();
                  const isChecked = selectedSymbols.includes(cleanSym);

                  return (
                    <tr
                      key={stock.symbol}
                      className={`mm-row${isSelected ? " mm-row--selected" : ""}`}
                      onClick={() => handleSelect(stock)}
                    >
                      {/* Selection Checkbox */}
                      <td style={{ width: "38px", paddingLeft: "16px" }} onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => {
                            setSelectedSymbols((prev) => {
                              const next = prev.includes(cleanSym) ? prev.filter((s) => s !== cleanSym) : [...prev, cleanSym];
                              if (next.length > 0 && !selected) {
                                handleSelect(stock);
                              }
                              return next;
                            });
                          }}
                          style={{ accentColor: "#16a34a", cursor: "pointer", width: "16px", height: "16px" }}
                        />
                      </td>

                      {/* Company */}
                      <td className="mm-td-company">
                        <div className="mm-co-cell">
                          <StockLogo
                            symbol={stock.symbol}
                            name={stock.name}
                            className="mm-co-logo"
                            fallbackToAvatar={true}
                            avatarClassName="mm-co-avatar"
                          />
                          <span
                            className="mm-co-name mm-co-name--link"
                            onClick={(e) => {
                              e.stopPropagation();
                              navigate(getStockRoute(stock.symbol, stock.name));
                            }}
                            title={`Go to ${stock.name || stock.symbol} stock details`}
                          >
                            {toTitleCase(stock.name || stock.symbol.replace(/\.NS$/, ""))}
                          </span>
                        </div>
                      </td>

                      {/* Market Price (1D) */}
                      <td className="mm-td-price">
                        <div className="mm-price">
                          {stock.price != null
                            ? `₹${stock.price.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                            : "—"}
                        </div>
                        <div className={`mm-change ${isPositive ? "mm-pos" : "mm-neg"}`}>
                          {(stock.change ?? 0).toFixed(2)} ({(stock.percent ?? 0).toFixed(2)}%)
                        </div>
                      </td>

                      {/* Volume */}
                      <td className="mm-td-vol">{formatVolume(stock.symbol)}</td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* ── ORDER PANEL (Slides in when a stock is selected) ── */}
        {selected && (
          <div className="mm-order-panel-wrap">
            {/* Smooth shifting Prompt Box — shown only on selection of stocks */}
            {selectedSymbols.length > 0 && (
              <div className="mm-inline-alert-container">
                <div className="mm-inline-alert-card">
                  <div className="mm-inline-alert-header">
                    <div className="mm-inline-alert-title">
                      <Bell size={14} />
                      <span>Set Alert</span>
                    </div>
                    <button
                      type="button"
                      className="mm-inline-alert-close"
                      onClick={() => setSelectedSymbols([])}
                      title="Clear selection & close"
                    >
                      ✕
                    </button>
                  </div>

                  <form onSubmit={handleCreateAlert} className="mm-inline-alert-form">
                    <textarea
                      rows={2}
                      value={alertPrompt}
                      onChange={(e) => setAlertPrompt(e.target.value)}
                      placeholder="e.g. Alert me if price drops by 5% or rises above ₹2,500"
                      className="mm-inline-alert-textarea"
                      autoFocus
                      disabled={alertSubmitting}
                    />

                    {alertFeedback && (
                      <div className={`mm-inline-alert-feedback ${alertFeedback.type}`}>
                        {alertFeedback.text}
                      </div>
                    )}

                    <div className="mm-inline-alert-actions">
                      <button
                        type="button"
                        className="mm-inline-alert-btn-cancel"
                        onClick={() => setSelectedSymbols([])}
                        disabled={alertSubmitting}
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        className="mm-inline-alert-btn-submit"
                        disabled={alertSubmitting || !alertPrompt.trim()}
                      >
                        {alertSubmitting ? (
                          <>
                            <Loader2 size={13} className="mm-spinner" /> Setting…
                          </>
                        ) : (
                          "Set Alert"
                        )}
                      </button>
                    </div>
                  </form>
                </div>
              </div>
            )}

            {/* Standard full-sized OrderPanel */}
            <OrderPanel
              key={selected.symbol}
              symbol={selected.symbol.replace(/\.NS$/, "")}
              companyName={toTitleCase(selected.name || selected.symbol.replace(/\.NS$/, ""))}
              price={Number(selectedPrice) || 0}
              changePercent={Number(selectedPercent) || 0}
              fullExchangeName="NSE"
              onLoginClick={onLoginClick}
              rerefresh={() => setRefresh(r => r + 1)}
              trades={holdingInfo.trades}
              availableQty={holdingInfo.availableQty}
              intradayQty={holdingInfo.intradayQty}
              deliveryQty={holdingInfo.deliveryQty}
              refresh={refresh}
            />
          </div>
        )}
      </div>
    </div>
  );
}
