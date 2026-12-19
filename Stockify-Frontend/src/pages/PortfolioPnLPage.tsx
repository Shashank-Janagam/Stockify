import { useEffect, useState, useMemo, useContext, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, Briefcase } from "lucide-react";
import { StockChartIndia, GraphSkeleton } from "../components/charts/StocksChartIndia";
import TimeframeBar from "../components/charts/TimeframeBar";
import StockLogo from "../components/common/StockLogo";
import BullPulseLogo from "../components/common/BullPulseLogo";
import { useExploreSSE } from "../context/ExploreSSEContext";
import { useWebSocket } from "../context/WebSocketContext";
import { AuthContext } from "../auth/AuthProvider";
import "../Styles/stock.css";
import "../Styles/ConstituentsContainer.css";

interface HoldingItem {
  symbol: string;
  name: string;
  quantity: number;
  avgPrice: number;
  currentPrice: number;
  dayChangePercent: number;
  invested: number;
  current: number;
  pnl: number;
  pnlPercent: number;
  dayReturns: number;
}

function appendOrUpdateLivePnlPoint(
  prev: { x: number; y: number }[],
  dayReturns: number
): { x: number; y: number }[] {
  const nowIstMs = Date.now() + 5.5 * 3600 * 1000;
  if (!prev || prev.length === 0) {
    return [{ x: nowIstMs, y: dayReturns }];
  }
  const updated = [...prev];
  const last = updated[updated.length - 1];
  // Do not append today's timestamp onto a previous trading day's curve
  if (Math.floor(last.x / 86_400_000) !== Math.floor(nowIstMs / 86_400_000)) {
    return prev;
  }
  if (nowIstMs - last.x >= 60_000) {
    updated.push({ x: nowIstMs, y: dayReturns });
  } else {
    updated[updated.length - 1] = { x: nowIstMs, y: dayReturns };
  }
  return updated;
}

function slugify(name: string) {
  return (name || "")
    .toLowerCase()
    .trim()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
}

const timeframeToDays: Record<string, number | "ALL"> = {
  "1D": 1,
  "1W": 7,
  "1M": 30,
  "3M": 90,
  "6M": 180,
  "1Y": 365,
  "3Y": 1095,
  "5Y": 1825,
  "All": "ALL",
};

