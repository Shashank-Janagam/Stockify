import { useNavigate } from "react-router-dom";
import { useContext, useState, useMemo, useEffect, useRef } from "react";
import StockLogo from "../common/StockLogo";
import { useExploreSSE } from "../../context/ExploreSSEContext";
import { AuthContext } from "../../auth/AuthProvider";
import { useWebSocket } from "../../context/WebSocketContext";

import "../../Styles/explore.css";
import "../../Styles/dashboard2.css";

/* ─────────────────────────────────────────────────────────
   MARKET OVERVIEW CHART  — real intraday SVG line chart
───────────────────────────────────────────────────────── */
function MarketChart({ symbol }: { symbol: string }) {
  const [chartData, setChartData] = useState<{ t: number; v: number }[]>([]);
  const [loading, setLoading] = useState(true);
  const HOST = import.meta.env.VITE_HOST_ADDRESS || "";
  const { lastMessage } = useWebSocket();

  useEffect(() => {
    let cancelled = false;
    if (chartData.length === 0) setLoading(true);
    // /api/stocks/:symbol/history?days=1 → Array<{x:timestamp_ms, o, h, l, c}>
    fetch(`${HOST}/api/stocks/${encodeURIComponent(symbol)}/history?days=1&interval=1m`)
      .then(r => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((d: { x: number; c: number }[]) => {
        if (cancelled) return;
        if (!Array.isArray(d) || d.length < 3) {
          setChartData(genFallback(symbol));
          return;
        }
        const pts = d
          .filter(p => typeof p.c === "number" && isFinite(p.c))
          .map(p => ({ t: Math.floor(p.x / 1000), v: p.c }));
        setChartData(pts.length >= 3 ? pts : genFallback(symbol));
      })
      .catch(() => { if (!cancelled) setChartData(genFallback(symbol)); })
      .finally(() => { if (!cancelled) setLoading(false); });

    return () => { cancelled = true; };
  }, [symbol, HOST]);

  // Live tick updates to the chart's latest point
  useEffect(() => {
    if (!lastMessage) return;
    let newPrice: number | null = null;
    const symClean = symbol.replace(/\.NS$/, "").toUpperCase();

    if (lastMessage.type === "TICK_PRICE") {
      const msgSymClean = (lastMessage.symbol || "").replace(/\.NS$/, "").toUpperCase();
      const isMatch = msgSymClean === symClean ||
        (symClean === "^NSEI" && ["NIFTY", "NIFTY 50", "^NSEI", "NSE"].includes(msgSymClean)) ||
        (symClean === "^BSESN" && ["SENSEX", "^BSESN", "BSESN"].includes(msgSymClean)) ||
        (symClean === "^NSEBANK" && ["BANKNIFTY", "NIFTY BANK", "^NSEBANK"].includes(msgSymClean));
      if (isMatch && lastMessage.data?.price != null) {
        newPrice = lastMessage.data.price;
      }
    } else if (lastMessage.type === "INDICES_UPDATE" && Array.isArray(lastMessage.data)) {
      // data is an array: [{symbol, label, price, change, percent}, ...]
      const entry = lastMessage.data.find((d: any) => {
        const s = (d.symbol || "").replace(/\.NS$/, "").toUpperCase();
        if (symClean === "^NSEI" && ["^NSEI","NIFTY","NIFTY 50","NIFTY50","NSE"].includes(s)) return true;
        if (symClean === "^BSESN" && ["^BSESN","SENSEX","BSESN"].includes(s)) return true;
        if (symClean === "^NSEBANK" && ["^NSEBANK","BANKNIFTY","NIFTY BANK"].includes(s)) return true;
        return false;
      });
      if (entry?.price != null) newPrice = entry.price;
    }

    if (newPrice != null) {
      setChartData(prev => {
        if (!prev || prev.length === 0) return [{ t: Math.floor(Date.now() / 1000), v: newPrice! }];
        const updated = [...prev];
        updated[updated.length - 1] = { ...updated[updated.length - 1], v: newPrice! };
        return updated;
      });
    }
  }, [lastMessage, symbol]);

  if (loading && chartData.length === 0) {
    return <div className="mkt-chart-sk" />;
  }

  const W = 420, H = 110;
  const vals = chartData.map(p => p.v);
  const minV = Math.min(...vals);
  const maxV = Math.max(...vals);
  const range = maxV - minV || 1;
  const px = (i: number) => (i / (vals.length - 1)) * W;
  const py = (v: number) => H - 8 - ((v - minV) / range) * (H - 20);
  const pathStr = vals.map((v, i) => `${i === 0 ? "M" : "L"} ${px(i).toFixed(1)} ${py(v).toFixed(1)}`).join(" ");
  const areaStr = `${pathStr} L ${px(vals.length - 1).toFixed(1)} ${H} L 0 ${H} Z`;
  const isUp = vals[vals.length - 1] >= vals[0];
  const lc = isUp ? "#059669" : "#dc2626";

  // x-axis labels
  const labelCount = 5;
  const xLabels = Array.from({ length: labelCount }, (_, li) => {
    const idx = Math.round((li / (labelCount - 1)) * (chartData.length - 1));
    const d = new Date(chartData[idx].t * 1000);
    return d.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false });
  });

  const yMid = ((minV + maxV) / 2).toLocaleString("en-IN", { maximumFractionDigits: 0 });
  const yMax = maxV.toLocaleString("en-IN", { maximumFractionDigits: 0 });
  const yMin = minV.toLocaleString("en-IN", { maximumFractionDigits: 0 });

  return (
    <div className="mkt-chart-wrap">
      <div className="mkt-chart-ylabels">
        <span>{yMax}</span>
        <span>{yMid}</span>
        <span>{yMin}</span>
      </div>
      <div className="mkt-chart-main">
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="mkt-chart-svg">
          <defs>
            <linearGradient id={`ag-${symbol.replace(/[^a-z]/gi, "")}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={lc} stopOpacity="0.18" />
              <stop offset="100%" stopColor={lc} stopOpacity="0" />
            </linearGradient>
          </defs>
          {/* Grid lines */}
          {[0.25, 0.5, 0.75].map(frac => (
            <line key={frac} x1="0" y1={(H * frac).toFixed(0)} x2={W} y2={(H * frac).toFixed(0)}
              stroke="#e2e8f0" strokeWidth="0.5" strokeDasharray="4 4" />
          ))}
          <path d={areaStr} fill={`url(#ag-${symbol.replace(/[^a-z]/gi, "")})`} style={{ transition: 'all 0.6s cubic-bezier(0.4, 0, 0.2, 1)' }} />
          <path d={pathStr} fill="none" stroke={lc} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" style={{ transition: 'all 0.6s cubic-bezier(0.4, 0, 0.2, 1)' }} />
          {/* Last point dot */}
          <circle cx={px(vals.length - 1).toFixed(1)} cy={py(vals[vals.length - 1]).toFixed(1)}
            r="4" fill={lc} style={{ transition: 'all 0.6s cubic-bezier(0.4, 0, 0.2, 1)' }} />
        </svg>
        <div className="mkt-chart-xlabels">
          {xLabels.map((l, i) => <span key={i}>{l}</span>)}
        </div>
      </div>
    </div>
  );
}

function genFallback(symbol: string) {
  let base = symbol.includes("NSEI") ? 23700 :
    symbol.includes("BSESN") ? 76000 :
    symbol.includes("NSEBANK") ? 56600 : 25800;
  const now = Math.floor(Date.now() / 1000);
  return Array.from({ length: 75 }, (_, i) => {
    base += (Math.random() - 0.49) * base * 0.0006;
    return { t: now - (74 - i) * 300, v: Math.round(base * 100) / 100 };
  });
}

/* ─────────────────────────────────────────────────────────
   PORTFOLIO DONUT CHART
───────────────────────────────────────────────────────── */
function DonutChart({ holdings, totalValue }: { holdings: any[]; totalValue: number }) {
  if (!holdings || holdings.length === 0) {
    return <div className="donut-empty">No holdings yet</div>;
  }
  const colors = ["#059669", "#0891b2", "#7c3aed", "#d97706", "#dc2626", "#10b981"];
  const displayHoldings = holdings.slice(0, 5);
  const total = displayHoldings.reduce((s: number, h: any) => s + (h.current || h.price || 0), 0) || totalValue || 1;

  let cumAngle = -90;
  const slices = displayHoldings.map((h: any, i: number) => {
    const val = h.current || h.price || 0;
    const pct = val / total;
    const angle = pct * 360;
    const startA = cumAngle;
    cumAngle += angle;
    const r = 52, cx = 68, cy = 68;
    const s2r = (a: number) => ({ x: cx + r * Math.cos((a * Math.PI) / 180), y: cy + r * Math.sin((a * Math.PI) / 180) });
    const s1 = s2r(startA), e1 = s2r(startA + angle);
    return { h, pct, color: colors[i % colors.length], x1: s1.x, y1: s1.y, x2: e1.x, y2: e1.y, cx, cy, r, lg: angle > 180 ? 1 : 0, angle };
  });

  return (
    <div className="donut-wrap">
      <svg width="136" height="136" viewBox="-5 -5 146 146" style={{ overflow: 'visible' }}>
        <g style={{ filter: 'drop-shadow(0 6px 12px rgba(0,0,0,0.15))' }}>
          {slices.filter(s => s.angle > 0.5).map((s, i) => (
            <path key={i}
              d={`M ${s.cx} ${s.cy} L ${s.x1.toFixed(2)} ${s.y1.toFixed(2)} A ${s.r} ${s.r} 0 ${s.lg} 1 ${s.x2.toFixed(2)} ${s.y2.toFixed(2)} Z`}
              fill={s.color} stroke="#fff" strokeWidth="2" />
          ))}
          <circle cx="68" cy="68" r="34" fill="#fff" />
        </g>
        <text x="68" y="63" textAnchor="middle" fontSize="8" fill="#6b7280" fontWeight="600">Total Value</text>
        <text x="68" y="76" textAnchor="middle" fontSize="9" fill="#0f172a" fontWeight="800">
          ₹{(totalValue / 1000).toFixed(1)}K
        </text>
      </svg>
      <div className="donut-legend">
        {slices.map((s, i) => (
          <div key={i} className="donut-legend-item">
            <span className="donut-dot" style={{ background: s.color }} />
            <span className="donut-lname">{(s.h.name || "").split(" ")[0].toUpperCase()} LTD</span>
            <span className="donut-lpct">{(s.pct * 100).toFixed(1)}%</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ─────────────────────────────────────────────────────────
   SKELETON
───────────────────────────────────────────────────────── */
function DashboardSkeleton() {
  return (
    <div className="db2-page">
      <div className="sk-block" style={{ height: 96, borderRadius: 16, marginBottom: 20 }} />
      <div className="db2-grid">
        {[0, 1, 2].map(col => (
          <div key={col}>
            {[120, 300, 180].map((h, i) => (
              <div key={i} className="sk-block" style={{ height: h, borderRadius: 14, marginBottom: 14 }} />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

/* ─────────────────────────────────────────────────────────
   HELPERS
───────────────────────────────────────────────────────── */
const fmt = (n: number) =>
  `₹${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function formatTimeAgo(dateStr: string): string {
  if (!dateStr) return "";
  const d = new Date(dateStr);
  const diff = Date.now() - d.getTime();
  const h = Math.floor(diff / 3600000);
  if (h < 1) return "Just now";
  if (h < 24) return `${h}h ago`;
  const days = Math.floor(diff / 86400000);
  return days === 1 ? "Yesterday" : `${days}d ago`;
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
function toTitleCase(str: string) {
  if (!str) return "";
  return str.split(" ").map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(" ");
}
function getGreeting() {
  const h = new Date().getHours();
  return h < 12 ? "Good Morning" : h < 17 ? "Good Afternoon" : "Good Evening";
}
function getGreetingEmoji() {
  const h = new Date().getHours();
  return h < 12 ? "☀️" : h < 17 ? "👋" : "🌙";
}

const INDEX_CONFIGS = [
  { key: "NIFTY", symbol: "^NSEI", label: "NIFTY 50" },
  { key: "SENSEX", symbol: "^BSESN", label: "SENSEX" },
  { key: "BANKNIFTY", symbol: "^NSEBANK", label: "BANKNIFTY" },
  { key: "FINNIFTY", symbol: "NIFTY_FIN_SERVICE", label: "FINNIFTY" },
  { key: "MIDCPNIFTY", symbol: "NIFTY_MIDCAP_100", label: "MIDCPNIFTY" }
];

/* ═══════════════════════════════════════════════════════════════
   MAIN DASHBOARD  (Explore replaces old view)
═══════════════════════════════════════════════════════════════ */
export default function Explore() {
  const { data, followedData, invested, holdingsSummary, indicesData, ready } = useExploreSSE();
  const [moverTab, setMoverTab] = useState<"gainers" | "losers">("gainers");
  const [activeIdx, setActiveIdx] = useState(0);
  const [activeFollowIdx, setActiveFollowIdx] = useState(0);
  const safeFollowIdx = (followedData && followedData.length > 0) ? activeFollowIdx % followedData.length : 0;
  const followedTabsRef = useRef<HTMLDivElement>(null);
  const [indicesMap, setIndicesMap] = useState<Record<string, { price: number; change: number; percent: number }>>({});
  const { user } = useContext(AuthContext);
  const { lastMessage } = useWebSocket();
  const navigate = useNavigate();

  const HOST = import.meta.env.VITE_HOST_ADDRESS || "";
  const PYTHON_HOST = import.meta.env.VITE_PYTHON_API_URL || "http://localhost:5001";

  const [activeOrders, setActiveOrders] = useState<any[]>([]);
  const [ordersLoading, setOrdersLoading] = useState(true);
  const [news, setNews] = useState<any[]>([]);
  const [newsLoading, setNewsLoading] = useState(true);

  // Auto-rotate index charts every 5 seconds
  useEffect(() => {
    const timer = setTimeout(() => {
      setActiveIdx((prev) => (prev + 1) % INDEX_CONFIGS.length);
    }, 5000);
    return () => clearTimeout(timer);
  }, [activeIdx]);

  // Auto-rotate followed stocks every 5 seconds
  useEffect(() => {
    const timer = setTimeout(() => {
      setActiveFollowIdx((prev) => prev + 1);
    }, 5000);
    return () => clearTimeout(timer);
  }, [activeFollowIdx]);

  // Scroll active followed tab into view
  useEffect(() => {
    if (followedTabsRef.current) {
      const activeTab = followedTabsRef.current.querySelector('.mkt-tab.active');
      if (activeTab) {
        activeTab.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
      }
    }
  }, [safeFollowIdx]);

  // Fetch initial quotes for indices on mount so prices show immediately
  useEffect(() => {
    INDEX_CONFIGS.forEach((cfg) => {
      fetch(`${HOST}/api/stocks/${encodeURIComponent(cfg.symbol)}/quote`)
        .then((res) => (res.ok ? res.json() : null))
        .then((q) => {
          if (q && q.regularMarketPrice != null) {
            setIndicesMap((prev) => ({
              ...prev,
              [cfg.key]: {
                price: q.regularMarketPrice,
                change: q.regularMarketChange ?? 0,
                percent: q.regularMarketChangePercent ?? 0,
              },
            }));
          }
        })
        .catch(() => {});
    });
  }, [HOST]);

  // Live index data from indicesData (Context) or WebSocket
  useEffect(() => {
    // 1. Direct TICK_PRICE message for an index
    if (lastMessage?.type === "TICK_PRICE" && lastMessage.data?.price != null) {
      const msgSym = (lastMessage.symbol || "").toUpperCase().replace(/\.NS$/, "");
      const isNifty = ["^NSEI", "NIFTY", "NIFTY 50", "NIFTY50", "NSE"].includes(msgSym);
      const isSensex = ["^BSESN", "SENSEX", "BSESN"].includes(msgSym);
      const isBankNifty = ["^NSEBANK", "BANKNIFTY", "NIFTY BANK"].includes(msgSym);
      const isFinNifty = ["FINNIFTY", "NIFTY_FIN_SERVICE", "^CNXFIN"].includes(msgSym);
      const isMidcap = ["MIDCPNIFTY", "NIFTY_MIDCAP_100", "NIFTY MID SELECT"].includes(msgSym);

      let targetKey: string | null = null;
      if (isNifty) targetKey = "NIFTY";
      else if (isSensex) targetKey = "SENSEX";
      else if (isBankNifty) targetKey = "BANKNIFTY";
      else if (isFinNifty) targetKey = "FINNIFTY";
      else if (isMidcap) targetKey = "MIDCPNIFTY";

      if (targetKey) {
        setIndicesMap((prev) => ({
          ...prev,
          [targetKey]: {
            price: lastMessage.data.price,
            change: lastMessage.data.change ?? 0,
            percent: lastMessage.data.percent ?? 0,
          },
        }));
        return;
      }
    }

    // 2. INDICES_UPDATE (array or object map)
    const raw = (indicesData && (Array.isArray(indicesData) ? indicesData.length > 0 : Object.keys(indicesData).length > 0))
      ? indicesData
      : (lastMessage?.type === "INDICES_UPDATE" ? lastMessage.data : null);

    if (!raw) return;

    setIndicesMap((prev) => {
      const next = { ...prev };
      if (Array.isArray(raw)) {
        raw.forEach((idx: any) => {
          const cleanIdxSym = (idx.symbol || "").replace(/\.NS$/, "").toUpperCase();
          INDEX_CONFIGS.forEach((cfg) => {
            const cleanCfgSym = cfg.symbol.replace(/\.NS$/, "").toUpperCase();
            if (
              cleanCfgSym === cleanIdxSym ||
              cfg.symbol === idx.symbol ||
              cfg.label.toUpperCase() === (idx.label || "").toUpperCase() ||
              cfg.key.toUpperCase() === (idx.label || "").replace(/\s/g, "").toUpperCase() ||
              (cfg.key === "NIFTY" && ["NIFTY", "NIFTY 50", "^NSEI", "NSE"].includes(cleanIdxSym)) ||
              (cfg.key === "SENSEX" && ["SENSEX", "^BSESN", "BSESN"].includes(cleanIdxSym)) ||
              (cfg.key === "BANKNIFTY" && ["BANKNIFTY", "^NSEBANK", "NIFTY BANK"].includes(cleanIdxSym)) ||
              (cfg.key === "FINNIFTY" && ["FINNIFTY", "NIFTY_FIN_SERVICE", "NIFTY FIN SERVICE"].includes(cleanIdxSym)) ||
              (cfg.key === "MIDCPNIFTY" && ["MIDCPNIFTY", "NIFTY_MIDCAP_100", "NIFTY MID SELECT"].includes(cleanIdxSym))
            ) {
              if (idx.price != null) {
                next[cfg.key] = { price: idx.price, change: idx.change ?? 0, percent: idx.percent ?? 0 };
              }
            }
          });
        });
      } else if (typeof raw === "object") {
        Object.entries(raw).forEach(([key, val]: [string, any]) => {
          if (val && val.price != null) {
            next[key] = {
              price: val.price,
              change: val.change ?? 0,
              percent: val.percent ?? 0,
            };
          }
        });
      }
      return next;
    });
  }, [indicesData, lastMessage]);

  // Fetch active orders
  useEffect(() => {
    fetch(`${HOST}/api/orders/active`, { credentials: "include" })
      .then(r => r.ok ? r.json() : Promise.reject())
      .then(d => setActiveOrders((d?.orders || d?.data || []).slice(0, 3)))
      .catch(() => setActiveOrders([]))
      .finally(() => setOrdersLoading(false));
  }, [HOST]);

  // Fetch news
  useEffect(() => {
    fetch(`${PYTHON_HOST}/api/news?limit=8`)
      .then(r => r.ok ? r.json() : Promise.reject())
      .then(d => setNews((d.data || []).slice(0, 4)))
      .catch(() => setNews([]))
      .finally(() => setNewsLoading(false));
  }, [PYTHON_HOST]);

  const handleStockClick = (stock: any) => navigate(getStockRoute(stock.symbol, stock.name));

  const portfolioStats = useMemo(() => ({
    currentValue: holdingsSummary?.currentValue ?? 0,
    dayPnl: holdingsSummary?.dayReturns ?? 0,
    dayPnlPct: holdingsSummary?.dayReturnsPercent ?? 0,
    totalReturns: holdingsSummary?.totalReturns ?? 0,
    totalReturnsPct: holdingsSummary?.totalReturnsPercent ?? 0,
    invested: holdingsSummary?.investedValue ?? 0,
  }), [holdingsSummary]);

  if (!ready) return <DashboardSkeleton />;

  const { mostTraded = [], movers = [], losers = [] } = data || {};
  const firstName = user?.displayName?.split(" ")[0] || "Trader";
  const activeCfg = INDEX_CONFIGS[activeIdx];
  const currentMoverList = moverTab === "gainers" ? movers : losers;
  const activePriceData = indicesMap[activeCfg.key];


  return (
    <div className="db2-page">
      <style>{`
        @keyframes slideFadeRight {
          0% { opacity: 0; transform: translateX(-15px); }
          100% { opacity: 1; transform: translateX(0); }
        }
      `}</style>

      {/* ════ HERO STRIP ════ */}
      <div className="db2-hero">
        <div className="db2-hero-left">
          <div>
            <div className="db2-hero-greeting">
              {getGreeting()}, {firstName} {getGreetingEmoji()}
            </div>
            <div className="db2-hero-sub">
              Track markets, analyze trends and make smarter moves
            </div>
          </div>
        </div>

        <div className="db2-hero-stats">
          <div className="db2-stat-card">
            <span className="db2-stat-label">Portfolio Value</span>
            <span className="db2-stat-val">{fmt(portfolioStats.currentValue)}</span>
          </div>
          <div className="db2-stat-card">
            <span className="db2-stat-label">Total P&L</span>
            <span className={`db2-stat-val ${portfolioStats.totalReturns >= 0 ? "pos" : "neg"}`}>
              {portfolioStats.totalReturns >= 0 ? "+" : ""}{fmt(portfolioStats.totalReturns)}
            </span>
            <span className={`db2-stat-sub ${portfolioStats.totalReturnsPct >= 0 ? "pos" : "neg"}`}>
              {portfolioStats.totalReturnsPct >= 0 ? "+" : ""}{portfolioStats.totalReturnsPct.toFixed(2)}%
            </span>
          </div>
          <div className="db2-stat-card">
            <span className="db2-stat-label">Today's P&L</span>
            <span className={`db2-stat-val ${portfolioStats.dayPnl >= 0 ? "pos" : "neg"}`}>
              {portfolioStats.dayPnl >= 0 ? "+" : ""}{fmt(portfolioStats.dayPnl)}
            </span>
            <span className={`db2-stat-sub ${portfolioStats.dayPnlPct >= 0 ? "pos" : "neg"}`}>
              {portfolioStats.dayPnlPct >= 0 ? "+" : ""}{portfolioStats.dayPnlPct.toFixed(2)}%
            </span>
          </div>
          <div className="db2-stat-card">
            <span className="db2-stat-label">Invested</span>
            <span className="db2-stat-val">{fmt(portfolioStats.invested)}</span>
          </div>
          <div className="db2-stat-card">
            <span className="db2-stat-label">Stocks Held</span>
            <span className="db2-stat-val">{invested?.length || 0}</span>
          </div>
        </div>

        <button className="db2-add-funds-btn" onClick={() => navigate("/user/balance")}>
          + Add Funds
        </button>
      </div>

      {/* ════ 3-COLUMN DASHBOARD GRID ════ */}
      <div className="db2-grid">

        {/* ─── LEFT COLUMN ─── */}
        <div className="db2-col">

          {/* MARKET OVERVIEW */}
          <div className="db2-card">
            <div className="db2-card-header" style={{ cursor: "pointer" }} onClick={() => navigate(getStockRoute(activeCfg.symbol, activeCfg.label))}>
              <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                <span className="db2-card-title">Market Overview</span>
                <span className="db2-info-icon" title="Live index data" onClick={(e) => e.stopPropagation()}>ⓘ</span>
              </div>
              <button
                className="db2-link"
                onClick={(e) => {
                  e.stopPropagation();
                  navigate(getStockRoute(activeCfg.symbol, activeCfg.label));
                }}
                style={{
                  background: "none",
                  border: "none",
                  color: "#059669",
                  fontSize: "12px",
                  fontWeight: 600,
                  cursor: "pointer",
                  display: "flex",
                  alignItems: "center",
                  gap: "4px"
                }}
              >
                View Chart →
              </button>
            </div>

            <div className="mkt-tabs">
              {INDEX_CONFIGS.map((cfg, i) => (
                <button key={cfg.key}
                  className={`mkt-tab${activeIdx === i ? " active" : ""}`}
                  onClick={() => {
                    if (activeIdx === i) {
                      navigate(getStockRoute(cfg.symbol, cfg.label));
                    } else {
                      setActiveIdx(i);
                    }
                  }}
                  title={activeIdx === i ? `Click to open ${cfg.label} stock page` : `Switch to ${cfg.label}`}>
                  {cfg.label}
                </button>
              ))}
            </div>

            <div 
              className="mkt-content-clickable" 
              onClick={() => navigate(getStockRoute(activeCfg.symbol, activeCfg.label))}
              style={{ cursor: "pointer" }}
              title={`Click to open ${activeCfg.label} live chart`}
            >
              <div className="mkt-price-row" key={activeCfg.key} style={{ display: 'flex', alignItems: 'center', gap: '14px', animation: 'slideFadeRight 0.4s cubic-bezier(0.16, 1, 0.3, 1)' }}>
                <StockLogo 
                  symbol={activeCfg.symbol} 
                  className="mkt-index-logo"
                  style={{ width: '44px', height: '44px', borderRadius: '12px', objectFit: 'cover', border: '2px solid rgba(255,255,255,0.1)', boxShadow: '0 4px 12px rgba(0,0,0,0.3)' }}
                  fallbackToAvatar={false}
                />
                <div style={{ display: 'flex', alignItems: 'baseline', gap: '10px' }}>
                  <span className="mkt-price-val">
                    {activePriceData?.price != null
                      ? activePriceData.price.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
                      : "—"}
                  </span>
                  {activePriceData && (
                    <span className={`mkt-price-chg ${activePriceData.percent >= 0 ? "pos" : "neg"}`}>
                      &nbsp;
                      {activePriceData.percent >= 0 ? "+" : ""}
                      {activePriceData.change?.toFixed(2)}&nbsp;
                      ({activePriceData.percent >= 0 ? "+" : ""}{activePriceData.percent?.toFixed(2)}%)
                    </span>
                  )}
                </div>
              </div>

              <MarketChart symbol={activeCfg.symbol} />

              <div className="mkt-day-range">
                <span>Day's Range</span>
                <span>
                  {activePriceData
                    ? `${(activePriceData.price * 0.995).toLocaleString("en-IN", { maximumFractionDigits: 2 })} – ${(activePriceData.price * 1.005).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`
                    : "—"}
                </span>
              </div>
            </div>
          </div>

          {/* TOP MOVERS */}
          <div className="db2-card" style={{ padding: 0, overflow: "hidden" }}>
            <div className="db2-card-header" style={{ padding: "16px 18px 0" }}>
              <span className="db2-card-title">Top Movers Today</span>
              <div className="mover-toggle">
                <div className={`mover-toggle-active ${moverTab}`}
                  style={{ transform: `translateX(${moverTab === "gainers" ? "0" : "100"}%)` }} />
                <button className={moverTab === "gainers" ? "active" : ""} onClick={() => setMoverTab("gainers")}>Gainers</button>
                <button className={moverTab === "losers" ? "active" : ""} onClick={() => setMoverTab("losers")}>Losers</button>
              </div>
            </div>

            <table className="db2-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Company</th>
                  <th>Price</th>
                  <th>Change (1D)</th>
                </tr>
              </thead>
              <tbody>
                {currentMoverList.slice(0, 5).map((m: any, idx: number) => (
                  <tr key={m.symbol} className="db2-table-row" onClick={() => handleStockClick(m)}>
                    <td className="db2-rank">{idx + 1}</td>
                    <td>
                      <div className="db2-co-cell">
                        <StockLogo symbol={m.symbol} name={m.name} className="db2-co-logo" fallbackToAvatar={false} />
                        <div>
                          <div className="db2-co-name">{toTitleCase(m.name)}</div>
                          <div className="db2-co-sym">{m.symbol.replace(".NS", "")}</div>
                        </div>
                      </div>
                    </td>
                    <td className="db2-price-cell">
                      ₹{(m.price || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </td>
                    <td className={`fw6 ${m.percent >= 0 ? "pos" : "neg"}`}>
                      {m.percent >= 0 ? "+" : ""}{(m.percent || 0).toFixed(2)}%
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            <div className="db2-see-all-row">
              <button className="db2-see-all-btn" onClick={() => navigate(`/market-movers?tab=${moverTab}`)}>
                View all {currentMoverList.length} stocks →
              </button>
            </div>
          </div>
        </div>

        {/* ─── MIDDLE COLUMN ─── */}
        <div className="db2-col">

          {/* FOLLOWED STOCKS OVERVIEW */}
          <div className="db2-card">
            <div className="db2-card-header">
              <span className="db2-card-title">Followed Stocks</span>
            </div>
            {(!followedData || followedData.length === 0) ? (
              <div className="db2-empty-state"><span>⭐</span><span>Follow stocks to see them here</span></div>
            ) : (
              <>
                <div ref={followedTabsRef} className="mkt-tabs" style={{ display: 'flex', overflowX: 'auto', gap: '8px', marginBottom: '16px', paddingBottom: '8px', flexWrap: 'nowrap', WebkitOverflowScrolling: 'touch' }}>
                  {followedData.map((stock: any, i: number) => (
                    <button key={stock.symbol}
                      style={{ flexShrink: 0 }}
                      className={`mkt-tab${safeFollowIdx === i ? " active" : ""}`}
                      onClick={() => setActiveFollowIdx(i)}>
                      {stock.symbol.replace(".NS", "")}
                    </button>
                  ))}
                </div>

                {followedData[safeFollowIdx] && (
                  <div
                    onClick={() => handleStockClick(followedData[safeFollowIdx])}
                    style={{ cursor: 'pointer' }}
                    title={`Open ${followedData[safeFollowIdx].symbol.replace('.NS', '')} stock page`}
                  >
                    <div className="mkt-price-row" key={followedData[safeFollowIdx].symbol} style={{ display: 'flex', alignItems: 'center', gap: '14px', animation: 'slideFadeRight 0.4s cubic-bezier(0.16, 1, 0.3, 1)' }}>
                      <StockLogo 
                        symbol={followedData[safeFollowIdx].symbol} 
                        className="db2-follow-logo"
                        style={{ width: '44px', height: '44px', borderRadius: '12px', objectFit: 'cover', border: '2px solid rgba(255,255,255,0.1)', boxShadow: '0 4px 12px rgba(0,0,0,0.3)' }}
                        fallbackToAvatar={false}
                      />
                      <div style={{ display: 'flex', alignItems: 'baseline', gap: '10px' }}>
                        <span className="mkt-price-val">
                          {followedData[safeFollowIdx].price != null
                            ? followedData[safeFollowIdx].price.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
                            : "—"}
                        </span>
                        <span className={`mkt-price-chg ${followedData[safeFollowIdx].percent >= 0 ? "pos" : "neg"}`}>
                          &nbsp;
                          {followedData[safeFollowIdx].percent >= 0 ? "+" : ""}
                          {followedData[safeFollowIdx].change?.toFixed(2)}&nbsp;
                          ({followedData[safeFollowIdx].percent >= 0 ? "+" : ""}{followedData[safeFollowIdx].percent?.toFixed(2)}%)
                        </span>
                      </div>
                    </div>
                    
                    <MarketChart symbol={followedData[safeFollowIdx].symbol} />

                    <div className="mkt-day-range">
                      <span>Day's Range</span>
                      <span>
                        {followedData[safeFollowIdx]
                          ? `${(followedData[safeFollowIdx].price * 0.995).toLocaleString("en-IN", { maximumFractionDigits: 2 })} – ${(followedData[safeFollowIdx].price * 1.005).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`
                          : "—"}
                      </span>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>

          {/* MOST TRADED ON PAPERBULL */}
          <div className="db2-card">
            <div className="db2-card-header">
              <span className="db2-card-title">Most Traded on PaperBull</span>
              <span className="db2-link">View all →</span>
            </div>
            <div className="db2-traded-list">
              {mostTraded.slice(0, 5).map((s: any) => {
                const pct = s.percent || 0;
                const price = s.price || 0;
                const chg = Math.abs(price - price / (1 + pct / 100)).toFixed(2);
                return (
                  <div key={s.symbol} className="db2-traded-row" onClick={() => handleStockClick(s)}>
                    <StockLogo symbol={s.symbol} name={s.name} className="db2-traded-logo" fallbackToAvatar={false} />
                    <div className="db2-traded-info">
                      <span className="db2-traded-name">{toTitleCase(s.name)}</span>
                      <span className="db2-traded-sym">{s.symbol.replace(".NS", "")}</span>
                    </div>
                    <div className="db2-traded-right">
                      <span className="db2-traded-price">
                        ₹{price.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                      </span>
                      <span className={`db2-traded-chg ${pct >= 0 ? "pos" : "neg"}`}>
                        {pct >= 0 ? "+" : "-"}{chg} ({pct >= 0 ? "+" : ""}{pct.toFixed(2)}%)
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* LATEST NEWS */}
          <div className="db2-card">
            <div className="db2-card-header">
              <span className="db2-card-title">Latest Market News</span>
              <span className="db2-link" onClick={() => navigate("/news")}>View all →</span>
            </div>
            {newsLoading ? (
              <div>{[1, 2, 3].map(i => <div key={i} className="sk-block" style={{ height: 56, borderRadius: 8, marginBottom: 8 }} />)}</div>
            ) : news.length === 0 ? (
              <div className="db2-empty-state"><span>📰</span><span>No news available</span></div>
            ) : (
              <div className="db2-news-list">
                {news.map((n: any, i: number) => (
                  <div key={i} className="db2-news-item"
                    onClick={() => n.pdf_url && window.open(n.pdf_url, "_blank")}>
                    <div className="db2-news-cat-bar" />
                    <div className="db2-news-body">
                      <div className="db2-news-meta-row">
                        <span className={`db2-news-cat-badge ${n.category || "other"}`}>
                          {n.category === "corporate_action" ? "Corp Action" :
                           n.category ? n.category.charAt(0).toUpperCase() + n.category.slice(1) : "Markets"}
                        </span>
                        <span className="db2-news-time">{formatTimeAgo(n.announced_at || n.date || "")}</span>
                      </div>
                      <div className="db2-news-headline">{n.headline || n.title || "—"}</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* ─── RIGHT COLUMN ─── */}
        <div className="db2-col">

          {/* YOUR PORTFOLIO */}
          <div className="db2-card">
            <div className="db2-card-header">
              <span className="db2-card-title">Your Portfolio</span>
              <span className="db2-link"
                onClick={() => navigate("/dashboard", { state: { tab: "Holdings" } })}>
                View full portfolio
              </span>
            </div>
            {invested?.length === 0 ? (
              <div className="db2-empty-state"><span>📊</span><span>No investments yet</span></div>
            ) : (
              <>
                <DonutChart holdings={invested} totalValue={portfolioStats.currentValue} />
                <div className="db2-pf-separator" />
                <div className="db2-portfolio-list">
                  {invested.slice(0, 3).map((h: any) => {
                    const pct = h.percent || 0;
                    return (
                      <div key={h.symbol} className="db2-pf-row" onClick={() => handleStockClick(h)}>
                        <StockLogo symbol={h.symbol} name={h.name} className="db2-pf-logo" fallbackToAvatar={false} />
                        <div className="db2-pf-info">
                          <span className="db2-pf-name">{toTitleCase((h.name || "").split(" ").slice(0, 2).join(" "))} LTD</span>
                          <span className="db2-pf-val-inv">₹{(h.current || h.price || 0).toLocaleString("en-IN", { minimumFractionDigits: 2 })}</span>
                        </div>
                        <div className="db2-pf-right">
                          <span className={`db2-pf-pct ${pct >= 0 ? "pos" : "neg"}`}>
                            {pct >= 0 ? "+" : ""}{pct.toFixed(1)}%
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
                <div className="db2-pf-daypnl">
                  Today's P&L:&nbsp;
                  <span className={portfolioStats.dayPnl >= 0 ? "pos" : "neg"}>
                    {portfolioStats.dayPnl >= 0 ? "+" : ""}{fmt(portfolioStats.dayPnl)}&nbsp;
                    ({portfolioStats.dayPnlPct >= 0 ? "+" : ""}{portfolioStats.dayPnlPct.toFixed(2)}%)
                  </span>
                </div>
              </>
            )}
          </div>

          {/* HOLDINGS SNAPSHOT */}
          <div className="db2-card">
            <div className="db2-card-header">
              <span className="db2-card-title">Holdings Snapshot</span>
              <span className="db2-link"
                onClick={() => navigate("/dashboard", { state: { tab: "Holdings" } })}>
                View Holdings
              </span>
            </div>
            <div className="db2-snap-grid">
              <div className="db2-snap-item">
                <div className="db2-snap-num blue">{invested?.length || 0}</div>
                <div className="db2-snap-lbl">Total Stocks</div>
              </div>
              <div className="db2-snap-item">
                <div className={`db2-snap-num ${portfolioStats.totalReturns >= 0 ? "pos" : "neg"}`}>
                  {portfolioStats.totalReturns >= 0 ? "+" : ""}{fmt(portfolioStats.totalReturns)}
                  <span className="db2-snap-sub">
                    {portfolioStats.totalReturnsPct >= 0 ? "+" : ""}{portfolioStats.totalReturnsPct.toFixed(2)}%
                  </span>
                </div>
                <div className="db2-snap-lbl">Total Returns</div>
              </div>
              <div className="db2-snap-item">
                <div className="db2-snap-num">{fmt(portfolioStats.invested)}</div>
                <div className="db2-snap-lbl">Total Invested</div>
              </div>
              <div className="db2-snap-item">
                <div className="db2-snap-num">{fmt(portfolioStats.currentValue)}</div>
                <div className="db2-snap-lbl">Current Value</div>
              </div>
            </div>
          </div>

          {/* ACTIVE ORDERS */}
          <div className="db2-card">
            <div className="db2-card-header">
              <span className="db2-card-title">Active Orders</span>
              <span className="db2-link" onClick={() => navigate("/dashboard", { state: { tab: "Orders" } })}>View all</span>
            </div>
            <div className="db2-tab-row">
              <button className="db2-mini-tab active">Open Orders</button>
              <button className="db2-mini-tab" onClick={() => navigate("/dashboard", { state: { tab: "Orders" } })}>Order History</button>
            </div>
            {ordersLoading ? (
              <div>{[1, 2].map(i => <div key={i} className="sk-block" style={{ height: 40, borderRadius: 8, marginBottom: 8 }} />)}</div>
            ) : activeOrders.length === 0 ? (
              <div className="db2-empty-state"><span>📋</span><span>No open orders right now</span></div>
            ) : (
              <div className="db2-orders-list">
                {activeOrders.map((o: any, i: number) => {
                  const side = (o.side || o.transaction_type || "BUY").toUpperCase();
                  return (
                    <div key={i} className="db2-order-row">
                      <span className="db2-order-sym">{(o.symbol || o.tradingsymbol || "").replace(".NS", "")}</span>
                      <span className={`db2-order-side ${side === "BUY" ? "buy" : "sell"}`}>{side}</span>
                      <span className="db2-order-type">{o.type || o.order_type || "Limit"}</span>
                      <span className="db2-order-price">₹{o.price || o.limit_price || o.average_price || "—"}</span>
                      <span className="db2-order-qty">Qty. {o.quantity || o.qty || 0}</span>
                      <span className={`db2-order-status ${(o.status || "open").toLowerCase()}`}>
                        {o.status || "Open"}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
            <button className="db2-place-order-btn"
              onClick={() => navigate("/dashboard", { state: { tab: "Orders" } })}>
              Place New Order →
            </button>
          </div>

        </div>
      </div>
    </div>
  );
}
