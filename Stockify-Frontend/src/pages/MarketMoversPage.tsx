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
import QuickWatchModal from "../components/stocks/QuickWatchModal";
import BulkWatchModal from "../components/stocks/BulkWatchModal";
import { ShieldCheck } from "lucide-react";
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

function MiniSparkline({ isPositive, symbol }: { isPositive: boolean; symbol: string }) {
  let hash = 0;
  for (let i = 0; i < symbol.length; i++) hash = (hash << 5) - hash + symbol.charCodeAt(i);
  const h = Math.abs(hash);
  const color = isPositive ? "#00d09c" : "#eb5b59";

  const d = isPositive
    ? `M 4 ${14 - (h % 3)} Q 18 ${16 - (h % 2)}, 30 ${10 - (h % 3)} T 48 ${8 - (h % 2)} T 66 ${4 + (h % 2)}`
    : `M 4 ${4 + (h % 3)} Q 18 ${6 + (h % 2)}, 30 ${10 + (h % 3)} T 48 ${12 + (h % 2)} T 66 ${14 - (h % 2)}`;

  return (
    <div className="mm-sparkline-container">
      <svg width="70" height="18" viewBox="0 0 70 18" fill="none" className="mm-sparkline-svg">
        <path d={d} stroke={color} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <div className="mm-sparkline-baseline" />
    </div>
  );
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
  const [watchModalStock, setWatchModalStock] = useState<StockItem | null>(null);

  /* ── Multi-select for bulk monitoring ── */
  const [selectedSymbols, setSelectedSymbols] = useState<string[]>([]);
  const [showBulkModal, setShowBulkModal] = useState(false);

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
      ? (exploreData?.losers?.length ? exploreData.losers : [])
      : (exploreData?.mostTraded?.length ? exploreData.mostTraded : []);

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
        <div className="mm-universe-pill">
          <span>NIFTY 100</span>
          <span className="mm-pill-chevron">∨</span>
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
                        setSelectedSymbols(currentList.map((s: StockItem) => s.symbol.replace(/\.NS$/, "").toUpperCase()));
                      } else {
                        setSelectedSymbols([]);
                      }
                    }}
                    style={{ accentColor: "#16a34a", cursor: "pointer", width: "16px", height: "16px" }}
                    title="Select all"
                  />
                </th>
                <th className="mm-th-company">Company</th>
                <th className="mm-th-trend"></th>
                <th className="mm-th-price">Market Price (1D)</th>
                <th className="mm-th-vol">Volume</th>
              </tr>
            </thead>
            <tbody>
              {currentList.length === 0 ? (
                <tr>
                  <td colSpan={5} style={{ textAlign: "center", padding: "48px", color: "#94a3b8" }}>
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
                            setSelectedSymbols((prev) =>
                              prev.includes(cleanSym) ? prev.filter((s) => s !== cleanSym) : [...prev, cleanSym]
                            );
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
                          <span className="mm-co-name">
                            {toTitleCase(stock.name || stock.symbol.replace(/\.NS$/, ""))}
                          </span>
                        </div>
                      </td>

                      {/* Mini Trend */}
                      <td className="mm-td-trend">
                        <MiniSparkline isPositive={isPositive} symbol={stock.symbol} />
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
            <div className="mm-order-container">
              {/* Compact quick bar above OrderPanel */}
              <div className="mm-panel-quick-bar">
                <div className="mm-panel-stock-identity">
                  <StockLogo
                    symbol={selected.symbol}
                    name={selected.name}
                    className="mm-panel-logo"
                    fallbackToAvatar={true}
                    avatarClassName="mm-panel-avatar"
                  />
                  <div className="mm-panel-stock-meta">
                    <span className="mm-panel-sym">{selected.symbol.replace(/\.NS$/, "")}</span>
                    <span className="mm-panel-exch">NSE</span>
                  </div>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                  <button
                    className="mm-panel-watch-btn"
                    onClick={() => setWatchModalStock(selected)}
                    title="Set smart price alert & monitor stock"
                  >
                    🔔 Watch
                  </button>
                  <button
                    className="mm-panel-chart-btn"
                    onClick={() => navigate(getStockRoute(selected.symbol, selected.name))}
                    title="Open full interactive chart"
                  >
                    Full Chart ↗
                  </button>
                  <button
                    className="mm-panel-close-btn"
                    onClick={() => setSelected(null)}
                    title="Close order panel"
                  >
                    ✕
                  </button>
                </div>
              </div>

              {/* The reused OrderPanel component */}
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
          </div>
        )}
      </div>

      {/* ── Multi-Select Floating Action Bar ── */}
      {selectedSymbols.length > 0 && (
        <div className="pb-multiselect-bar">
          <span style={{ fontWeight: 700, fontSize: "0.92rem", display: "flex", alignItems: "center", gap: "6px" }}>
            <span
              style={{
                background: "#16a34a",
                borderRadius: "50%",
                width: "20px",
                height: "20px",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                fontSize: "0.75rem",
              }}
            >
              {selectedSymbols.length}
            </span>
            selected
          </span>

          <button
            type="button"
            onClick={() => setShowBulkModal(true)}
            style={{
              background: "#16a34a",
              color: "#ffffff",
              border: "none",
              borderRadius: "100px",
              padding: "7px 18px",
              fontWeight: 800,
              fontSize: "0.86rem",
              cursor: "pointer",
              display: "flex",
              alignItems: "center",
              gap: "7px",
              boxShadow: "0 4px 12px rgba(22, 163, 74, 0.3)",
            }}
          >
            <ShieldCheck size={16} /> Set Alert
          </button>

          <button
            type="button"
            onClick={() => setSelectedSymbols([])}
            style={{
              background: "transparent",
              color: "#94a3b8",
              border: "none",
              fontSize: "0.85rem",
              cursor: "pointer",
              fontWeight: 600,
            }}
          >
            ✕ Clear
          </button>
        </div>
      )}

      {/* Bulk Monitoring Modal */}
      <BulkWatchModal
        isOpen={showBulkModal}
        initialSymbols={selectedSymbols}
        onClose={() => {
          setShowBulkModal(false);
          setSelectedSymbols([]);
        }}
      />

      {watchModalStock && (
        <QuickWatchModal
          isOpen={Boolean(watchModalStock)}
          onClose={() => setWatchModalStock(null)}
          symbol={watchModalStock.symbol}
          companyName={watchModalStock.name || watchModalStock.symbol}
          price={livePrice ?? watchModalStock.price}
          change={liveChange ?? watchModalStock.change}
          percent={livePercent ?? watchModalStock.percent}
        />
      )}
    </div>
  );
}