const fmt = (n: number) =>
  `₹${Math.abs(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export default function PortfolioPnLPage() {
  const navigate = useNavigate();
  const { user } = useContext(AuthContext);
  const { holdingsSummary } = useExploreSSE();
  const { lastMessage } = useWebSocket();
  const HOST = import.meta.env.VITE_HOST_ADDRESS || "";

  const [timeframe, setTimeframe] = useState("1D");
  const [loading, setLoading] = useState(true);
  const [lineData, setLineData] = useState<{ x: number; y: number }[]>([]);
  const [holdings, setHoldings] = useState<HoldingItem[]>([]);
  const [holdingsLoading, setHoldingsLoading] = useState(true);
  const [filterText, setFilterText] = useState("");
  const [initialStats, setInitialStats] = useState({ pnl: 0, pct: 0 });
  const latestDayReturnsRef = useRef<number | null>(null);
  latestDayReturnsRef.current = holdingsSummary?.dayReturns ?? null;

  // 1. Fetch continuous P&L history for the selected timeframe
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    setLoading(true);
    const days = timeframeToDays[timeframe] ?? 1;
    fetch(`${HOST}/api/portfolio/pnl-history?days=${days}`, { credentials: "include" })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((d) => {
        if (cancelled) return;
        const pts = Array.isArray(d?.points) ? d.points : [];
        const istShift = timeframe === "1D" ? 5.5 * 3600 * 1000 : 0;
        const shifted = pts.map((p: { t: number; v: number }) => ({
          x: p.t * 1000 + istShift,
          y: p.v,
        }));
        const livePnl = latestDayReturnsRef.current;
        setLineData(
          timeframe === "1D" && livePnl != null
            ? appendOrUpdateLivePnlPoint(shifted, livePnl)
            : shifted
        );
        setInitialStats({
          pnl: Number(d?.currentPnl ?? 0),
          pct: Number(d?.currentPnlPercent ?? 0),
        });
      })
      .catch(() => {
        if (!cancelled) setLineData([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [HOST, user, timeframe]);

  // 2. Fetch current holdings & keep them live via HOLDINGS_UPDATE
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    setHoldingsLoading(true);
    fetch(`${HOST}/api/holdings`, { credentials: "include" })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((d) => {
        if (cancelled) return;
        const list = Array.isArray(d?.holdings) ? d.holdings : Array.isArray(d) ? d : [];
        if (list.length > 0) setHoldings(list);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setHoldingsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [HOST, user]);

  useEffect(() => {
    if (lastMessage?.type === "HOLDINGS_UPDATE" && Array.isArray(lastMessage.data?.holdings)) {
      setHoldings(lastMessage.data.holdings);
      setHoldingsLoading(false);
    }
  }, [lastMessage]);

  const displayPnl = timeframe === "1D" ? (holdingsSummary?.dayReturns ?? initialStats.pnl) : initialStats.pnl;
  const displayPnlPct = timeframe === "1D" ? (holdingsSummary?.dayReturnsPercent ?? initialStats.pct) : initialStats.pct;
  const currentValue = holdingsSummary?.currentValue ?? holdings.reduce((s, h) => s + Number(h.current || 0), 0);
  const investedValue = holdingsSummary?.investedValue ?? holdings.reduce((s, h) => s + Number(h.invested || 0), 0);
  const totalReturns = holdingsSummary?.totalReturns ?? currentValue - investedValue;

  // 3. Append/update live P&L tick on the 1D chart
  useEffect(() => {
    if (timeframe !== "1D") return;
    const liveDayReturns =
      lastMessage?.type === "HOLDINGS_UPDATE" && lastMessage.data?.summary?.dayReturns != null
        ? Number(lastMessage.data.summary.dayReturns)
        : holdingsSummary?.dayReturns;
    if (liveDayReturns == null) return;
    setLineData((prev) => appendOrUpdateLivePnlPoint(prev, liveDayReturns));
  }, [holdingsSummary?.dayReturns, lastMessage, timeframe]);

  const filteredHoldings = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return holdings;
    return holdings.filter(
      (h) =>
        (h.name || "").toLowerCase().includes(q) ||
        (h.symbol || "").toLowerCase().includes(q)
    );
  }, [holdings, filterText]);

  const totalCurrentForWeight = useMemo(
    () => holdings.reduce((sum, h) => sum + Math.max(0, Number(h.current || 0)), 0) || 1,
    [holdings]
  );

  const isNegative = displayPnl < 0;

  return (
    <div className="stock-page stock-page--index">
      <div className="stock-left">
        {/* ── INDEX-STYLE HEADER ── */}
        <div className="stock-header">
          <div className="stock-header-top">
            <div className="stock-header-title-area">
              <BullPulseLogo size={54} />
              <div className="stock-title-info">
                <div className="stock-name-row">
                  <h1 className="company-name">My Portfolio P&amp;L</h1>
                </div>
                <div className="stock-symbol-row">
                  <span className="symbol-text">MY P&amp;L</span>
                  <span className="dot-separator">•</span>
                  <span className="exchange-text">
                    <span className="exchange-icon">⬘</span> LIVE PORTFOLIO
                  </span>
                </div>
              </div>
            </div>

            <div className="stock-header-actions" style={{ display: "flex", alignItems: "center", gap: "10px" }}>
              <button
                type="button"
                className="stock-watch-btn"
                onClick={() => navigate("/dashboard")}
                title="Back to Explore"
              >
                <ArrowLeft size={15} />
                <span className="stock-watch-btn-label">Explore</span>
              </button>
              <button
                type="button"
                className="stock-watch-btn"
                onClick={() => navigate("/portfolio")}
                title="Open Full Portfolio"
              >
                <Briefcase size={15} />
                <span className="stock-watch-btn-label">Portfolio</span>
              </button>
            </div>
          </div>

          <div className="stock-header-bottom">
            <div className="stock-price-area">
              <div className="price-row">
                <span className="price">
                  {isNegative ? "-" : "+"}{fmt(displayPnl)}
                </span>
                <span className={`change ${isNegative ? "negative" : "positive"}`}>
                  {isNegative ? "-" : "+"}{Math.abs(displayPnlPct).toFixed(2)}%
                </span>
                <span className="price-timeframe">{timeframe}</span>
              </div>
              <div className="timestamp-row">
                <span className="timestamp">
                  {new Date().toLocaleString("en-US", {
                    month: "short",
                    day: "numeric",
                    year: "numeric",
                    hour: "numeric",
                    minute: "numeric",
                    hour12: true,
                  })}{" "}
                  IST
                </span>
                <span className="dot-separator">•</span>
                <span className="market-state">Continuous Portfolio P&amp;L</span>
              </div>
            </div>

            <div className="stock-stats-area">
              <div className="stat-item">
                <span className="stat-label">Portfolio Value</span>
                <span className="stat-value">{fmt(currentValue)}</span>
              </div>
              <div className="stat-item">
                <span className="stat-label">Invested</span>
                <span className="stat-value">{fmt(investedValue)}</span>
              </div>
              <div className="stat-item">
                <span className="stat-label">Total P&amp;L</span>
                <span
                  className="stat-value"
                  style={{ color: totalReturns >= 0 ? "#059669" : "#dc2626" }}
                >
                  {totalReturns >= 0 ? "+" : "-"}{fmt(totalReturns)}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* ── INDEX-STYLE TIMEFRAME BAR & LIVE CHART (0-BASELINE) ── */}
        <div className="chart-controls">
          <TimeframeBar active={timeframe} onChange={setTimeframe} />
        </div>

        {loading && <GraphSkeleton />}
        {!loading && lineData.length === 0 && (
          <div
            className="main-chart-container"
            style={{
              height: "280px",
              width: "100%",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              background: "#ffffff",
              border: "1px solid #e5e7eb",
              borderRadius: "8px",
              color: "#6b7280",
              gap: "8px",
            }}
          >
            <BullPulseLogo size={42} />
            <div style={{ fontWeight: 700, fontSize: "15px", color: "#111827" }}>
              No trades recorded for this timeframe yet
            </div>
            <div style={{ fontSize: "13px" }}>
              Buy or sell a stock to see your live portfolio P&amp;L curve.
            </div>
          </div>
        )}
        {!loading && lineData.length > 0 && (
          <div
            className="main-chart-container"
            style={{ height: "400px", width: "100%", position: "relative" }}
          >
            <StockChartIndia
              lineData={lineData}
              timeframe={timeframe}
              referencePrice={0}
              marketState="REGULAR"
              trades={[]}
              percent={String(displayPnlPct)}
              pendingSL={[]}
            />
          </div>
        )}

        {/* ── CURRENT HOLDINGS (CONSTITUENTS-CONTAINER STYLE) ── */}
        <div className="constituents-container">
          <div className="constituents-header">
            <div className="constituents-title-group">
              <span className="constituents-badge">HOLDINGS</span>
              <h2 className="constituents-title">Current Holdings ({holdings.length})</h2>
            </div>
            <p className="constituents-subtitle">
              Live positions contributing to your intraday P&amp;L curve
            </p>
          </div>

          <div className="constituents-filter-bar">
            <div className="constituents-search-box">
              <svg
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <circle cx="11" cy="11" r="8"></circle>
                <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
              </svg>
              <input
                type="text"
                placeholder="Search current holdings..."
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
              />
              {filterText && (
                <button className="clear-filter-btn" onClick={() => setFilterText("")}>
                  ✕
                </button>
              )}
            </div>
            <div className="constituents-showing-count">
              Showing {filteredHoldings.length} of {holdings.length} holdings
            </div>
          </div>

          {holdingsLoading ? (
            <div className="constituents-empty-state">
              <p>Loading current holdings...</p>
            </div>
          ) : filteredHoldings.length === 0 ? (
            <div className="constituents-empty-state">
              <p>
                {holdings.length === 0
                  ? "No active holdings yet."
                  : `No holdings match "${filterText}"`}
              </p>
              {filterText && (
                <button onClick={() => setFilterText("")}>Reset Filter</button>
              )}
            </div>
          ) : (
            <div className="constituents-grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(340px, 1fr))" }}>
              {filteredHoldings.map((item) => {
                const weightPct = (Math.max(0, Number(item.current || 0)) / totalCurrentForWeight) * 100;
                const itemPnl = Number(item.pnl || 0);
                const itemDayPnl = Number(item.dayReturns ?? 0);
                const ltp = Number(item.currentPrice || 0);
                const cleanSym = item.symbol.replace(/\.(NS|BO)$/i, "").toUpperCase();
                return (
                  <div
                    key={item.symbol}
                    className="constituent-card-item"
                    style={{ gap: "12px" }}
                    onClick={() => navigate(`/stocks/${cleanSym}.NS/${slugify(item.name || cleanSym)}`)}
                    title={`Click to view ${item.name || cleanSym}`}
                  >
                    <div className="constituent-left" style={{ minWidth: 0, flex: 1 }}>
                      <div className="constituent-logo-wrapper">
                        <StockLogo symbol={item.symbol} name={item.name} />
                      </div>
                      <div className="constituent-info" style={{ minWidth: 0 }}>
                        <div className="constituent-name-row" style={{ gap: "6px" }}>
                          <span className="constituent-name" style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                            {item.name || cleanSym}
                          </span>
                          <span className="constituent-sector-tag" style={{ flexShrink: 0 }}>{item.quantity} qty</span>
                        </div>
                        <div className="constituent-sym-row" style={{ gap: "6px", whiteSpace: "nowrap" }}>
                          <span className="constituent-symbol">{cleanSym}</span>
                          <span className="constituent-exchange" style={{ whiteSpace: "nowrap" }}>
                            LTP ₹{ltp.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="constituent-right" style={{ flexShrink: 0, minWidth: "110px" }}>
                      <div className="weightage-data">
                        <span
                          className="weightage-val"
                          style={{ color: itemDayPnl >= 0 ? "#059669" : "#dc2626", whiteSpace: "nowrap" }}
                        >
                          {itemDayPnl >= 0 ? "+" : "-"}{fmt(itemDayPnl)}
                        </span>
                        <span className="weightage-label" style={{ whiteSpace: "nowrap" }}>
                          Tot {itemPnl >= 0 ? "+" : "-"}{fmt(itemPnl)} ({weightPct.toFixed(1)}%)
                        </span>
                      </div>
                      <div className="weightage-bar-track">
                        <div
                          className="weightage-bar-fill"
                          style={{ width: `${Math.max(weightPct, 6)}%` }}
                        />
                      </div>
                    </div>

                    <div className="constituent-arrow">↗</div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
