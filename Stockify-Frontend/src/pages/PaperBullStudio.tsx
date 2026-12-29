// @ts-nocheck
import { catalog, studyAxis } from '../components/charts/stockStudies';
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { persistStrategy } from '../components/studio/strategyPersistence';
import { previewValue } from '../components/studio/livePreview';

import '../Styles/PaperBullStudio.css';
import '../Styles/stock.css';
import { AlgoBacktestChart } from '../components/charts/AlgoBacktestChart';
import { StudioResultsView } from '../components/studio/StudioResultsView';
import { RecursiveBuilder } from '../components/NestedBuilder';
import StockLogo from '../components/common/StockLogo';
import SearchOverlay from '../components/layout/SearchOverlay';

const ALGO_API_URL = import.meta.env.VITE_ALGO_API_URL ||
  (import.meta.env.VITE_HOST_ADDRESS ? `${import.meta.env.VITE_HOST_ADDRESS}/api/autotrading` : 'http://localhost:8000'); // local: http://localhost:8000

const ALGO_WS_URL = import.meta.env.VITE_ALGO_WS_URL ||
  (import.meta.env.VITE_HOST_ADDRESS
    ? `${import.meta.env.VITE_HOST_ADDRESS.replace(/^http/, 'ws')}/api/autotrading/live`
    : `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.hostname}:8000/live`); // local: ws://localhost:8000/live


const INDEX_NAMES: Record<string, string> = {
  '^NSEI': 'NIFTY 50',
  '^NSEBANK': 'BANK NIFTY',
  '^CNXIT': 'NIFTY IT',
  '^BSESN': 'SENSEX',
  '^CNXFIN': 'FINNIFTY',
};

function cleanStockSymbol(sym?: string) {
  return (sym || '').replace(/^\^/, '').replace(/\.(NS|BO)$/i, '');
}

type StudioBar = { x: number; y: number; indicators: Record<string, number>; preview?: boolean; historical?: boolean };

function nextBarLabel(start: number, interval: string) {
  const ist = 330 * 60000;
  const date = new Date(start + ist);
  const tf = interval.toLowerCase();
  const minutes = ({ "1m": 1, "5m": 5, "15m": 15, "1h": 60 })[tf];
  if (minutes && date.getUTCHours() * 60 + date.getUTCMinutes() + minutes < 930) {
    date.setUTCMinutes(date.getUTCMinutes() + minutes);
  } else {
    date.setUTCDate(date.getUTCDate() + (tf === "1w" ? 7 : 1));
    while ([0, 6].includes(date.getUTCDay())) date.setUTCDate(date.getUTCDate() + 1);
    date.setUTCHours(9, 15, 0, 0);
  }
  return new Date(date.getTime() - ist).toLocaleString("en-GB", {
    timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit"
  });
}

function studioKey(key: string) {
  const study = /^(?:indicator_)?(ema|sma|rsi)[_ ](?:period)?(\d+)$/i.exec(key);
  if (study) return study[1].toUpperCase() + "_" + study[2];
  const threshold = /^threshold[_ ](-?\d+(?:\.\d+)?)$/i.exec(key);
  return threshold ? "Threshold_" + Number(threshold[1]) : key;
}

// Existing sessions may still send overlays from an earlier backtest.
function liveRules(buy, sell) {
  const keys = new Set<string>();
  const thresholds = new Set<string>();
  const study = node => {
    const name = node.indicator.toUpperCase();
    const params = node.params ?? {};
    if (name === "CLOSE") return "Close";
    if (["EMA", "SMA", "RSI"].includes(name)) {
      const period = params.period ?? (name === "RSI" ? 14 : 20);
      keys.add(name + "_" + period);
      return name + "(" + period + ")";
    }
    if (!catalog[name.toLowerCase()] && !["MACD", "BOLLINGER", "OBI"].includes(name)) throw Error("Unknown study");
    const args = Object.keys(params).sort().map(k => k + params[k]);
    keys.add([name, ...args].join("_"));
    return [name, params.column].filter(Boolean).join(" ");
  };
  const describe = node => {
    if (Array.isArray(node.conditions)) {
      const parts = node.conditions.map(describe);
      return parts.length > 1 ? "(" + parts.join(" " + node.operator + " ") + ")" : parts[0];
    }
    const left = study(node);
    const numeric = Number.isFinite(node.value);
    if (numeric) {
      const study = node.indicator.toUpperCase();
      const axis = studyAxis(study).toUpperCase();
      thresholds.add(`Threshold_${node.value}_${axis}`);
    }
    return [left, node.comparison, numeric ? node.value : study(node.value)].join(" ");
  };
  const parse = raw => describe(typeof raw === "string" ? JSON.parse(raw) : raw);
  try {
    const buyLabel = parse(buy);
    const sellLabel = parse(sell);
    return { keys, thresholds, buyLabel, sellLabel };
  } catch {
    return null;
  }
}

function formatAlertError(value: any, fallback = "Something went wrong"): string {
  if (!value) return fallback;
  if (typeof value === "string") return value;
  if (value instanceof Error) return value.message || fallback;
  if (Array.isArray(value)) {
    const msgs = value.map(item => (typeof item === "string" ? item : item?.msg || item?.message || JSON.stringify(item))).filter(Boolean);
    return msgs.length ? msgs.join("; ") : fallback;
  }
  if (typeof value === "object") {
    return value.error || value.detail || value.message || value.msg || JSON.stringify(value);
  }
  return String(value);
}

function chartSeries(keys: string[], bars: StudioBar[]) {
  let priceIndex = 0;
  let oscillatorIndex = 0;
  const colors = ['#3b82f6', '#f97316', '#14b8a6', '#e879a3', '#a78bfa'];
  const oscillators = ['#259dc9', '#e879a3', '#d59a29'];
  return keys.map(key => {
    const threshold = /^threshold_/i.test(key);
    const oscillator = studyAxis(key) !== "price";
    const color = threshold ? '#f59e0b' : oscillator
      ? oscillators[oscillatorIndex++ % oscillators.length]
      : colors[priceIndex++ % colors.length];
    const label = key.replace(/^indicator_/i, '').replace(/period/gi, '')
      .replace(/column/gi, '').replace(/_/g, ' ').trim();
    const values = bars.flatMap(({ x, indicators }) => {
      const y = threshold ? Number(key.split('_')[1]) : indicators[key];
      return Number.isFinite(y) ? [{ x, y }] : [];
    });
    return { key, label, color, width: threshold ? 1.5 : 2, values };
  });
}

const LiveStudioGraph = ({ symbol, indicatorSeries, onClose, strategyName, userId, buyDsl, sellDsl, allocatedCapital, mode, stopLossPct, stopLossType, sessionId }: { symbol: string, indicatorSeries: any[], onClose: () => void, strategyName?: string, userId?: string, buyDsl?: string, sellDsl?: string, allocatedCapital?: number, mode?: 'upstox', stopLossPct: number, stopLossType: string, sessionId?: string }) => {
  const HOST = import.meta.env.VITE_HOST_ADDRESS || "";
  const [bars, setBars] = useState<StudioBar[]>([]);
  const [confirmedIndicators, setConfirmedIndicators] = useState<Record<string, number>>({});
  const [intraday, setIntraday] = useState<StudioBar[]>([]);
  const [connection, setConnection] = useState(0);
  const strategyBars = useRef<StudioBar[]>([]);
  const [interval, setIntervalLabel] = useState("");
  const [lastTick, setLastTick] = useState<number | null>(null);
  const [marketSpeed, setMarketSpeed] = useState<number | null>(null);
  const [disconnected, setDisconnected] = useState(false);
  const [seriesKeys, setSeriesKeys] = useState<string[]>(indicatorSeries.map(s => s.key));

  // Simulated stats for the dashboard
  const [cash, setCash] = useState(allocatedCapital || 0);
  const [invested, setInvested] = useState(0);
  const [investedQty, setInvestedQty] = useState(0);
  const [position, setPosition] = useState<"NONE" | "LONG" | "SHORT">("NONE");
  const [trades, setTrades] = useState<any[]>([]);

  const [ltp, setLtp] = useState(0);
  const [activeStopLoss, setActiveStopLoss] = useState<number | null>(null);
  const [showLiveLedger, setShowLiveLedger] = useState(false);
  const [isStopping, setIsStopping] = useState(false);
  const [companyInfo, setCompanyInfo] = useState<{ name: string; exchange: string; prevClose?: number; chg?: number; chgPct?: number } | null>(null);
  const [sessionBuy, setSessionBuy] = useState(buyDsl || "");
  const [sessionSell, setSessionSell] = useState(sellDsl || "");
  const [editBuy, setEditBuy] = useState("");
  const [editSell, setEditSell] = useState("");
  const [editingConditions, setEditingConditions] = useState(false);
  const [conditionsBusy, setConditionsBusy] = useState(false);
  const [conditionsStatus, setConditionsStatus] = useState("");
  const [activeSessionId, setActiveSessionId] = useState<string | undefined>(sessionId);
  const wsRef = useRef<WebSocket | null>(null); // ref so stop button can send action:stop

  // Fetch real company name from backend
  useEffect(() => {
    if (!symbol || !HOST) return;
    const encoded = encodeURIComponent(symbol);
    fetch(`${HOST}/api/stocks/${encoded}/quote`, { credentials: 'include' })
      .then(r => r.ok ? r.json() : null)
      .then(d => {
        if (!d) return;
        const name = d?.longName || d?.shortName || d?.companyName || d?.name || null;
        const exchange = d?.fullExchangeName || (symbol.endsWith('.BO') ? 'BSE' : 'NSE');
        const prevClose = d?.regularMarketPreviousClose || d?.previousClose || null;
        const chg = d?.regularMarketChange || null;
        const chgPct = d?.regularMarketChangePercent || null;
        if (name) setCompanyInfo({ name, exchange, prevClose, chg, chgPct });
      })
      .catch(() => { });
  }, [symbol, HOST]);

  const positionRef = useRef<"NONE" | "LONG" | "SHORT">("NONE");
  const investedRef = useRef(0);
  const investedQtyRef = useRef(0);
  const cashRef = useRef(allocatedCapital || 0);
  const ltpRef = useRef(0);
  const highestPriceRef = useRef(0);

  const [signals, setSignals] = useState<{ BUY: boolean, SELL: boolean }>({ BUY: false, SELL: false });
  useEffect(() => {
    let ws: WebSocket;
    let isActive = true;

    try {
      const algoWsUrl = ALGO_WS_URL;
      ws = new WebSocket(algoWsUrl);
      wsRef.current = ws;
      ws.onclose = () => { if (isActive) setDisconnected(true); };
      ws.onopen = () => {
        setConnection(n => n + 1);
        if (!isActive) return;
        const activeMode = 'upstox';
        console.log(`[LiveStudioGraph] Connecting | Symbol: ${symbol} | Mode: LIVE`);
        ws.send(JSON.stringify({
          action: "subscribe",
          symbols: [symbol],
          reset: false,
          strategyName: strategyName,
          userId: userId,
          allocatedCapital: allocatedCapital,
          mode: activeMode,
          // Pass explicit sessionId so backend can rejoin even if userId is stale
          ...(activeSessionId ? { sessionId: activeSessionId } : {})
        }));
      };
      ws.onmessage = (e) => {
        try {
          const d = JSON.parse(e.data);

          if (d.error && isActive) {
            window.alert(formatAlertError(d.error, "Session error"));
            onClose();
            return;
          }

          if (d.type === 'session_info' && d.session_id) {
            setActiveSessionId(d.session_id);
            return;
          }

          if (d.order_error) { window.alert(formatAlertError(d.order_error, "Order error")); return; }
          if (d.type === "strategy_updated") {
            setSeriesKeys(d.visual_indicators || []);
            if (d.buyDsl) setSessionBuy(JSON.stringify(d.buyDsl));
            if (d.sellDsl) setSessionSell(JSON.stringify(d.sellDsl));
            setConditionsStatus("Session conditions updated.");
          }
          if (d.type === 'session_ended') {
            console.log("Session ended by backend. Closing UI.");
            onClose();
            return;
          }

          if (d.action === 'completed') {
            console.log("Algo trading stream completed. Closing session.");
            onClose();
            return;
          }

          if (
            d.symbol === symbol ||
            d.symbolNS === symbol ||
            (d.symbol && symbol && d.symbol.replace(".NS", "") === symbol.replace(".NS", ""))
          ) {
            const currentLtp = Number(d.ltp ?? d.price);
            if (Number.isFinite(currentLtp) && currentLtp > 0 && isActive) {
              const x = Date.parse(d.candle_minute_ts || d.timestamp);
              if (!Number.isFinite(x)) return;
              if (d.timeframe) setIntervalLabel(d.timeframe);
              if (Array.isArray(d.visual_indicators)) setSeriesKeys(d.visual_indicators);
              const time = Date.parse(d.timestamp) || x;
              const indicators = Object.fromEntries(Object.entries(d.indicators ?? {})
                .filter(([, value]) => value != null && value !== "" && Number.isFinite(Number(value)))
                .map(([key, value]) => [studioKey(key), Number(value)]));
              const bar = { x, y: currentLtp, indicators, preview: !!d.indicator_preview, historical: !!d.historical };
              const updateStrategyBars = (prev: StudioBar[]) => {
                const last = prev[prev.length - 1];
                if (last && x < last.x) return prev;
                const closed = last?.x === x ? prev.slice(0, -1) : prev;
                if (!d.historical && !d.indicator_preview) {
                  const prices = closed.map(c => c.y);
                  prices.push(currentLtp);
                  const keys = d.visual_indicators ?? Object.keys(indicators);
                  for (const raw of keys) {
                    const key = studioKey(raw);
                    const value = previewValue(key, prices);
                    if (value !== undefined && Number.isFinite(value)) {
                      bar.indicators = { ...bar.indicators, [key]: value };
                      bar.preview = true;
                    }
                  }
                }
                if (last?.x === x) {
                  // Older rejoin snapshots only contain the price.
                  if (d.session_state && !Object.keys(bar.indicators).length) bar.indicators = last.indicators;
                  return [...closed, bar];
                }
                if (last && !d.historical && !d.indicator_preview && d.candle_new) {
                  // The opening tick confirms the preceding candle's final values.
                  return [...prev.slice(-1999, -1), { ...last, y: d.closed_price ?? last.y, indicators, preview: false }, bar];
                }
                return [...prev.slice(-1999), bar];
              };
              strategyBars.current = updateStrategyBars(strategyBars.current);
              setBars(strategyBars.current);
              if (d.historical) return;

              setConfirmedIndicators(indicators);
              setLastTick(time);
              setMarketSpeed(d.market_speed ?? null);
              setLtp(currentLtp);
              ltpRef.current = currentLtp;

              // Keep the displayed trailing stop synchronized with the live price.
              if (positionRef.current === "LONG" && stopLossType === "trailing") {
                highestPriceRef.current = Math.max(highestPriceRef.current, currentLtp);
                setActiveStopLoss(highestPriceRef.current * (1 - Number(stopLossPct) / 100));
              }

              if (d.trade_executed) {
                window.dispatchEvent(new CustomEvent("wallet-refetch"));
                const { side, qty, price, capital_remaining } = d.trade_executed;
                const currentPos = positionRef.current;
                const currentInvested = investedRef.current;

                // Beautiful Toast Notification Simulation
                const toastColor = side === "BUY" ? "#10b981" : "#ef4444";
                const toastIcon = side === "BUY" ? "🟩" : "🟥";
                console.log(`%c${toastIcon} ALGO ${side}: ${qty} Shares of ${symbol} at ₹${price} (Capital Left: ₹${capital_remaining.toFixed(2)})`, `color: ${toastColor}; font-weight: bold; font-size: 14px;`);

                if (side === "BUY") {
                  const newInvested = price * qty;
                  investedRef.current = newInvested;
                  setInvested(newInvested);
                  setInvestedQty(qty);
                  investedQtyRef.current = qty;
                  setCash(capital_remaining);
                  cashRef.current = capital_remaining;
                  setPosition("LONG");
                  positionRef.current = "LONG";
                  highestPriceRef.current = price;
                  setActiveStopLoss(price * (1 - Number(stopLossPct) / 100));

                  setTrades(prev => [...prev, {
                    side: "BUY",
                    quantity: qty,
                    pricePerShare: price,
                    createdAtIST: time,
                    candleTime: x,
                    isAlgo: true
                  }]);
                } else if (side === "SELL" && currentPos === "LONG") {
                  const realizedPnl = (price * qty - currentInvested);
                  investedRef.current = 0;
                  setInvested(0);
                  setInvestedQty(0);
                  investedQtyRef.current = 0;
                  setCash(capital_remaining);
                  cashRef.current = capital_remaining;
                  setPosition("NONE");
                  positionRef.current = "NONE";
                  highestPriceRef.current = 0;
                  setActiveStopLoss(null);

                  setTrades(prev => [...prev, {
                    side: "SELL",
                    quantity: qty,
                    pricePerShare: price,
                    createdAtIST: time,
                    candleTime: x,
                    pnl: realizedPnl,
                    isAlgo: true
                  }]);
                }
              }

              if (d.signals) setSignals(d.signals);
            }
          }
        } catch (error) { console.warn("Invalid Studio feed message", error); }
      };
    } catch (e) {
      setDisconnected(true);
      console.error("Live WS error", e);
    }

    return () => {
      isActive = false;
      wsRef.current = null;
      if (ws) ws.close();
    };
  }, [symbol, HOST]);

  const rules = useMemo(() => liveRules(sessionBuy, sessionSell), [sessionBuy, sessionSell]);
  const editConditions = async () => {
    setConditionsBusy(true);
    setConditionsStatus("");
    try {
      const response = await fetch(ALGO_API_URL + "/live/sessions/" + activeSessionId + "/strategy", {credentials:"include"});
      const data = await response.json();
      if (!response.ok || !data.buyDsl || !data.sellDsl) throw new Error("Session conditions are unavailable. Try again after the feed starts.");
      setEditBuy(JSON.stringify(data.buyDsl, null, 2));
      setEditSell(JSON.stringify(data.sellDsl, null, 2));
      setEditingConditions(true);
    } catch (error) { setConditionsStatus(error.message); }
    finally { setConditionsBusy(false); }
  };
  const applyConditions = async () => {
    setConditionsBusy(true);
    try {
      const response = await fetch(ALGO_API_URL + "/live/sessions/" + activeSessionId + "/strategy", {
        method:"PUT", credentials:"include", headers:{"Content-Type":"application/json"},
        body:JSON.stringify({buyDsl:JSON.parse(editBuy), sellDsl:JSON.parse(editSell)})
      });
      const data = await response.json();
      if (!response.ok) throw new Error(formatAlertError(data.detail || data.error));
      setConditionsStatus("Conditions will apply at the next candle close.");
      setEditingConditions(false);
    } catch(error) { setConditionsStatus(error.message); }
    finally { setConditionsBusy(false); }
  };
  const sessionOpen = Math.floor(((marketSpeed && lastTick ? lastTick : Date.now()) + 330 * 60000) / 86400000)
    * 86400000 + 225 * 60000;
  const simulated = !!marketSpeed;
  useEffect(() => {
    setIntraday([]);
    if (!symbol || simulated || !connection) return;
    const controller = new AbortController();
    const load = async () => {
      const response = await fetch(`${HOST}/api/stocks/${encodeURIComponent(symbol)}/history?days=1&interval=1m`,
        { signal: controller.signal, credentials: "include" });
      if (!response.ok) throw new Error("Intraday history unavailable");
      const candles = await response.json();
      if (!Array.isArray(candles) || controller.signal.aborted) return;
      const end = Math.min(Date.now(), sessionOpen + 375 * 60000);
      setIntraday(candles.filter(c => c.x >= sessionOpen && c.x <= end && Number.isFinite(c.c) && c.c > 0)
        .map(c => ({ x: Math.floor(c.x / 60000) * 60000, y: c.c, indicators: {}, historical: true })));
    };
    load().catch(err => { if (!controller.signal.aborted) console.warn(err.message); });
    return () => controller.abort();
  }, [HOST, symbol, simulated, connection, sessionOpen]);

  const visibleBars = useMemo(() => {
    const open = sessionOpen;
    const end = Math.min(lastTick ?? Date.now(), open + 375 * 60000);
    const points = new Map<number, StudioBar>();
    for (const point of intraday) {
      if (!simulated && point.x >= open && point.x <= end) points.set(point.x, point);
    }
    for (const bar of bars) {
      if (interval.toLowerCase() === "1m" && bar.x >= open && bar.x <= end)
        points.set(bar.x, bar);
    }
    return [...points.values()].sort((a,b) => a.x - b.x);
  }, [lastTick, sessionOpen, simulated, intraday, bars, interval]);
  const newest = bars.at(-1)?.x;
  const nextBar = useMemo(() => marketSpeed && newest && interval
    ? nextBarLabel(newest, interval) : null, [marketSpeed, newest, interval]);
  const liveIndicatorSeries = useMemo(() => {
    const keys = new Set(seriesKeys.map(studioKey));
    if (!keys.size) {
      for (const bar of bars) Object.keys(bar.indicators).forEach(key => keys.add(key));
    }
    // Only filter legacy extras if the session contains every expected study.
    const matches = rules && [...rules.keys].every(key => keys.has(key));
    const selected = rules
      ? [...(matches ? rules.keys : [...keys].filter(k => !/^threshold_/i.test(k))), ...rules.thresholds]
      : [...keys];
    return chartSeries(selected, visibleBars);
  }, [seriesKeys, bars, visibleBars, rules]);
  const latestIndicators = confirmedIndicators;
  const firstVisible = visibleBars[0]?.x;
  const chartTrades = useMemo(() => trades.filter(t =>
    t.createdAtIST >= firstVisible && t.createdAtIST <= (visibleBars.at(-1)?.x ?? 0) + 59999
  ), [trades, firstVisible, visibleBars]);

  const pendingStopLoss = activeStopLoss != null && position === "LONG"
    ? [{ id: "live-stop-loss", side: "SELL", stop_trigger_price: activeStopLoss }]
    : [];

  let stockChgVal = companyInfo?.chg || 0;
  let stockChgPct = companyInfo?.chgPct || 0;
  if (companyInfo?.prevClose && ltp > 0) {
      stockChgVal = ltp - companyInfo.prevClose;
      stockChgPct = (stockChgVal / companyInfo.prevClose) * 100;
  }

  return (
    <div className="studio-live-screen" style={{ display: "flex", flexDirection: "column", position: "absolute", inset: 0, background: "var(--s-bg)", zIndex: 9999 }}>

      {/* ── Portfolio Header ────────────────────────────────────────────────── */}
      <div style={{ padding: "8px 16px 0", background: "var(--pb-soft, #f9fafb)", flexShrink: 0 }}>
        {/* ── Stock-page style header card ── */}
        {(() => {
          const liveTotalCap = cash + (position === "LONG" ? investedQty * ltp : 0);
          const livePnlVal = liveTotalCap - Number(allocatedCapital || 0);
          const livePnlPct = Number(allocatedCapital) ? (livePnlVal / Number(allocatedCapital)) * 100 : 0;
          
          const isStockNeg = stockChgVal < 0;

          const formattedSym = symbol.replace(".NS", "").replace(".BO", "");
          const displayName = companyInfo?.name || formattedSym;
          const exchange = companyInfo?.exchange || (symbol.endsWith('.BO') ? 'BSE' : 'NSE');

          const StatItem = ({ label, value, color }: { label: string; value: string; color?: string }) => (
            <div className="stat-item">
              <span className="stat-label">{label}</span>
              <span className="stat-value" style={{ color: color || 'var(--stock-text)', fontVariantNumeric: 'tabular-nums', minWidth: '80px', display: 'inline-block' }}>{value}</span>
            </div>
          );

          return (
            <div className="stock-header" style={{ marginBottom: 0, animation: 'none', borderRadius: '12px', padding: '12px 16px' }}>
              {/* ── Top Row ── */}
              <div className="stock-header-top">
                <div className="stock-header-title-area">
                  <div style={{ position: 'relative' }}>
                    <StockLogo
                      symbol={symbol}
                      name={companyInfo?.name}
                      className="stock-logo"
                      fallbackToAvatar={true}
                      style={{ width: '3.5rem', height: '3.5rem' }}
                    />
                    {/* Live pulse dot */}
                    <div style={{ position: 'absolute', bottom: -3, right: -3, width: 12, height: 12 }}>
                      <div style={{ position: 'absolute', inset: 0, borderRadius: '50%', background: '#22c55e', border: '2px solid #fff' }} />
                      <div style={{ position: 'absolute', inset: '-3px', borderRadius: '50%', background: 'rgba(34,197,94,0.25)', animation: 'pulse 2s infinite' }} />
                    </div>
                  </div>
                  <div className="stock-title-info">
                    <div className="stock-name-row">
                      <h1 className="company-name">{displayName}</h1>
                      <button className="bookmark-btn"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" /></svg></button>
                    </div>
                    <div className="stock-symbol-row">
                      <span className="symbol-text">{formattedSym}</span>
                      <span className="dot-separator">•</span>
                      <span className="exchange-text"><span className="exchange-icon">⬘</span> {exchange}</span>
                    </div>
                  </div>
                </div>

                {editingConditions && <div role="dialog" aria-modal="true" aria-label="Session conditions"
                  style={{position:"fixed",inset:0,zIndex:10000,background:"#0009",display:"grid",placeItems:"center"}}>
                  <div style={{background:"var(--s-card)",color:"var(--s-text)",width:"min(900px,94vw)",maxHeight:"90vh",overflow:"auto",padding:24,borderRadius:16}}>
                    <h2>Session conditions</h2>
                    <p>Changes apply to this running session at the next candle close. Your saved strategy stays unchanged.</p>
                    <h3>Buy conditions</h3><RecursiveBuilder dslString={editBuy} onChange={setEditBuy}/>
                    <h3>Sell conditions</h3><RecursiveBuilder dslString={editSell} onChange={setEditSell}/>
                    <p role="status">{conditionsStatus}</p>
                    <button className="action-btn secondary" disabled={conditionsBusy} onClick={() => setEditingConditions(false)}>Cancel</button>
                    <button className="action-btn secondary" disabled={conditionsBusy} onClick={applyConditions}>{conditionsBusy ? "Applying…" : "Apply to session"}</button>
                  </div>
                </div>}
                {conditionsStatus && !editingConditions && <span role="status">{conditionsStatus}</span>}
                {/* Action buttons — top right */}
                <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
                  <button className="action-btn secondary" disabled={!activeSessionId || conditionsBusy || isStopping} onClick={editConditions}>Edit conditions</button>
                  <button
                    onClick={() => setShowLiveLedger(prev => !prev)}
                    className="action-btn"
                    style={{ fontSize: '12px', padding: '8px 14px' }}
                  >
                    {showLiveLedger ? 'Hide Ledger' : `Trade Ledger (${trades.length})`}
                  </button>
                  <button
                    onClick={async () => {
                      if (isStopping) return;
                      setIsStopping(true);
                      try {
                        const response = await fetch(ALGO_API_URL + '/live/stop', {
                          method: 'POST', credentials: 'include',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({sessionId: activeSessionId})
                        });
                        const result = await response.json().catch(() => ({}));
                        if (!response.ok || !result.success) {
                          throw new Error(formatAlertError(result.error || result.detail || result, 'Stop failed'));
                        }
                        window.dispatchEvent(new CustomEvent('wallet-refetch'));
                        onClose();
                        // 3. Refresh sidebar to remove stopped session
                        setTimeout(() => {
                          fetch(`${ALGO_API_URL}/live/sessions`, { credentials: 'include' })
                            .then(r => r.json())
                            .then(d => { if (d?.sessions) window.dispatchEvent(new CustomEvent('sessions-updated', { detail: d.sessions })); })
                            .catch(() => { });
                        }, 500);
                      } catch (e) { window.alert(formatAlertError(e, 'Stop failed')); }
                      finally { setIsStopping(false); }
                    }}
                    disabled={isStopping}
                    style={{ padding: '8px 20px', background: isStopping ? '#9ca3af' : '#dc2626', color: '#fff', border: 'none', borderRadius: '999px', fontWeight: 700, fontSize: '13px', cursor: isStopping ? 'wait' : 'pointer', transition: 'all 0.2s' }}
                  >
                    {isStopping ? 'Stopping...' : 'Stop Live'}
                  </button>
                </div>
              </div>

              {/* ── Bottom Row ── */}
              <div className="stock-header-bottom">
                {/* Price area */}
                <div className="stock-price-area">
                  <div className="price-row">
                    <span className="price" style={{ fontVariantNumeric: 'tabular-nums', minWidth: '140px' }}>₹{ltp.toFixed(2)}</span>
                    <span className={`change ${isStockNeg ? 'negative' : 'positive'}`}>
                      {isStockNeg ? '▼ ' : '▲ '}{Math.abs(stockChgVal).toFixed(2)} ({Math.abs(stockChgPct).toFixed(2)}%)
                    </span>
                  </div>
                  <div className="timestamp-row">
                    <span className="timestamp">{lastTick ? new Date(lastTick).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', second: '2-digit' }) + ' IST' : 'Waiting for tick'}</span>
                    <span className="dot-separator">•</span>
                    <span className="market-state">{disconnected ? "Feed disconnected" : marketSpeed ? `Simulated market · ${marketSpeed}×` : lastTick ? "Live Session Active" : "Connecting"}</span>
                  </div>
                </div>

                {/* Stats area — right side */}
                <div className="stock-stats-area">
                  <StatItem label="Budget" value={`₹${Number(allocatedCapital || 0).toLocaleString('en-IN')}`} />
                  <StatItem label="Cash" value={`₹${cash.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`} />
                  <StatItem label="Invested" value={invested > 0 ? `₹${invested.toLocaleString('en-IN', { maximumFractionDigits: 2 })}` : '₹0'} />
                  <StatItem label="Trades" value={String(Math.floor(trades.length / 2))} />
                  <StatItem label="P&L" value={`${livePnlVal >= 0 ? '+' : ''}₹${Math.abs(livePnlVal).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`} color={livePnlVal >= 0 ? 'var(--stock-green)' : 'var(--stock-red)'} />
                  <StatItem label="P&L %" value={`${livePnlPct >= 0 ? '+' : ''}${livePnlPct.toFixed(2)}%`} color={livePnlPct >= 0 ? 'var(--stock-green)' : 'var(--stock-red)'} />
                </div>
              </div>

              {/* ── Indicators & Signals bar ── */}
              {(Object.keys(latestIndicators).length > 0) && (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingTop: '6px', borderTop: '1px solid var(--stock-border)', marginTop: '2px' }}>
                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                    <small>Last close</small>
                    {liveIndicatorSeries.map(series => {
                      const key = series.key;
                      const val = latestIndicators[key];
                      if (!Number.isFinite(val)) return null;
                      const color = series?.color ?? "#3b82f6";
                      return (
                        <div key={key} style={{ display: 'flex', alignItems: 'center', gap: 4, background: `${color}15`, border: `1px solid ${color}35`, borderRadius: 6, padding: '2px 8px' }}>
                          <span style={{ fontSize: 10, fontWeight: 600, color, textTransform: 'uppercase' }}>{series?.label ?? key}</span>
                          <span style={{ fontSize: 11, fontWeight: 700, color, fontVariantNumeric: 'tabular-nums' }}>{(val as number).toFixed(2)}</span>
                        </div>
                      );
                    })}
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '2px 8px', borderRadius: 6, fontSize: 10, fontWeight: 700, background: signals.BUY ? 'rgba(5,150,105,0.08)' : 'var(--pb-hover, #f3f4f6)', color: signals.BUY ? 'var(--stock-green)' : 'var(--pb-muted, #9ca3af)', border: `1px solid ${signals.BUY ? 'rgba(5,150,105,0.25)' : 'var(--pb-edge, #e5e7eb)'}` }}>
                      <span style={{ background: signals.BUY ? 'var(--stock-green)' : 'var(--pb-edge, #d1d5db)', color: '#fff', padding: '1px 5px', borderRadius: 4, fontSize: 8 }}>B</span>
                      {rules?.buyLabel ?? "Buy rule"}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '2px 8px', borderRadius: 6, fontSize: 10, fontWeight: 700, background: signals.SELL ? 'rgba(220,38,38,0.08)' : 'var(--pb-hover, #f3f4f6)', color: signals.SELL ? 'var(--stock-red)' : 'var(--pb-muted, #9ca3af)', border: `1px solid ${signals.SELL ? 'rgba(220,38,38,0.25)' : 'var(--pb-edge, #e5e7eb)'}` }}>
                      <span style={{ background: signals.SELL ? 'var(--stock-red)' : 'var(--pb-edge, #d1d5db)', color: '#fff', padding: '1px 5px', borderRadius: 4, fontSize: 8 }}>S</span>
                      {rules?.sellLabel ?? "Sell rule"}
                    </div>
                  </div>
                </div>
              )}
            </div>
          );
        })()}
      </div>{/* Maximized Graph below */}
      <div style={{ flex: 1, position: "relative", overflow: "hidden", padding: "8px" }}>
        {visibleBars.length === 0 ? (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: "100%", color: "var(--s-text-muted)", fontSize: 16 }}>{disconnected ? "Feed disconnected. Check active sessions before restarting." : "Waiting for session data · 09:15 - 15:30 IST"}</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'row', height: '100%', minHeight: 0 }}>
            {/* Chart Area */}
            <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden", borderRadius: "12px", border: "1px solid var(--s-border)", background: "var(--s-card)", minWidth: 0 }}>
              {bars.length > 0 && (
                <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "6px 16px", padding: "9px 16px", borderBottom: "1px solid var(--s-border)", fontSize: 12, color: "var(--s-text)" }}>
                  <strong>09:15 - 15:30 IST · {interval} live candles</strong>
                  {nextBar && <span>Next candle · {nextBar} IST</span>}
                  {liveIndicatorSeries.map(s => (
                    <span key={s.key} style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                      <i style={{ width: 14, borderTop: '2px ' + (s.key.startsWith("Threshold_") ? "dashed " : "solid ") + s.color }} />
                      {s.label}
                      {!s.key.startsWith("Threshold_") && <span style={{ color: "var(--s-text-muted)" }}>
                        {s.values.length > 1 ? s.values.length + " pts" : s.values.length ? "1 point" : "Waiting for data"}
                      </span>}
                    </span>
                  ))}
                  <span style={{ color: "var(--s-text-muted)" }}>{bars.at(-1)?.preview ? "Last point is a preview · Signals on candle close" : "Indicators from closed candles"}</span>
                </div>
              )}
              <div style={{ flex: 1, position: "relative" }}>
                <AlgoBacktestChart
                  liveBars
                  indicatorSeries={liveIndicatorSeries}
                  lineData={visibleBars}
                  timeframe={interval || "1M"}
                  marketState="REGULAR"
                  percent={stockChgPct.toString()}
                  trades={chartTrades}
                  pendingSL={pendingStopLoss}
                  activeTrade={null}
                />
              </div>
            </div>

            {/* Trades Side */}
            <div className={`studio-trades-side ${showLiveLedger ? 'open' : 'collapsed'}`}>
              <div className="studio-trades-section">
                <div className="studio-trades-title">Live Trade Ledger <span style={{ color: "var(--s-text-muted)", fontSize: 11 }}>({trades.length} executions)</span></div>
                {trades.length === 0 ? (
                  <div style={{ color: "var(--s-text-muted)", fontSize: 12, padding: "10px 0", marginTop: "16px" }}>Waiting for the first live execution...</div>
                ) : (
                  <div className="studio-trade-timeline">
                    {trades.map((t: any, index: number) => (
                      <div key={`${t.createdAtIST}-${index}`} className="studio-timeline-item">
                        <div className={`studio-timeline-node ${(t.side || "").toLowerCase()}`} />
                        <div className="studio-timeline-content">
                          <div className="studio-tl-header"><span className={`studio-tl-badge ${(t.side || "").toLowerCase()}`}>{t.side}</span><span className="studio-tl-date">{new Date(t.createdAtIST).toLocaleString()}</span></div>
                          <div className="studio-tl-body"><div className="studio-tl-stat"><span className="studio-tl-lbl">Price</span><span className="studio-tl-val">INR {Number(t.pricePerShare).toFixed(2)}</span></div><div className="studio-tl-stat"><span className="studio-tl-lbl">Shares</span><span className="studio-tl-val">{t.quantity}</span></div>{t.pnl != null && <div className="studio-tl-stat"><span className="studio-tl-lbl">P&amp;L</span><span className={`studio-tl-val ${t.pnl >= 0 ? "green" : "red"}`}>{t.pnl >= 0 ? "+" : ""}INR {Number(t.pnl).toFixed(2)}</span></div>}</div>
                          {t.reason && <div className="studio-tl-reason">{t.reason}</div>}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default function PaperBullStudio() {
  const navigate = useNavigate();

  const [tickers, setTickers] = useState<string[]>(['^BSESN', '^NSEI']);
  const [stockNames, setStockNames] = useState<Record<string, string>>({});
  const fetchedStockNamesRef = useRef<Set<string>>(new Set());
  const [searchInput, setSearchInput] = useState('');
  const [suggestions, setSuggestions] = useState<any[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [isSearchOverlayOpen, setIsSearchOverlayOpen] = useState(false);
  const HOST = import.meta.env.VITE_HOST_ADDRESS || "";
  const [startDate, setStartDate] = useState('2023-01-01');
  const [startTime, setStartTime] = useState('09:15');
  const [endDate, setEndDate] = useState('2024-01-01');
  const [endTime, setEndTime] = useState('15:30');
  const [timeframe, setTimeframe] = useState('1D');
  const [capital, setCapital] = useState(100000);
  const [stopLossPct, setStopLossPct] = useState(5.0);
  const [stopLossType, setStopLossType] = useState('none');
  const [datePreset, setDatePreset] = useState('1Y');
  const [capitalPreset, setCapitalPreset] = useState('1L');
  const [stockCategory, setStockCategory] = useState('Popular');
  const [loadBenchmarkIndex, setLoadBenchmarkIndex] = useState(true);
  const [dslTab, setDslTab] = useState('visual');
  const [showBuilderModal, setShowBuilderModal] = useState(false);
  const [showConfigModal, setShowConfigModal] = useState(false);
  const [selectedChartTicker, setSelectedChartTicker] = useState<string>('');
  const [replayPnl, setReplayPnl] = useState<number | null>(null);
  const [hoveredTrade, setHoveredTrade] = useState<any>(null);
  const [savedStrategies, setSavedStrategies] = useState<any[]>([]);
  const [isLoadingStrategies, setIsLoadingStrategies] = useState(true);
  const [activeSessions, setActiveSessions] = useState<any[]>([]);
  const [isLoadingSessions, setIsLoadingSessions] = useState(true);
  const [joinedSession, setJoinedSession] = useState<any>(null);

  const [isSavingStrategy, setIsSavingStrategy] = useState(false);
  const [strategyName, setStrategyName] = useState('My Custom Strategy');
  const [showSaveModal, setShowSaveModal] = useState(false);
  const [saveStatus, setSaveStatus] = useState<{ message: string, type: 'success' | 'error' | '' }>({ message: '', type: '' });
  const [activeTab, setActiveTab] = useState<'setup' | 'strategy' | 'results'>('setup');
  const [isSidebarOpen, setIsSidebarOpen] = useState(() => !matchMedia("(max-width: 900px)").matches);
  useEffect(() => {
    const compact = matchMedia("(max-width: 900px)");
    const onResize = () => setIsSidebarOpen(!compact.matches);
    compact.addEventListener("change", onResize);
    return () => compact.removeEventListener("change", onResize);
  }, []);
  const [showTradeLedger, setShowTradeLedger] = useState(false);

  const [showDeployModal, setShowDeployModal] = useState(false);
  const [isDeploying, setIsDeploying] = useState(false);
  const [algoCapital, setAlgoCapital] = useState<string>('50000');
  const [userBalance, setUserBalance] = useState<number>(0);
  // Always deploy strategies on the live market feed.

  const getDisplayStockName = (sym?: string) => {
    if (!sym) return '';
    return stockNames[sym] || INDEX_NAMES[sym] || cleanStockSymbol(sym);
  };

  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => { isMountedRef.current = false; };
  }, []);

  useEffect(() => {
    const fetchBalance = async () => {
      try {
        const res = await fetch(`${HOST}/api/getBalance/getBalance`, { credentials: "include" });
        if (res.ok) {
          const data = await res.json();
          setUserBalance(data.cash || 0);
        }
      } catch (e) {
        console.error("Failed to fetch balance", e);
      }
    };
    fetchBalance();
  }, [HOST]);

  useEffect(() => {
    const refetchBalance = async () => {
      try {
        const res = await fetch(`${HOST}/api/getBalance/getBalance`, { credentials: 'include' });
        if (res.ok) {
          const data = await res.json();
          setUserBalance(data.cash || 0);
        }
      } catch (e) { console.error('Failed to refetch balance', e); }
    };
    window.addEventListener('wallet-refetch', refetchBalance);
    return () => window.removeEventListener('wallet-refetch', refetchBalance);
  }, [HOST]);

  const handleDatePresetChange = (p: string) => {
    setDatePreset(p);
    if (p === 'Custom') return;
    const end = new Date();
    const start = new Date();
    if (p === '1M') start.setMonth(end.getMonth() - 1);
    else if (p === '3M') start.setMonth(end.getMonth() - 3);
    else if (p === '6M') start.setMonth(end.getMonth() - 6);
    else if (p === '1Y') start.setFullYear(end.getFullYear() - 1);
    else if (p === '3Y') start.setFullYear(end.getFullYear() - 3);

    setEndDate(end.toISOString().split('T')[0]);
    setStartDate(start.toISOString().split('T')[0]);
  };

  const getCategoryTickers = (cat: string) => {
    switch (cat) {
      case 'Indices':
        return [
          { symbol: '^NSEI', label: 'NIFTY 50' },
          { symbol: '^NSEBANK', label: 'BANKNIFTY' },
          { symbol: '^CNXIT', label: 'NIFTY IT' },
          { symbol: '^BSESN', label: 'SENSEX' }
        ];
      case 'Large Cap':
        return [
          { symbol: 'RELIANCE.NS', label: 'RELIANCE' },
          { symbol: 'TCS.NS', label: 'TCS' },
          { symbol: 'INFY.NS', label: 'INFY' },
          { symbol: 'HDFCBANK.NS', label: 'HDFC' },
          { symbol: 'ICICIBANK.NS', label: 'ICICIBANK' },
          { symbol: 'TATAMOTORS.NS', label: 'TATAMOTORS' }
        ];
      case 'Mid Cap':
        return [
          { symbol: 'PERSISTENT.NS', label: 'PERSISTENT' },
          { symbol: 'COFORGE.NS', label: 'COFORGE' },
          { symbol: 'MPHASIS.NS', label: 'MPHASIS' },
          { symbol: 'KPITTECH.NS', label: 'KPITTECH' },
          { symbol: 'TRENT.NS', label: 'TRENT' }
        ];
      case 'Small Cap':
        return [
          { symbol: 'SUZLON.NS', label: 'SUZLON' },
          { symbol: 'POKARNA.NS', label: 'POKARNA' },
          { symbol: 'CYIENT.NS', label: 'CYIENT' }
        ];
      case 'Sector ETFs':
        return [
          { symbol: 'NIFTYBEES.NS', label: 'NIFTYBEES' },
          { symbol: 'BANKBEES.NS', label: 'BANKBEES' },
          { symbol: 'GOLDBEES.NS', label: 'GOLDBEES' },
          { symbol: 'ITBEES.NS', label: 'ITBEES' }
        ];
      default: // Popular
        return [
          { symbol: '^NSEI', label: 'NIFTY 50' },
          { symbol: '^NSEBANK', label: 'BANKNIFTY' },
          { symbol: 'RELIANCE.NS', label: 'RELIANCE' },
          { symbol: 'TCS.NS', label: 'TCS' },
          { symbol: 'INFY.NS', label: 'INFY' },
          { symbol: 'HDFCBANK.NS', label: 'HDFC' }
        ];
    }
  };
  const location = useLocation();
  const saveInFlight = useRef(false);
  const [loadedStrategyId, setLoadedStrategyId] = useState<string | null>(null);
  const [saveAsMode, setSaveAsMode] = useState<boolean>(false);
  const [buyDsl, setBuyDsl] = useState(`{
  "operator": "AND",
  "conditions": [
    {
      "indicator": "EMA",
      "params": { "period": 20 },
      "comparison": ">",
      "value": {
        "indicator": "EMA",
        "params": { "period": 50 }
      }
    },
    {
      "indicator": "RSI",
      "params": { "period": 14 },
      "comparison": ">",
      "value": 40
    }
  ]
}`);
  const [sellDsl, setSellDsl] = useState(`{
  "operator": "OR",
  "conditions": [
    {
      "indicator": "EMA",
      "params": { "period": 20 },
      "comparison": "<",
      "value": {
        "indicator": "EMA",
        "params": { "period": 50 }
      }
    },
    {
      "indicator": "RSI",
      "params": { "period": 14 },
      "comparison": ">",
      "value": 75
    }
  ]
}`);
  const [isRunning, setIsRunning] = useState(false);
  const [results, setResults] = useState<any>(null);

  useEffect(() => {
    if (!HOST) return;
    const candidates = new Set<string>([
      ...tickers,
      ...(selectedChartTicker ? [selectedChartTicker] : []),
      ...(results?.stock_reports || []).map((r: any) => r?.ticker).filter(Boolean),
      ...activeSessions.map((s: any) => s?.symbol).filter(Boolean),
    ]);
    candidates.forEach((sym) => {
      if (!sym || INDEX_NAMES[sym] || fetchedStockNamesRef.current.has(sym)) return;
      fetchedStockNamesRef.current.add(sym);
      fetch(`${HOST}/api/stocks/${encodeURIComponent(sym)}/quote`, { credentials: 'include' })
        .then(r => (r.ok ? r.json() : null))
        .then(d => {
          if (!isMountedRef.current || !d) return;
          const name = d?.longName || d?.shortName || d?.companyName || d?.name || null;
          if (name) {
            setStockNames(prev => (prev[sym] === name ? prev : { ...prev, [sym]: name }));
          }
        })
        .catch(() => {
          fetchedStockNamesRef.current.delete(sym);
        });
    });
  }, [HOST, tickers, selectedChartTicker, results, activeSessions]);

  useEffect(() => {
    if (results?.stock_reports) {
      const activeReport = results.stock_reports.find((r: any) => r.ticker === selectedChartTicker) || results.stock_reports[0];
      if (activeReport?.trade_log?.length > 0) {
        const firstTrade = activeReport.trade_log[0];
        setHoveredTrade({
          x: new Date(firstTrade.date).getTime(),
          y: firstTrade.price,
          side: firstTrade.type === 'BUY' ? 'BUY' : 'SELL',
          quantity: firstTrade.shares || 1,
          pnl: firstTrade.pnl,
          reason: firstTrade.reason,
          originalIndex: 0
        });
      } else {
        setHoveredTrade(null);
      }
    }
  }, [results, selectedChartTicker]);

  // Auto-navigate to results tab when results arrive
  useEffect(() => {
    if (results) setActiveTab('results');
  }, [results]);


  const loadTemplate = (name: string) => {
    let b = "";
    let s = "";
    if (name === "RSI_EMA") {
      b = `{\n  "operator": "AND",\n  "conditions": [\n    {\n      "indicator": "RSI",\n      "params": { "period": 14 },\n      "comparison": "<",\n      "value": 30\n    },\n    {\n      "indicator": "EMA",\n      "params": { "period": 20 },\n      "comparison": ">",\n      "value": { "indicator": "EMA", "params": { "period": 50 } }\n    }\n  ]\n}`;
      s = `{\n  "operator": "OR",\n  "conditions": [\n    {\n      "indicator": "RSI",\n      "params": { "period": 14 },\n      "comparison": ">",\n      "value": 70\n    }\n  ]\n}`;
    } else if (name === "MACD_CROSS") {
      b = `{\n  "operator": "AND",\n  "conditions": [\n    {\n      "indicator": "MACD",\n      "params": { "fast": 12, "slow": 26, "signal": 9, "column": "macd" },\n      "comparison": ">",\n      "value": { "indicator": "MACD", "params": { "fast": 12, "slow": 26, "signal": 9, "column": "macd_signal" } }\n    }\n  ]\n}`;
      s = `{\n  "operator": "AND",\n  "conditions": [\n    {\n      "indicator": "MACD",\n      "params": { "fast": 12, "slow": 26, "signal": 9, "column": "macd" },\n      "comparison": "<",\n      "value": { "indicator": "MACD", "params": { "fast": 12, "slow": 26, "signal": 9, "column": "macd_signal" } }\n    }\n  ]\n}`;
    } else if (name === "BOLLINGER") {
      b = `{\n  "operator": "AND",\n  "conditions": [\n    {\n      "indicator": "Close",\n      "params": {},\n      "comparison": "<",\n      "value": { "indicator": "BOLLINGER", "params": { "period": 20, "std_dev": 2.0, "column": "lower" } }\n    }\n  ]\n}`;
      s = `{\n  "operator": "AND",\n  "conditions": [\n    {\n      "indicator": "Close",\n      "params": {},\n      "comparison": ">",\n      "value": { "indicator": "BOLLINGER", "params": { "period": 20, "std_dev": 2.0, "column": "upper" } }\n    }\n  ]\n}`;
    }
    setBuyDsl(b);
    setSellDsl(s);
  };

  const copyToClipboard = () => {
    navigator.clipboard.writeText("// BUY LOGIC\n" + buyDsl + "\n\n// SELL LOGIC\n" + sellDsl);
    alert("Strategy JSON copied to clipboard!");
  };

  const handleBuyDslChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setBuyDsl(e.target.value);
  };
  const handleSellDslChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setSellDsl(e.target.value);
  };




  // Fetch active sessions once on mount and whenever the tab becomes visible
  const fetchActiveSessions = () => {
    fetch(`${ALGO_API_URL}/live/sessions`, { credentials: 'include' })
      .then(res => res.json())
      .then(data => { if (data?.sessions) setActiveSessions(data.sessions); })
      .catch(() => { })
      .finally(() => setIsLoadingSessions(false));
  };
  useEffect(() => {
    fetchActiveSessions();
    const onVisible = () => { if (document.visibilityState === 'visible') fetchActiveSessions(); };
    document.addEventListener('visibilitychange', onVisible);
    // Also update sidebar when a session is stopped from LiveStudioGraph
    const onSessionsUpdated = (e: Event) => {
      const evt = e as CustomEvent;
      if (Array.isArray(evt.detail)) setActiveSessions(evt.detail);
    };
    window.addEventListener('sessions-updated', onSessionsUpdated);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('sessions-updated', onSessionsUpdated);
    };
  }, []);

  useEffect(() => {
    fetch(`${HOST}/api/paperbull/strategies`, { credentials: 'include' })
      .then(res => res.json())
      .then(data => {
        if (Array.isArray(data)) setSavedStrategies(current => [
          ...current, ...data.filter(item => !current.some(saved => saved._id === item._id))
        ]);
      })
      .catch(console.error)
      .finally(() => setIsLoadingStrategies(false));
  }, [HOST]);


  const handleJoinSession = (session: any) => {
    setJoinedSession(session);
  };

  const handleSaveStrategyPrompt = (asNew: boolean = false) => {
    setSaveStatus({ message: '', type: '' });
    if (!asNew && loadedStrategyId) {
      // Direct save
      executeSaveStrategy(strategyName, false);
    } else {
      setSaveAsMode(asNew);
      setShowSaveModal(true);
    }
  };

  const executeSaveStrategy = async (nameToSave: string, asNew: boolean) => {
    if (saveInFlight.current) return;
    if (!nameToSave.trim()) {
      setSaveStatus({ message: 'Please enter a strategy name.', type: 'error' });
      return;
    }

    // Check if duplicate name (only when creating new)
    if (asNew && savedStrategies.some(s => s.name.toLowerCase() === nameToSave.trim().toLowerCase())) {
      setSaveStatus({ message: 'A strategy with this name already exists. Please choose another name.', type: 'error' });
      return;
    }

    saveInFlight.current = true;
    setIsSavingStrategy(true);
    setSaveStatus({ message: '', type: '' });
    try {
      const payload = {
        name: nameToSave.trim(),
        buyDsl,
        sellDsl,
        startDate,
        startTime,
        endDate,
        endTime,
        timeframe,
        capital,
        tickers,
        stopLossPct,
        stopLossType
      };

      const isUpdate = !asNew && loadedStrategyId;
      const saved = await persistStrategy(HOST, payload, isUpdate ? loadedStrategyId : null);
      setLoadedStrategyId(saved._id);
      setStrategyName(payload.name);
      setSavedStrategies(current => {
        const previous = current.find(s => s._id === saved._id);
        return [{ ...previous, ...saved }, ...current.filter(s => s._id !== saved._id)];
      });
      setShowSaveModal(false);
      setSaveStatus({ message: isUpdate ? 'Strategy updated successfully!' : 'Strategy saved successfully!', type: 'success' });
    } catch (err) {
      setSaveStatus({ message: err.message || 'Failed to save strategy', type: 'error' });
    } finally {
      saveInFlight.current = false;
      setIsSavingStrategy(false);
    }
  };

  const loadSavedStrategy = (strat: any) => {
    setLoadedStrategyId(strat._id || null);
    setStrategyName(strat.name || 'Loaded Strategy');
    for (const [rules, setRules] of [[strat.buyDsl, setBuyDsl], [strat.sellDsl, setSellDsl]]) {
      if (rules != null) setRules(typeof rules === 'string' ? rules : JSON.stringify(rules, null, 2));
    }
    setResults(null);
    setSaveStatus({ message: '', type: '' });
    if (strat.startDate != null) setStartDate(strat.startDate);
    if (strat.startTime != null) setStartTime(strat.startTime);
    if (strat.endDate != null) setEndDate(strat.endDate);
    if (strat.endTime != null) setEndTime(strat.endTime);
    if (strat.timeframe != null) setTimeframe(strat.timeframe);
    if (strat.capital != null) setCapital(strat.capital);
    if (Array.isArray(strat.tickers)) setTickers(strat.tickers);
    if (strat.stopLossPct != null) setStopLossPct(strat.stopLossPct);
    if (strat.stopLossType != null) setStopLossType(strat.stopLossType);
  };

  useEffect(() => {
    const draft = location.state?.strategy;
    if (draft?.config) {
      loadSavedStrategy({ ...draft.config, _id: draft._id });
      setActiveTab('strategy');
    }
  }, [location.key]);

  useEffect(() => {
    const q = searchInput.trim();
    if (!q) {
      setSuggestions([]);
      setShowSuggestions(false);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`${HOST}/api/search/search?q=${encodeURIComponent(q)}`);
        const data = await res.json();
        if (data && Array.isArray(data.results)) {
          setSuggestions(data.results.slice(0, 6));
        } else if (Array.isArray(data)) {
          setSuggestions(data.slice(0, 6));
        } else {
          setSuggestions([]);
        }
        setShowSuggestions(true);
      } catch (err) {
        console.error(err);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [searchInput, HOST]);

  const handleToggleTicker = (sym: string) => {
    let cleanSym = sym.trim().toUpperCase();
    const indexAliases: Record<string, string> = {
      "NIFTY 50": "^NSEI",
      "NIFTY": "^NSEI",
      "SENSEX": "^BSESN",
      "BANK NIFTY": "^NSEBANK",
      "BANKNIFTY": "^NSEBANK",
      "NIFTY IT": "^CNXIT",
      "FINNIFTY": "^CNXFIN"
    };
    if (indexAliases[cleanSym]) {
      cleanSym = indexAliases[cleanSym];
    } else if (!cleanSym.endsWith('.NS') && !cleanSym.endsWith('.BO') && !cleanSym.startsWith('^')) {
      cleanSym = `${cleanSym}.NS`;
    }

    if (tickers.includes(cleanSym)) {
      setTickers(prev => prev.filter(t => t !== cleanSym));
    } else {
      setTickers(prev => [...prev, cleanSym]);
    }
  };

  const handleSelectSuggestion = (sym: string, name?: string) => {
    const cleanSym = sym.trim().toUpperCase();
    const resolvedSym = (!cleanSym.endsWith('.NS') && !cleanSym.endsWith('.BO') && !cleanSym.startsWith('^'))
      ? `${cleanSym}.NS`
      : cleanSym;
    if (name) {
      setStockNames(prev => ({ ...prev, [resolvedSym]: name, [cleanSym]: name }));
    }
    handleToggleTicker(sym);
    setSearchInput('');
    setShowSuggestions(false);
  };

  const INDICES: Record<string, string> = {
    "NIFTY 50": "^NSEI",
    "BANK NIFTY": "^NSEBANK",
    "NIFTY IT": "^CNXIT",
    "SENSEX": "^BSESN"
  };

  const handleLoadIndex = (indexName: string) => {
    const indexSymbol = INDICES[indexName];
    if (indexSymbol) {
      if (tickers.includes(indexSymbol)) {
        setTickers(prev => prev.filter(t => t !== indexSymbol));
      } else {
        setTickers(prev => [...prev, indexSymbol]);
      }
    }
  };

  const handleAddTicker = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && searchInput.trim()) {
      handleToggleTicker(searchInput.trim());
      setSearchInput('');
    }
  };

  const handleRemoveTicker = (tickerToRemove: string) => {
    setTickers(tickers.filter(t => t !== tickerToRemove));
  };



  const handleRunOnChart = async () => {
    setIsRunning(true);
    try {
      let parsedBuy = {};
      let parsedSell = {};
      try {
        parsedBuy = JSON.parse(buyDsl);
        parsedSell = JSON.parse(sellDsl);
      } catch (err) {
        alert("Invalid JSON in DSL editor!");
        setIsRunning(false);
        return;
      }

      const payload = {
        ticker: tickers.join(','),
        start_date: startDate,
        end_date: endDate,
        buy_strategy: parsedBuy,
        sell_strategy: parsedSell,
        initial_capital: Number(capital),
        stop_loss_pct: stopLossType === 'none' ? 0 : stopLossPct / 100.0,
        stop_loss_type: stopLossType,
        timeframe: timeframe
      };

      const res = await fetch(`${ALGO_API_URL}/evaluate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      const data = await res.json();
      setResults(data);
      if (data && data.stock_reports && data.stock_reports.length > 0) {
        setSelectedChartTicker(data.stock_reports[0].ticker);
      }
    } catch (error) {
      console.error("Failed to run evaluation:", error);
    } finally {
      setIsRunning(false);
    }
  };


  const renderConfigCards = () => (
    <div className="tailwind-scope w-full">
      <style>
        {`
          :where(.tailwind-scope *), :where(.tailwind-scope ::before), :where(.tailwind-scope ::after) {
            box-sizing: border-box;
            border-style: solid;
            border-width: 0;
          }
          :where(.tailwind-scope button) {
            background-color: transparent;
            background-image: none;
            padding: 0;
            line-height: inherit;
            color: inherit;
            cursor: pointer;
          }
        `}
      </style>
      <main className="grid grid-cols-1 lg:grid-cols-2 gap-4 pb-2 w-full">
        {/* CARD 1: Backtest Parameters */}
        <section className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 flex flex-col gap-4 w-full">

          {/* Card Header */}
          <div className="flex items-start justify-between">
            <div className="flex items-start gap-3">
              <div className="w-8 h-8 rounded-full bg-brand-50 flex items-center justify-center text-brand-600">
                <i className="fa-solid fa-chart-simple text-sm"></i>
              </div>
              <div>
                <h2 className="text-lg font-bold text-slate-900">1. Backtest Parameters</h2>
                <p className="text-xs text-slate-500">Configure dates, capital, and benchmark index</p>
              </div>
            </div>
            <div className="relative group z-50">
              <button className="flex items-center gap-2 px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-[10px] font-semibold hover:bg-slate-50 transition-colors">
                <i className="fa-solid fa-layer-group text-slate-400"></i> Load Preset <i className="fa-solid fa-chevron-down text-[8px] text-slate-400"></i>
              </button>
              <div className="absolute right-0 mt-1 w-56 bg-white border border-slate-200 rounded-xl shadow-xl opacity-0 invisible group-hover:opacity-100 group-hover:visible transition-all py-2">
                <div className="px-3 py-1 text-[9px] font-bold text-slate-400 uppercase tracking-wider">Quick Templates</div>
                <button onClick={() => loadTemplate('RSI_EMA')} className="w-full text-left px-4 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 hover:text-brand-600 transition-colors">ðŸ“ˆ RSI + EMA</button>
                <button onClick={() => loadTemplate('MACD_CROSS')} className="w-full text-left px-4 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 hover:text-brand-600 transition-colors">ðŸ“Š MACD Crossover</button>
                <button onClick={() => loadTemplate('BOLLINGER')} className="w-full text-left px-4 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 hover:text-brand-600 transition-colors">ðŸŒŠ Bollinger Bands</button>

                {savedStrategies.length > 0 && (
                  <>
                    <div className="border-t border-slate-100 my-2"></div>
                    <div className="px-3 py-1 text-[9px] font-bold text-slate-400 uppercase tracking-wider">Your Saved Strategies</div>
                    {savedStrategies.map(strat => (
                      <button key={strat._id} onClick={() => loadSavedStrategy(strat)} className="w-full text-left px-4 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 hover:text-brand-600 transition-colors flex justify-between items-center">
                        <span className="truncate max-w-[140px]">{strat.name}</span>
                      </button>
                    ))}
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Date & Time Schedule */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold flex items-center gap-2 text-slate-800">
                <i className="fa-regular fa-calendar text-slate-400"></i> Date & Time Schedule
                <i className="fa-solid fa-circle-info text-slate-300 text-[10px]"></i>
              </h3>
              <div className="flex items-center gap-1 text-[10px] font-medium text-slate-500 bg-slate-50 px-1.5 py-0.5 rounded-lg border border-slate-100">
                {['1M', '3M', '6M', '1Y', '3Y', 'Custom'].map(p => (
                  <span key={p} className={datePreset === p ? "bg-brand-600 text-white rounded-md px-2 py-0.5 shadow-sm cursor-pointer" : "hover:text-slate-900 cursor-pointer px-1"} onClick={() => handleDatePresetChange(p)}>{p}</span>
                ))}
              </div>
            </div>

            <div className="flex flex-col sm:flex-row items-center gap-2 bg-slate-50/50 p-2.5 rounded-xl border border-slate-100">
              {/* Start */}
              <div className="flex-1 w-full">
                <label className="text-[9px] font-bold text-brand-600 uppercase tracking-wider mb-1 block">Start <span className="text-slate-400 font-normal">Date & Time</span></label>
                <div className="flex items-center gap-1.5">
                  <div className="flex-1 flex items-center justify-between bg-white border border-slate-200 rounded-lg px-2 py-1.5 shadow-sm">
                    <input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className="text-xs font-semibold w-full focus:outline-none bg-transparent" />
                  </div>
                  <div className="flex-1 flex items-center justify-between bg-white border border-slate-200 rounded-lg px-2 py-1.5 shadow-sm">
                    <input type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} className="text-xs font-semibold w-full focus:outline-none bg-transparent" />
                  </div>
                </div>
              </div>

              <div className="hidden sm:block text-slate-300 mt-2"><i className="fa-solid fa-arrow-right text-xs"></i></div>

              {/* End */}
              <div className="flex-1 w-full">
                <label className="text-[9px] font-bold text-emerald-500 uppercase tracking-wider mb-1 block">End <span className="text-slate-400 font-normal">Date & Time</span></label>
                <div className="flex items-center gap-1.5">
                  <div className="flex-1 flex items-center justify-between bg-white border border-slate-200 rounded-lg px-2 py-1.5 shadow-sm">
                    <input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} className="text-xs font-semibold w-full focus:outline-none bg-transparent" />
                  </div>
                  <div className="flex-1 flex items-center justify-between bg-white border border-slate-200 rounded-lg px-2 py-1.5 shadow-sm">
                    <input type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)} className="text-xs font-semibold text-slate-400 w-full focus:outline-none bg-transparent" />
                  </div>
                </div>
              </div>
            </div>

            {/* Bar Resolution */}
            <div className="flex items-center justify-between border-t border-slate-100 pt-2">
              <span className="text-xs text-slate-500">Bar Resolution:</span>
              <div className="flex items-center gap-1 text-xs font-medium text-slate-500">
                {['1m', '5m', '15m', '1h', '1D', '1W'].map(tf => (
                  <span key={tf} className={timeframe === tf ? "bg-brand-600 text-white rounded-md px-3 py-1 shadow-sm cursor-pointer" : "hover:text-slate-900 cursor-pointer px-2"} onClick={() => setTimeframe(tf)}>{tf}</span>
                ))}
              </div>
            </div>
          </div>

          {/* Initial Capital */}
          <div className="space-y-1 pt-1">
            <h3 className="text-xs font-semibold flex items-center gap-2 text-slate-800">
              <i className="fa-solid fa-wallet text-slate-400"></i> Initial Capital
              <i className="fa-solid fa-circle-info text-slate-300 text-[10px]"></i>
            </h3>
            <div className="flex flex-col sm:flex-row items-center gap-3">
              <div className="relative w-full sm:w-1/2">
                <span className="absolute inset-y-0 left-3 flex items-center text-slate-500 font-semibold text-sm">â‚¹</span>
                <input type="number" value={capital} onChange={(e) => setCapital(Number(e.target.value))} className="w-full pl-7 pr-3 py-1.5 border border-slate-200 rounded-lg font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-brand-500 focus:border-brand-500 shadow-sm text-sm" />
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-medium text-slate-500">
                {[
                  { label: '10K', val: 10000 },
                  { label: '50K', val: 50000 },
                  { label: '1L', val: 100000 },
                  { label: '5L', val: 500000 },
                  { label: '10L', val: 1000000 }
                ].map(cp => (
                  <span key={cp.label} className={capitalPreset === cp.label ? "bg-brand-600 text-white px-2 py-1 rounded-md shadow-sm cursor-pointer transition" : "hover:bg-slate-100 px-2 py-1 rounded-md border border-transparent cursor-pointer transition"} onClick={() => { setCapital(cp.val); setCapitalPreset(cp.label); }}>{cp.label}</span>
                ))}
              </div>
            </div>
          </div>

          {/* Load Index */}
          <div className="space-y-2 pt-1 border-t border-slate-100 mt-2">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold flex items-center gap-2 text-slate-800">
                <i className="fa-solid fa-chart-line text-slate-400"></i> Load Index <span className="text-slate-400 font-normal text-[10px]">(Optional)</span>
              </h3>
              <label className="flex items-center gap-1.5 text-[10px] font-medium text-slate-600 cursor-pointer">
                <input type="checkbox" checked={loadBenchmarkIndex} onChange={(e) => setLoadBenchmarkIndex(e.target.checked)} className="w-3 h-3 text-brand-600 rounded border-slate-300 focus:ring-brand-500 accent-brand-600" />
                Benchmark
              </label>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {[
                { name: 'NIFTY 50', symbol: '^NSEI', sub: 'NSE' },
                { name: 'BANK NIFTY', symbol: '^NSEBANK', sub: 'NSE' },
                { name: 'NIFTY IT', symbol: '^CNXIT', sub: 'NSE' },
                { name: 'SENSEX', symbol: '^BSESN', sub: 'BSE' }
              ].map(idx => {
                const isSelected = tickers.includes(idx.symbol);
                return (
                  <button key={idx.symbol} onClick={() => handleLoadIndex(idx.name)} className={`flex flex-col items-start p-3 border rounded-xl transition-colors relative shadow-sm ${isSelected ? 'border-brand-600 bg-brand-50/50' : 'border-slate-200 hover:border-slate-300 bg-white'}`}>
                    {isSelected && (
                      <div className="absolute -top-1.5 -right-1.5 w-4 h-4 bg-brand-600 text-white rounded-full flex items-center justify-center text-[8px] border border-white">
                        <i className="fa-solid fa-check"></i>
                      </div>
                    )}
                    <div className="flex items-center gap-2 w-full">
                      <StockLogo symbol={idx.symbol} fallbackToAvatar style={{ width: '24px', height: '24px', borderRadius: '50%' }} />
                      <div className="text-left">
                        <p className="text-xs font-bold text-slate-800 leading-tight truncate max-w-[80px]">{idx.name}</p>
                        <p className="text-[10px] text-slate-400">{idx.sub}</p>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        {/* CARD 2: Stock Selection */}
        <section className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 flex flex-col gap-4 w-full h-full">

          {/* Card Header */}
          <div className="flex items-start justify-between">
            <div className="flex items-start gap-3">
              <div className="w-8 h-8 rounded-full bg-brand-50 flex items-center justify-center text-brand-600">
                <i className="fa-solid fa-magnifying-glass text-sm"></i>
              </div>
              <div>
                <h2 className="text-lg font-bold text-slate-900">2. Stock Selection</h2>
                <p className="text-xs text-slate-500">Search or pick assets to backtest against strategy</p>
              </div>
            </div>
            <button onClick={() => setTickers([])} className="flex items-center gap-1 px-2 py-1 text-xs font-bold text-rose-500 hover:bg-rose-50 rounded transition-colors">
              <i className="fa-solid fa-trash-can text-[10px]"></i> Clear All
            </button>
          </div>

          {/* Search Area Wrapper */}
          <div className="flex flex-col gap-3 flex-1">

            {/* Search Input */}
            <div className="relative w-full">
              <i className="fa-solid fa-magnifying-glass absolute left-4 top-1/2 transform -translate-y-1/2 text-slate-400"></i>
              <input type="text" value={searchInput} onChange={(e) => setSearchInput(e.target.value)} onKeyDown={handleAddTicker} placeholder="Search stocks, indices, or ETFs..." className="w-full pl-10 pr-24 py-2 bg-slate-50 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-brand-500 focus:bg-white transition-colors placeholder-slate-400" />
              <button onClick={() => handleToggleTicker(searchInput)} className="absolute right-1 top-1 bottom-1 px-4 bg-brand-600 text-white text-xs font-semibold rounded-lg hover:bg-brand-700 transition flex items-center gap-1.5">
                Search <i className="fa-solid fa-arrow-right text-[10px]"></i>
              </button>
              {showSuggestions && suggestions.length > 0 && (
                <div className="absolute top-full left-0 right-0 mt-1 bg-white rounded-xl border border-slate-200 shadow-lg z-50 max-h-48 overflow-y-auto">
                  {suggestions.map((s: any, idx: number) => {
                    const sym = s.symbol || s.ticker;
                    const displayName = s.name || s.shortname || INDEX_NAMES[sym] || cleanStockSymbol(sym);
                    return (
                    <div key={idx} onClick={() => handleSelectSuggestion(sym, s.name || s.shortname)} className="px-3 py-2 hover:bg-slate-50 cursor-pointer flex justify-between items-center border-b border-slate-100 last:border-0">
                      <div className="flex items-center gap-2 min-w-0">
                        <StockLogo symbol={sym} name={displayName} fallbackToAvatar style={{ width: '20px', height: '20px', borderRadius: '50%' }} />
                        <span className="font-semibold text-slate-800 text-sm truncate">{displayName}</span>
                      </div>
                      <span className="text-[10px] text-slate-500 shrink-0 ml-2 text-right">{cleanStockSymbol(sym)}</span>
                    </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Categories */}
            <div className="flex items-center gap-2 overflow-x-auto hide-scrollbar pb-1">
              {['Popular', 'Indices', 'Large Cap', 'Mid Cap', 'Small Cap', 'Sector ETFs'].map(cat => (
                <button key={cat} onClick={() => setStockCategory(cat)} className={`px-3 py-1 font-semibold text-[10px] rounded-md whitespace-nowrap ${stockCategory === cat ? 'bg-brand-50 text-brand-600' : 'text-slate-500 font-medium hover:bg-slate-50'}`}>{cat}</button>
              ))}
            </div>

            {/* Quick Picks */}
            <div className="flex flex-wrap gap-1.5">
              {getCategoryTickers(stockCategory).map(item => {
                const isSelected = tickers.includes(item.symbol);
                return (
                  <button key={item.symbol} onClick={() => handleToggleTicker(item.symbol)} className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${isSelected ? 'bg-brand-50 text-brand-600 border border-brand-200 shadow-sm' : 'bg-white text-slate-600 border border-slate-200 hover:border-slate-300'}`}>
                    <StockLogo symbol={item.symbol} fallbackToAvatar style={{ width: '16px', height: '16px', borderRadius: '50%' }} />
                    {item.label}
                    {isSelected && <i className="fa-solid fa-check text-[10px] ml-1"></i>}
                  </button>
                );
              })}
            </div>

            {/* Selected Box */}
            <div className="mt-2 border border-slate-200 bg-slate-50/50 rounded-xl p-4">
              <div className="flex items-center justify-between mb-3">
                <span className="text-xs font-semibold text-slate-500">Selected ({tickers.length})</span>
                <button className="text-xs font-semibold text-brand-600 flex items-center gap-1 hover:text-brand-700">
                  <i className="fa-solid fa-bolt text-[10px]"></i> Add from Watchlist
                </button>
              </div>
              <div className="flex flex-wrap gap-2">
                {tickers.map(t => (
                  <div key={t} className="flex items-center gap-2 px-3 py-1.5 bg-white border border-slate-200 rounded-lg shadow-sm pr-2">
                    <StockLogo symbol={t} name={getDisplayStockName(t)} fallbackToAvatar style={{ width: '16px', height: '16px', borderRadius: '50%' }} />
                    <span className="text-xs font-bold text-slate-800">{getDisplayStockName(t)}</span>
                    <button onClick={() => handleRemoveTicker(t)} className="ml-1 w-4 h-4 rounded-full hover:bg-slate-100 flex items-center justify-center text-slate-400"><i className="fa-solid fa-xmark text-[10px]"></i></button>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Bottom Action Button */}
          <div className="mt-auto pt-6">
            <button onClick={() => setShowBuilderModal(true)} className="w-full flex items-center justify-between px-6 py-4 bg-gradient-to-r from-brand-600 to-blue-500 text-white rounded-xl shadow-md hover:shadow-lg transition-all transform hover:-translate-y-0.5">
              <div className="flex items-center gap-3">
                <i className="fa-solid fa-gear"></i>
                <span className="font-bold tracking-wide">Configure Strategy</span>
              </div>
              <div className="w-6 h-6 rounded-full bg-white/20 flex items-center justify-center">
                <i className="fa-solid fa-arrow-right text-xs"></i>
              </div>
            </button>
          </div>
        </section>

      </main>

    </div>
  );


  return (
    <div className="studio-layout">

      {/* === SIDEBAR === */}
      {isSidebarOpen && <button className="studio-shade" aria-label="Close setups" onClick={() => setIsSidebarOpen(false)} />}
      <aside id="studio-setups" className={isSidebarOpen ? "studio-sidebar" : "studio-sidebar collapsed"}
        onClick={event => {
          if (matchMedia("(max-width: 900px)").matches && (event.target as Element).closest(".studio-new-btn,.studio-saved-item")) setIsSidebarOpen(false);
        }}>
        <div className="studio-brand" onClick={() => setIsSidebarOpen(!isSidebarOpen)} style={{ cursor: 'pointer' }}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <line x1="3" y1="12" x2="21" y2="12"></line><line x1="3" y1="6" x2="21" y2="6"></line><line x1="3" y1="18" x2="21" y2="18"></line>
          </svg>
          <div>
            <div className="studio-brand-name">ALGO TRADING</div>
            <div className="studio-brand-sub">Backtest with confidence.</div>
          </div>
        </div>

        <button className="studio-new-btn" onClick={() => { setResults(null); setLoadedStrategyId(null); setStrategyName('My Custom Strategy'); setActiveTab('setup'); setJoinedSession(null); }}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>
          <span className="btn-text">New backtest</span>
        </button>

        {/* Active Sessions */}
        {isLoadingSessions && (
          <div style={{ margin: '16px 0 4px', padding: '0 10px' }} aria-label="Loading live sessions">
            {isSidebarOpen && <div className="pb-skel" style={{ height: 10, width: 96, borderRadius: 4, margin: '0 4px 8px' }} />}
            <div className="pb-skel" style={{ height: 52, borderRadius: 10 }} />
          </div>
        )}
        {!isLoadingSessions && activeSessions.length > 0 && (() => {
          // Small inline component so each card can independently fetch company name
          const SessionCard = ({ session, onJoin }: { session: any; onJoin: () => void }) => {
            const companyName = getDisplayStockName(session.symbol);
            const shortSym = cleanStockSymbol(session.symbol);

            const pnlPositive = session.live_pnl >= 0;
            const sessionIdShort = session.session_id || `SESSION-${Math.random()}`;

            return (
              <div
                className="studio-session-card"
                onClick={onJoin}
                style={{
                  background: 'var(--pb-surface, #fff)',
                  borderRadius: isSidebarOpen ? 12 : 50,
                  padding: isSidebarOpen ? '10px 12px' : '4px',
                  cursor: 'pointer',
                  transition: 'all 0.15s',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 7,
                  alignItems: isSidebarOpen ? 'stretch' : 'center',
                }}
              >
                {/* Top row: logo + name + mode | pnl badge */}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: isSidebarOpen ? 'space-between' : 'center', gap: 8, width: '100%' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, justifyContent: isSidebarOpen ? 'flex-start' : 'center', width: isSidebarOpen ? 'auto' : '100%' }}>
                    {/* Stock logo with live pulse */}
                    <div style={{ position: 'relative', flexShrink: 0 }}>
                      <StockLogo
                        symbol={session.symbol}
                        fallbackToAvatar
                        style={{ width: isSidebarOpen ? 32 : 36, height: isSidebarOpen ? 32 : 36, borderRadius: isSidebarOpen ? 8 : '50%' }}
                      />
                      <span style={{
                        position: 'absolute', bottom: isSidebarOpen ? -2 : 0, right: isSidebarOpen ? -2 : 0,
                        width: 8, height: 8, borderRadius: '50%',
                        background: '#22c55e', border: '2px solid #fff',
                        display: 'block'
                      }} />
                    </div>
                    {/* Company name + symbol */}
                    {isSidebarOpen && (
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--pb-ink, #0f172a)', letterSpacing: '-0.2px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 130 }}>
                          {companyName}
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 1 }}>
                          <span style={{ fontSize: 9, color: 'var(--pb-muted, #94a3b8)', fontWeight: 600, letterSpacing: '0.03em' }}>{shortSym}</span>
                          <span style={{ fontSize: 8, fontWeight: 600, color: 'var(--pb-positive, #10b981)', background: 'var(--pb-positive-bg, #ecfdf5)', padding: '0px 5px', borderRadius: 99, letterSpacing: '0.04em', textTransform: 'uppercase' }}>
                            LIVE
                          </span>
                        </div>
                      </div>
                    )}
                  </div>
                  {/* PnL badge */}
                  {isSidebarOpen && (
                    <div style={{ textAlign: 'right', flexShrink: 0 }}>
                      <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--pb-ink, #0f172a)', fontVariantNumeric: 'tabular-nums' }}>
                        ₹{Number(session.last_price || 0).toFixed(2)}
                      </div>
                      <div style={{ fontSize: 9, color: pnlPositive ? 'var(--pb-positive, #16a34a)' : 'var(--pb-negative, #dc2626)', marginTop: 1, fontWeight: 600 }}>
                        {pnlPositive ? '+' : ''}₹{Number(session.live_pnl).toFixed(2)} • {session.shares_held} shares
                      </div>
                    </div>
                  )}
                </div>

                {/* Bottom row: strategy + session ID */}
                {isSidebarOpen && (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', borderTop: '1px solid var(--pb-line, #f1f5f9)', paddingTop: 5, width: '100%' }}>
                    <span style={{ fontSize: 9, color: 'var(--pb-muted, #64748b)', fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '55%' }}>
                      {session.strategy_name || 'Unknown Strategy'}
                    </span>
                    <span style={{ fontSize: 8, color: 'var(--pb-muted, #cbd5e1)', fontFamily: 'monospace', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '43%', textAlign: 'right' }} title={sessionIdShort}>
                      {sessionIdShort}
                    </span>
                  </div>
                )}
              </div>
            );
          };

          return (
            <div style={{ margin: '16px 0 4px' }}>
              {/* Header */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '0 14px', marginBottom: 8, justifyContent: isSidebarOpen ? 'flex-start' : 'center' }}>
                <div style={{ width: 6, height: 6, borderRadius: '50%', background: '#22c55e', boxShadow: '0 0 0 3px rgba(34,197,94,0.2)', flexShrink: 0 }} />
                {isSidebarOpen && (
                  <span style={{ fontSize: 9, fontWeight: 700, color: 'var(--pb-muted, #64748b)', letterSpacing: '0.08em', textTransform: 'uppercase' }}>
                    Live Sessions ({activeSessions.length})
                  </span>
                )}
              </div>
              {/* Cards */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '0 10px' }}>
                {activeSessions.map((session, idx) => (
                  <SessionCard key={session.session_id || idx} session={session} onJoin={() => {
                    if (matchMedia("(max-width: 900px)").matches) setIsSidebarOpen(false);
                    handleJoinSession(session);
                  }} />
                ))}
              </div>
            </div>
          );
        })()}


        <div className="studio-saved-section">
          <div className="studio-saved-label">SAVED SETUPS</div>
          {isLoadingStrategies ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', padding: '4px 6px' }} aria-label="Loading saved setups">
              <div className="pb-skel" style={{ height: 28, borderRadius: 7 }} />
              <div className="pb-skel" style={{ height: 28, borderRadius: 7, width: '88%' }} />
              <div className="pb-skel" style={{ height: 28, borderRadius: 7, width: '76%' }} />
              <div className="pb-skel" style={{ height: 28, borderRadius: 7, width: '92%' }} />
            </div>
          ) : (
            <>
              {savedStrategies.map(strat => (
                <button key={strat._id} className={`studio-saved-item ${strategyName === strat.name ? 'active' : ''}`}
                  onClick={() => { loadSavedStrategy(strat); setActiveTab('setup'); setJoinedSession(null); }}>
                  {strat.name}
                </button>
              ))}
              {savedStrategies.length === 0 && (
                <div style={{ fontSize: '10px', color: 'var(--s-text-faint)', padding: '6px 8px' }}>No saved setups yet</div>
              )}
            </>
          )}
        </div>
      </aside>

      {/* === MAIN === */}
      <div className="studio-main">

        {/* Tab Bar */}
        <div className="studio-tab-bar">
          <button className="studio-mobile-open" aria-controls="studio-setups" aria-expanded={isSidebarOpen}
            onClick={() => setIsSidebarOpen(true)}>☰ Setups</button>
          <div className="studio-tabs">
            <button className={`studio-tab-btn ${activeTab === 'setup' ? 'active' : ''}`} onClick={() => setActiveTab('setup')}>Setup</button>
            <button className={`studio-tab-btn ${activeTab === 'strategy' ? 'active' : ''}`} onClick={() => setActiveTab('strategy')}>Strategy</button>
            <button className={`studio-tab-btn ${activeTab === 'results' ? 'active' : ''}`} onClick={() => setActiveTab('results')}>Results</button>
          </div>

          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            {activeTab === 'results' && results && (
              <button className="pb-btn" style={{ padding: '6px 12px', fontSize: '12px' }} onClick={() => setActiveTab('setup')}>&lt;- Edit Setup</button>
            )}
            {activeTab === 'strategy' && (
              <>
                <div style={{ display: 'flex', gap: '4px', alignItems: 'center', marginRight: '8px' }}>
                  <button className="studio-save-btn" onClick={() => handleSaveStrategyPrompt(false)} disabled={isSavingStrategy} style={{ padding: '6px 10px', fontSize: '11px' }}>
                    <i className={`fa-solid ${isSavingStrategy && !saveAsMode ? 'fa-spinner fa-spin' : 'fa-floppy-disk'}`}></i> {isSavingStrategy && !saveAsMode ? 'Saving...' : 'Save'}
                  </button>
                  <button className="studio-save-btn" onClick={() => handleSaveStrategyPrompt(true)} disabled={isSavingStrategy} style={{ padding: '6px 10px', fontSize: '11px' }}>
                    <i className={`fa-solid ${isSavingStrategy && saveAsMode ? 'fa-spinner fa-spin' : 'fa-copy'}`}></i> {isSavingStrategy && saveAsMode ? 'Saving...' : 'Save As New'}
                  </button>
                  {!showSaveModal && saveStatus.message && (
                    <span style={{ fontSize: '11px', fontWeight: 600, color: saveStatus.type === 'success' ? 'var(--pb-positive, #10b981)' : 'var(--pb-negative, #ef4444)' }}>
                      {saveStatus.message}
                    </span>
                  )}
                </div>
                <button className="studio-cta-btn" style={{ padding: '6px 12px', fontSize: '12px' }} onClick={handleRunOnChart} disabled={isRunning}>
                  {isRunning ? 'Running...' : 'Run backtest ->'}
                </button>
              </>
            )}
            {activeTab === 'setup' && (
              <button className="studio-cta-btn" style={{ padding: '6px 12px', fontSize: '12px' }} onClick={() => setActiveTab('strategy')}>Configure strategy -&gt;</button>
            )}
          </div>
        </div>

        {/* Scrollable page */}
        <div className="studio-page">

          {/* Right contextual panel */}
          <div className="studio-right-panel">
            {activeTab === 'setup' && (<>
              <button className="studio-right-action" onClick={() => savedStrategies[0] && loadSavedStrategy(savedStrategies[0])}><span className="studio-right-action-icon">&lt;-</span>Use last setup</button>
              <button className="studio-right-action" onClick={() => { handleDatePresetChange('1Y'); setTickers(['^NSEI']); }}><span className="studio-right-action-icon">#</span>1Y NIFTY 50 default</button>
              <button className="studio-right-action" onClick={() => setIsSearchOverlayOpen(true)}><span className="studio-right-action-icon">@</span>Custom range &amp; capital</button>
              <button className="studio-right-action" onClick={() => setShowConfigModal(true)}><span className="studio-right-action-icon">+</span>Import saved strategy</button>
            </>)}
            {activeTab === 'strategy' && (<>
              <button className="studio-right-action" onClick={() => loadTemplate('RSI_EMA')}><span className="studio-right-action-icon">^</span>RSI + EMA template</button>
              <button className="studio-right-action" onClick={() => loadTemplate('MACD_CROSS')}><span className="studio-right-action-icon">#</span>MACD crossover</button>
              <button className="studio-right-action" onClick={() => loadTemplate('BOLLINGER')}><span className="studio-right-action-icon">*</span>Bollinger bands</button>
              {savedStrategies[0] && <button className="studio-right-action" onClick={() => loadSavedStrategy(savedStrategies[0])}><span className="studio-right-action-icon">+</span>Saved: {savedStrategies[0].name}</button>}
            </>)}

          </div>

          {/* == SETUP TAB == */}
          {activeTab === 'setup' && (<>
            <div className="studio-hero">
              <div className="studio-hero-eyebrow">New Backtest</div>
              <h1 className="studio-hero-title">Configure a <span>backtest</span> in seconds.</h1>
              <p className="studio-hero-sub">Pick a window, capital, benchmark and the assets you want to test.</p>
            </div>

            <div className="studio-form-card">
              <div className="studio-form-2col">
                <div className="studio-form-group">
                  <div className="studio-form-label">Range</div>
                  <div className="studio-pill-row">
                    {['1M', '3M', '6M', '1Y', '3Y', 'Custom'].map(p => (
                      <button key={p} className={`studio-pill ${datePreset === p ? 'active' : ''}`} onClick={() => handleDatePresetChange(p)}>{p}</button>
                    ))}
                  </div>
                </div>
                <div className="studio-form-group">
                  <div className="studio-form-label">Bar resolution</div>
                  <div className="studio-pill-row">
                    {['1m', '5m', '15m', '1h', '1D', '1W'].map(tf => (
                      <button key={tf} className={`studio-pill ${timeframe === tf ? 'active' : ''}`} onClick={() => setTimeframe(tf)}>{tf}</button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="studio-form-3col">
                <div className="studio-form-group">
                  <div className="studio-form-label">Start</div>
                  <div className="studio-date-box">
                    <input type="date" value={startDate} onChange={e => setStartDate(e.target.value)} />
                    <span className="studio-date-dot">.</span>
                    <input type="time" value={startTime} onChange={e => setStartTime(e.target.value)} style={{ width: '86px' }} />
                  </div>
                </div>
                <div className="studio-date-arrow">-&gt;</div>
                <div className="studio-form-group">
                  <div className="studio-form-label">End</div>
                  <div className="studio-date-box">
                    <input type="date" value={endDate} onChange={e => setEndDate(e.target.value)} />
                    <span className="studio-date-dot">.</span>
                    <input type="time" value={endTime} onChange={e => setEndTime(e.target.value)} style={{ width: '86px' }} />
                  </div>
                </div>
                <div className="studio-form-group">
                  <div className="studio-form-label">Initial capital</div>
                  <div className="studio-capital-box">
                    <span className="studio-capital-sym">INR</span>
                    <input type="number" value={capital} onChange={e => setCapital(Number(e.target.value))} />
                  </div>
                </div>
              </div>

              {/* Benchmark & Assets */}
              <div>
                <div className="studio-assets-header">
                  <span className="studio-assets-title">Benchmark &amp; assets</span>
                </div>
                <div className="studio-search-wrap">
                  <i className="fa-solid fa-magnifying-glass studio-search-icon"></i>
                  <input type="text" placeholder="Search stocks, indices, or ETFs..." value={searchInput} onChange={(e) => setSearchInput(e.target.value)} onKeyDown={handleAddTicker} />
                  <button className="studio-search-btn" onClick={() => handleToggleTicker(searchInput)}>Search</button>
                  {showSuggestions && suggestions.length > 0 && (
                    <div className="studio-search-suggestions">
                      {suggestions.map((s: any, idx: number) => {
                        const sym = s.symbol || s.ticker;
                        const displayName = s.name || s.shortname || INDEX_NAMES[sym] || cleanStockSymbol(sym);
                        return (
                        <div key={idx} className="studio-search-suggestion-item" onClick={() => handleSelectSuggestion(sym, s.name || s.shortname)}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
                            <StockLogo symbol={sym} name={displayName} fallbackToAvatar style={{ width: '18px', height: '18px', borderRadius: '50%', flexShrink: 0 }} />
                            <span style={{ fontSize: '12px', fontWeight: 600, color: 'var(--s-text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{displayName}</span>
                          </div>
                          <span style={{ fontSize: '10px', color: 'var(--s-text-muted)', textAlign: 'right', flexShrink: 0, marginLeft: '8px' }}>{cleanStockSymbol(sym)}</span>
                        </div>
                        );
                      })}
                    </div>
                  )}
                </div>
                <div className="studio-index-grid">
                  {[
                    { name: 'NIFTY 50', symbol: '^NSEI', sub: 'NSE' },
                    { name: 'BANK NIFTY', symbol: '^NSEBANK', sub: 'NSE' },
                    { name: 'NIFTY IT', symbol: '^CNXIT', sub: 'NSE' },
                    { name: 'SENSEX', symbol: '^BSESN', sub: 'BSE' }
                  ].map(idx => {
                    const isSel = tickers.includes(idx.symbol);
                    return (
                      <button key={idx.symbol} className={`studio-index-card ${isSel ? 'active' : ''}`} onClick={() => handleLoadIndex(idx.name)}>
                        {isSel && <div className="studio-index-card-dot" />}
                        <StockLogo symbol={idx.symbol} fallbackToAvatar style={{ width: '24px', height: '24px', borderRadius: '50%', flexShrink: 0 }} />
                        <div>
                          <div className="studio-index-name">{idx.name}</div>
                          <div className="studio-index-sub">{idx.sub}</div>
                        </div>
                      </button>
                    );
                  })}
                </div>
                <div className="studio-quick-picks">
                  {getCategoryTickers('Popular').map(item => {
                    const isSel = tickers.includes(item.symbol);
                    return (
                      <button key={item.symbol} className={`studio-quick-pick ${isSel ? 'active' : ''}`} onClick={() => handleToggleTicker(item.symbol)}>
                        {item.label}{isSel ? ' [x]' : ''}
                      </button>
                    );
                  })}
                </div>
                <div className="studio-selected-row">
                  <div className="studio-selected-count">Selected ({tickers.length})</div>
                  <div className="studio-chips-wrap">
                    {tickers.map(t => (
                      <div key={t} className="studio-chip">
                        <StockLogo symbol={t} name={getDisplayStockName(t)} fallbackToAvatar style={{ width: '14px', height: '14px', borderRadius: '50%' }} />
                        {getDisplayStockName(t)}
                        <button className="studio-chip-close" onClick={() => handleRemoveTicker(t)}>x</button>
                      </div>
                    ))}
                    {tickers.length === 0 && <span style={{ fontSize: '11px', color: 'var(--s-text-faint)' }}>No assets selected yet</span>}
                  </div>
                </div>
              </div>


            </div>
          </>)}

          {/* == STRATEGY TAB == */}
          {activeTab === 'strategy' && (<>
            <div className="studio-hero">
              <div className="studio-hero-eyebrow">Strategy Logic</div>
              <h1 className="studio-hero-title">Teach it <span>when to buy</span> and sell.</h1>
              <p className="studio-hero-sub">Compose conditions from indicators, or edit the DSL directly.</p>
            </div>

            <div className="studio-form-card">
              <div className="studio-view-toggle">
                <button className={`studio-toggle-btn ${dslTab === 'visual' ? 'active' : ''}`} onClick={() => setDslTab('visual')}>Visual builder</button>
                <button className={`studio-toggle-btn ${dslTab === 'json' ? 'active' : ''}`} onClick={() => setDslTab('json')}>DSL (JSON)</button>
              </div>

              <div className="studio-strategy-meta">
                <div className="studio-form-group" style={{ flex: 1 }}>
                  <div className="studio-form-label">Strategy name</div>
                  <input className="studio-strategy-name-input" value={strategyName} onChange={e => setStrategyName(e.target.value)} placeholder="My Custom Strategy" />
                </div>
                <div className="studio-form-group">
                  <div className="studio-form-label">Timeframe</div>
                  <div className="studio-pill-row">
                    {[{ label: '1 Day', val: '1D' }, { label: '1 Hour', val: '1h' }, { label: '15m', val: '15m' }, { label: '5m', val: '5m' }, { label: '1m', val: '1m' }, { label: '1W', val: '1W' }].map(tf => (
                      <button key={tf.val} className={`studio-pill ${timeframe === tf.val ? 'active' : ''}`} onClick={() => setTimeframe(tf.val)}>{tf.label}</button>
                    ))}
                  </div>
                </div>
                <div className="studio-form-group">
                  <div className="studio-form-label">Stop-Loss (%)</div>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <select className="studio-strategy-name-input" style={{ width: '95px' }} value={stopLossType} onChange={e => setStopLossType(e.target.value)}>
                      <option value="none">None</option>
                      <option value="fixed">Fixed</option>
                      <option value="trailing">Trailing</option>
                    </select>
                    {stopLossType !== 'none' && (
                      <input type="number" className="studio-strategy-name-input" style={{ width: '70px', textAlign: 'center' }} value={stopLossPct} onChange={e => setStopLossPct(parseFloat(e.target.value) || 0)} min={0} max={100} step={0.1} />
                    )}
                  </div>
                </div>
              </div>

              {dslTab === 'visual' ? (<>
                <div className="studio-condition-group">
                  <div className="studio-condition-header">
                    <span className="studio-condition-label-buy">BUY</span>
                    <span style={{ color: 'var(--s-text-muted)', fontSize: '11px' }}>- AND group</span>
                  </div>
                  <RecursiveBuilder dslString={buyDsl} onChange={setBuyDsl} />
                </div>
                <div className="studio-condition-group">
                  <div className="studio-condition-header">
                    <span className="studio-condition-label-sell">SELL</span>
                    <span style={{ color: 'var(--s-text-muted)', fontSize: '11px' }}>- OR group</span>
                  </div>
                  <RecursiveBuilder dslString={sellDsl} onChange={setSellDsl} />
                </div>
              </>) : (
                <div className="studio-dsl-grid">
                  <div><div className="studio-dsl-label green">BUY Logic</div><textarea className="studio-dsl-textarea" value={buyDsl} onChange={handleBuyDslChange} /></div>
                  <div><div className="studio-dsl-label red">SELL Logic</div><textarea className="studio-dsl-textarea" value={sellDsl} onChange={handleSellDslChange} /></div>
                </div>
              )}

              <div>
                <div style={{ fontSize: '10px', color: 'var(--s-text-muted)', marginBottom: '8px', fontWeight: 600, letterSpacing: '0.5px' }}>QUICK TEMPLATES</div>
                <div className="studio-templates-row">
                  {[
                    { key: 'RSI_EMA', name: 'RSI + EMA', desc: 'Mean reversion & trend' },
                    { key: 'MACD_CROSS', name: 'MACD crossover', desc: 'MACD vs signal' },
                    { key: 'BOLLINGER', name: 'Bollinger bands', desc: 'Breakout / reversion' },
                    ...(savedStrategies[0] ? [{ key: 'saved_0', name: savedStrategies[0].name, desc: 'Saved: edit & reuse' }] : [])
                  ].map(t => (
                    <button key={t.key} className="studio-template-card" onClick={() => t.key === 'saved_0' ? loadSavedStrategy(savedStrategies[0]) : loadTemplate(t.key)}>
                      <div className="studio-template-name">{t.name}</div>
                      <div className="studio-template-desc">{t.desc}</div>
                    </button>
                  ))}
                </div>
              </div>


            </div>
          </>)}

          {/* == RESULTS TAB == */}
          {activeTab === 'results' && (
            !results ? (
              <div className="studio-empty-results">
                <div className="studio-empty-icon">[!]</div>
                <div className="studio-empty-title">No results yet</div>
                <div className="studio-empty-sub">Configure your setup and strategy, then run a backtest to see your performance report here.</div>
                <button className="studio-cta-btn" style={{ marginTop: '8px' }} onClick={() => setActiveTab('setup')}>Start Setup -&gt;</button>
              </div>
            ) : (
              <StudioResultsView
                results={results}
                isRunning={isRunning}
                onRunAgain={handleRunOnChart}
                stockNames={stockNames}
                onDeployLive={(ticker) => {
                  if (ticker) setSelectedChartTicker(ticker);
                  setShowDeployModal(true);
                }}
              />
            )
          )}

        </div>{/* end studio-page */}


        <div className="studio-footer-disclaimer">Backtests are simulated on historical data and do not guarantee future performance.</div>

        {/* === JOINED SESSION LIVE OVERLAY === */}
        {joinedSession && (() => {
          const candidates = savedStrategies.filter(s => s.name === joinedSession.strategy_name &&
            (!joinedSession.created_at || !s.updatedAt || Date.parse(s.updatedAt) <= Date.parse(joinedSession.created_at)));
          const deployed = candidates.length === 1 ? candidates[0] : null;
          const joinedIndSeries = (joinedSession.visual_indicators || []).map((key: string) => ({ key }));
          return (
            <div style={{ position: 'absolute', inset: 0, zIndex: 9999, background: 'var(--pb-surface, #fff)', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
              <LiveStudioGraph
                key={joinedSession.session_id || joinedSession.symbol}
                symbol={joinedSession.symbol}
                indicatorSeries={joinedIndSeries}
                onClose={() => setJoinedSession(null)}
                strategyName={joinedSession.strategy_name}
                userId={savedStrategies[0]?.userId || ''}
                buyDsl={deployed?.buyDsl}
                sellDsl={deployed?.sellDsl}
                allocatedCapital={Number(joinedSession.allocated_capital)}
                mode="upstox"
                stopLossPct={Number(joinedSession.sl_pct) || 0}
                stopLossType={joinedSession.sl_type || 'fixed'}
                sessionId={joinedSession.session_id}
              />
            </div>
          );
        })()}

      </div>{/* end studio-main */}

      {/* === MODALS === */}

      {showBuilderModal && (
        <div className="pb-modal-overlay" onClick={() => setShowBuilderModal(false)}>
          <div className="pb-modal" onClick={e => e.stopPropagation()}>
            <div className="pb-modal-header">
              <div>
                <h2 style={{ fontWeight: 700, fontSize: '18px', color: 'var(--pb-ink, #0f172a)' }}>Strategy Logic Builder</h2>
                <p style={{ fontSize: '12px', color: 'var(--pb-muted, #64748b)', marginTop: '2px' }}>Define when to buy and sell using indicators</p>
              </div>
              <button className="pb-modal-close-btn" onClick={() => setShowBuilderModal(false)}>x</button>
            </div>
            <div className="pb-modal-body">
              <div className="pb-modal-col-left">
                <div className="pb-dsl-tabs">
                  <div className={`pb-dsl-tab ${dslTab === 'json' ? 'active' : ''}`} onClick={() => setDslTab('json')}>JSON DSL Editor</div>
                  <div className={`pb-dsl-tab ${dslTab === 'visual' ? 'active' : ''}`} onClick={() => setDslTab('visual')}>Visual Builder</div>
                </div>
                {dslTab === 'json' ? (<>
                  <div className="pb-step">
                    <div className="pb-step-header"><div className="pb-step-num">B</div><h3 style={{ fontWeight: 700, fontSize: '15px', color: 'var(--pb-positive, #10b981)' }}>BUY Logic</h3></div>
                    <textarea className="pb-json-editor" style={{ width: '100%', height: '180px', resize: 'vertical' }} value={buyDsl} onChange={handleBuyDslChange} spellCheck={false} />
                  </div>
                  <div className="pb-step">
                    <div className="pb-step-header"><div className="pb-step-num" style={{ background: 'var(--pb-negative, #ef4444)' }}>S</div><h3 style={{ fontWeight: 700, fontSize: '15px', color: 'var(--pb-negative, #ef4444)' }}>SELL Logic</h3></div>
                    <textarea className="pb-json-editor" style={{ width: '100%', height: '180px', resize: 'vertical' }} value={sellDsl} onChange={handleSellDslChange} spellCheck={false} />
                  </div>
                </>) : (<>
                  <div className="pb-step">
                    <div className="pb-step-header"><div className="pb-step-num">B</div><h3 style={{ fontWeight: 700, fontSize: '15px', color: 'var(--pb-positive, #10b981)' }}>BUY Conditions</h3></div>
                    <RecursiveBuilder dslString={buyDsl} onChange={setBuyDsl} />
                  </div>
                  <div className="pb-step">
                    <div className="pb-step-header"><div className="pb-step-num" style={{ background: 'var(--pb-negative, #ef4444)' }}>S</div><h3 style={{ fontWeight: 700, fontSize: '15px', color: 'var(--pb-negative, #ef4444)' }}>SELL Conditions</h3></div>
                    <RecursiveBuilder dslString={sellDsl} onChange={setSellDsl} />
                  </div>
                </>)}
              </div>
              <div className="pb-modal-col-right">
                <h3 style={{ fontWeight: 700, fontSize: '14px', marginBottom: '12px', color: 'var(--pb-body, #334155)' }}>Quick Templates</h3>
                {[{ key: 'RSI_EMA', name: 'RSI + EMA', desc: 'Mean reversion with trend filter' }, { key: 'MACD_CROSS', name: 'MACD Crossover', desc: 'Classic signal line crossover' }, { key: 'BOLLINGER', name: 'Bollinger Bands', desc: 'Breakout & reversion strategy' }].map(t => (
                  <button key={t.key} onClick={() => loadTemplate(t.key)} style={{ display: 'block', width: '100%', textAlign: 'left', padding: '12px', borderRadius: '10px', border: '1px solid var(--pb-line, #e2e8f0)', background: 'var(--pb-surface, #fff)', marginBottom: '8px', cursor: 'pointer', transition: 'all 0.15s' }}>
                    <div style={{ fontWeight: 600, fontSize: '13px', color: 'var(--pb-positive, #4f46e5)', marginBottom: '2px' }}>{t.name}</div>
                    <div style={{ fontSize: '11px', color: 'var(--pb-muted, #94a3b8)' }}>{t.desc}</div>
                  </button>
                ))}
                {savedStrategies.length > 0 && (<>
                  <div style={{ fontSize: '10px', fontWeight: 700, color: 'var(--pb-muted, #94a3b8)', letterSpacing: '1px', textTransform: 'uppercase', margin: '14px 0 8px' }}>Your Saved</div>
                  {savedStrategies.map(s => (
                    <button key={s._id} onClick={() => { loadSavedStrategy(s); setShowBuilderModal(false); }} style={{ display: 'block', width: '100%', textAlign: 'left', padding: '10px 12px', borderRadius: '8px', border: '1px solid var(--pb-line, #e2e8f0)', background: 'var(--pb-soft, #f8fafc)', marginBottom: '6px', cursor: 'pointer', fontSize: '12px', fontWeight: 600, color: 'var(--pb-body, #334155)' }}>{s.name}</button>
                  ))}
                </>)}
              </div>
            </div>
            <div className="pb-modal-footer">
              <button className="pb-btn" onClick={copyToClipboard}>[Copy] Copy JSON</button>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button className="studio-save-btn" onClick={() => handleSaveStrategyPrompt(false)}><i className="fa-solid fa-floppy-disk"></i> Save</button>
                <button className="studio-save-btn" onClick={() => handleSaveStrategyPrompt(true)}><i className="fa-solid fa-copy"></i> Save As New</button>
                <button className="studio-cta-btn" onClick={() => { setShowBuilderModal(false); handleRunOnChart(); }} disabled={isRunning}>
                  {isRunning ? 'Running...' : 'Run Backtest'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {showConfigModal && (
        <div className="pb-modal-overlay" onClick={() => setShowConfigModal(false)}>
          <div className="pb-config-popup-card" onClick={e => e.stopPropagation()}>
            <div className="pb-config-popup-header">
              <span style={{ fontWeight: 700, fontSize: '16px' }}>Setup Parameters</span>
              <button className="pb-modal-close-btn" onClick={() => setShowConfigModal(false)}>x</button>
            </div>
            <div className="pb-config-popup-body">{renderConfigCards()}</div>
            <div className="pb-config-popup-footer">
              <button className="pb-btn" onClick={() => setShowConfigModal(false)}>Close</button>
              <button className="pb-btn primary" onClick={() => { setShowConfigModal(false); setShowBuilderModal(true); }}>Configure Strategy -&gt;</button>
            </div>
          </div>
        </div>
      )}

      {showSaveModal && (
        <div className="pb-modal-overlay" onClick={() => setShowSaveModal(false)}>
          <div style={{ background: 'var(--pb-surface, #fff)', borderRadius: '16px', padding: '28px', width: '400px', maxWidth: '95vw', boxShadow: '0 25px 50px -12px rgba(0,0,0,0.25)' }} onClick={e => e.stopPropagation()}>
            <h3 style={{ fontWeight: 700, fontSize: '16px', color: 'var(--pb-ink, #0f172a)', marginBottom: '6px' }}>Save Strategy</h3>
            <p style={{ fontSize: '12px', color: 'var(--pb-muted, #64748b)', marginBottom: '18px' }}>Give your strategy a name to save and reuse it later.</p>
            <input className="pb-input" style={{ width: '100%', marginBottom: '12px', padding: '10px 12px', fontSize: '13px' }} placeholder="Strategy name..." value={strategyName} onChange={e => setStrategyName(e.target.value)} onKeyDown={e => e.key === 'Enter' && executeSaveStrategy(strategyName, saveAsMode)} autoFocus />
            {saveStatus.message && <p style={{ fontSize: '12px', fontWeight: 600, color: saveStatus.type === 'success' ? 'var(--pb-positive, #10b981)' : 'var(--pb-negative, #ef4444)', marginBottom: '12px' }}>{saveStatus.message}</p>}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <button className="pb-btn" onClick={() => setShowSaveModal(false)}>Cancel</button>
              <button className="pb-btn primary" onClick={() => executeSaveStrategy(strategyName, saveAsMode)} disabled={isSavingStrategy}>{isSavingStrategy ? 'Saving...' : 'Save Strategy'}</button>
            </div>
          </div>
        </div>
      )}

      {showDeployModal && (() => {
        const isValid = Number(algoCapital) > 0 && Number(algoCapital) <= userBalance;

        const formatIndicatorRef = (ref: any): string => {
          if (ref == null) return '';
          if (typeof ref !== 'object') return String(ref);
          const name = ref.indicator || ref.name || 'Ind';
          const p = ref.params;
          if (p && typeof p === 'object') {
            const vals = Object.entries(p)
              .filter(([, v]) => v !== undefined && v !== null && v !== '')
              .map(([k, v]) => (k === 'period' ? String(v) : `${k}=${v}`));
            return vals.length ? `${name}(${vals.join(', ')})` : name;
          }
          return name;
        };

        const formatConditionNode = (node: any): string => {
          if (!node || typeof node !== 'object') return 'Custom Logic';
          if (Array.isArray(node.conditions)) {
            const parts = node.conditions.map(formatConditionNode).filter(Boolean);
            const op = (node.operator || 'AND').toUpperCase();
            if (!parts.length) return 'Custom Logic';
            return parts.length === 1 ? parts[0] : `(${parts.join(` ${op} `)})`;
          }
          const left = node.left?.name ? formatIndicatorRef(node.left) : formatIndicatorRef(node);
          const cmp = node.comparison || node.op || '';
          const right = typeof node.value === 'object' && node.value !== null
            ? formatIndicatorRef(node.value)
            : (node.value ?? node.right_value ?? '');
          return `${left} ${cmp} ${right}`.trim();
        };

        const parseDslView = (dsl: string): { operator: string; lines: string[] } => {
          try {
            const p = JSON.parse(dsl);
            if (!p || typeof p !== 'object') return { operator: 'AND', lines: ['Custom Logic'] };
            if (Array.isArray(p.conditions) && p.conditions.length > 0) {
              return {
                operator: String(p.operator || 'AND').toUpperCase(),
                lines: p.conditions.map(formatConditionNode).filter(Boolean),
              };
            }
            return { operator: '', lines: [formatConditionNode(p)] };
          } catch {
            return { operator: '', lines: [dsl?.trim() || 'Custom Logic'] };
          }
        };

        const collectIndicators = (node: any, out: Set<string>) => {
          if (!node || typeof node !== 'object') return;
          if (Array.isArray(node.conditions)) {
            node.conditions.forEach((child: any) => collectIndicators(child, out));
            return;
          }
          if (node.indicator) out.add(formatIndicatorRef(node));
          if (node.left?.name) out.add(formatIndicatorRef(node.left));
          if (typeof node.value === 'object' && node.value?.indicator) out.add(formatIndicatorRef(node.value));
        };

        const getIndicators = () => {
          const inds = new Set<string>();
          for (const dsl of [buyDsl, sellDsl]) {
            if (!dsl) continue;
            try { collectIndicators(JSON.parse(dsl), inds); } catch { /* ignore */ }
          }
          return Array.from(inds);
        };

        const inds = getIndicators();
        const buyView = parseDslView(buyDsl);
        const sellView = parseDslView(sellDsl);
        const slLabel = stopLossType && stopLossType !== 'none'
          ? `${stopLossPct}% (${stopLossType})`
          : 'None';

        return (
          <div
            style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.72)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 10000 }}
            onClick={() => setShowDeployModal(false)}
          >
            <div
              onClick={e => e.stopPropagation()}
              style={{
                width: 480,
                maxWidth: '95vw',
                maxHeight: '90vh',
                overflowY: 'auto',
                background: 'var(--pb-surface, #ffffff)',
                border: '1px solid var(--pb-line, #e2e8f0)',
                borderRadius: 16,
                boxShadow: '0 20px 60px rgba(15,23,42,0.12)',
                fontFamily: 'inherit',
              }}
            >
              {/* Slim accent stripe */}
              <div style={{ height: 3, background: 'var(--pb-action, linear-gradient(90deg, #3b82f6 0%, #8b5cf6 50%, #06b6d4 100%))' }} />

              {/* Header */}
              <div style={{ padding: '20px 24px 0' }}>
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between' }}>
                  <div>
                    <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--pb-blue, #3b82f6)', textTransform: 'uppercase', letterSpacing: '1px', marginBottom: 6 }}>
                      ● LIVE DEPLOYMENT
                    </div>
                    <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--pb-ink, #0f172a)', letterSpacing: '-0.4px' }}>
                      {getDisplayStockName(selectedChartTicker || tickers[0]) || 'Select Stock'}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--pb-muted, #64748b)', marginTop: 2 }}>{strategyName || 'Custom Strategy'}</div>
                  </div>
                  <button
                    onClick={() => setShowDeployModal(false)}
                    style={{ background: 'var(--pb-hover, #f1f5f9)', border: '1px solid var(--pb-line, #e2e8f0)', color: 'var(--pb-muted, #64748b)', width: 32, height: 32, borderRadius: 8, cursor: 'pointer', fontSize: 18, lineHeight: '32px', textAlign: 'center', flexShrink: 0 }}
                  >×</button>
                </div>

                {/* Indicator pills */}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 14, paddingBottom: 16, borderBottom: '1px solid var(--pb-line, #e2e8f0)' }}>
                  {inds.length > 0 ? inds.map((ind, i) => (
                    <span key={i} style={{ fontSize: 11, fontWeight: 600, color: 'var(--pb-blue, #3b82f6)', background: 'var(--pb-blue-bg, #eff6ff)', border: '1px solid var(--pb-edge, #bfdbfe)', borderRadius: 6, padding: '3px 8px' }}>{ind}</span>
                  )) : (
                    <span style={{ fontSize: 11, color: 'var(--pb-muted, #94a3b8)' }}>No indicators</span>
                  )}
                </div>
              </div>

              {/* All Conditions */}
              <div style={{ padding: '12px 24px', borderBottom: '1px solid var(--pb-line, #e2e8f0)', display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                    <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--pb-positive, #16a34a)', letterSpacing: '1px', textTransform: 'uppercase' }}>Buy Conditions</span>
                    {buyView.lines.length > 1 && buyView.operator && (
                      <span style={{ fontSize: 9, fontWeight: 700, color: 'var(--pb-muted, #94a3b8)', background: 'var(--pb-hover, #f1f5f9)', border: '1px solid var(--pb-line, #e2e8f0)', borderRadius: 4, padding: '1px 5px' }}>{buyView.operator}</span>
                    )}
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {buyView.lines.map((line, i) => (
                      <div key={i} style={{ fontSize: 12, color: 'var(--pb-body, #334155)', fontFamily: "'JetBrains Mono', 'Courier New', monospace", background: 'var(--pb-soft, #f8fafc)', border: '1px solid var(--pb-line, #e2e8f0)', borderRadius: 6, padding: '6px 9px', overflowWrap: 'anywhere' }}>
                        {line}
                      </div>
                    ))}
                  </div>
                </div>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                    <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--pb-negative, #dc2626)', letterSpacing: '1px', textTransform: 'uppercase' }}>Sell Conditions</span>
                    {sellView.lines.length > 1 && sellView.operator && (
                      <span style={{ fontSize: 9, fontWeight: 700, color: 'var(--pb-muted, #94a3b8)', background: 'var(--pb-hover, #f1f5f9)', border: '1px solid var(--pb-line, #e2e8f0)', borderRadius: 4, padding: '1px 5px' }}>{sellView.operator}</span>
                    )}
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {sellView.lines.map((line, i) => (
                      <div key={i} style={{ fontSize: 12, color: 'var(--pb-body, #334155)', fontFamily: "'JetBrains Mono', 'Courier New', monospace", background: 'var(--pb-soft, #f8fafc)', border: '1px solid var(--pb-line, #e2e8f0)', borderRadius: 6, padding: '6px 9px', overflowWrap: 'anywhere' }}>
                        {line}
                      </div>
                    ))}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 11, color: 'var(--pb-muted, #64748b)' }}>
                  <span>Timeframe: <strong style={{ color: 'var(--pb-ink, #0f172a)' }}>{timeframe}</strong></span>
                  <span>Stop-Loss: <strong style={{ color: 'var(--pb-ink, #0f172a)' }}>{slLabel}</strong></span>
                </div>
              </div>

              {/* Balance row */}
              <div style={{ padding: '14px 24px', borderBottom: '1px solid var(--pb-line, #e2e8f0)' }}>
                <div style={{ fontSize: 10, fontWeight: 600, color: 'var(--pb-muted, #94a3b8)', textTransform: 'uppercase', letterSpacing: '0.8px', marginBottom: 4 }}>Available</div>
                <div style={{ fontSize: 18, fontWeight: 700, color: 'var(--pb-ink, #0f172a)', fontVariantNumeric: 'tabular-nums' }}>
                  ₹{userBalance.toLocaleString('en-IN', { maximumFractionDigits: 0 })}
                </div>
              </div>

              {/* Capital input */}
              <div style={{ padding: '16px 24px 20px' }}>
                <label style={{ fontSize: 11, fontWeight: 600, color: 'var(--pb-muted, #64748b)', textTransform: 'uppercase', letterSpacing: '0.8px', display: 'block', marginBottom: 8 }}>
                  Fixed budget (₹) · Wallet changes only on fills
                </label>
                <input
                  type="number"
                  autoFocus
                  value={algoCapital}
                  onChange={e => setAlgoCapital(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '11px 14px',
                    fontSize: 16,
                    fontWeight: 700,
                    color: 'var(--pb-ink, #0f172a)',
                    background: 'var(--pb-soft, #f8fafc)',
                    border: `1px solid ${Number(algoCapital) > userBalance ? 'var(--pb-negative, #dc2626)' : 'var(--pb-edge, #cbd5e1)'}`,
                    borderRadius: 8,
                    outline: 'none',
                    boxSizing: 'border-box',
                    fontFamily: 'inherit',
                  }}
                />
                {Number(algoCapital) > userBalance && (
                  <div style={{ marginTop: 6, fontSize: 11, color: 'var(--pb-negative, #dc2626)', fontWeight: 500 }}>
                    ⚠ Exceeds available balance
                  </div>
                )}

                {/* Buttons */}
                <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
                  <button
                    onClick={() => setShowDeployModal(false)}
                    style={{ flex: 1, padding: '10px', fontSize: 13, fontWeight: 600, color: 'var(--pb-muted, #64748b)', background: 'var(--pb-hover, #f1f5f9)', border: '1px solid var(--pb-line, #e2e8f0)', borderRadius: 8, cursor: 'pointer' }}
                  >
                    Cancel
                  </button>
                  <button
                    disabled={!isValid || isDeploying}
                    onClick={async () => {
                      if (isDeploying) return;
                      setIsDeploying(true);
                      try {
                        const res = await fetch(`${HOST}/api/algo/session/start`, {
                          method: 'POST',
                          credentials: 'include',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ capital: Number(algoCapital), symbol: selectedChartTicker || tickers[0] })
                        });
                        if (res.ok) {

                          setShowDeployModal(false);
                          setJoinedSession({
                            symbol: selectedChartTicker || tickers[0],
                            strategy_name: strategyName,
                            allocated_capital: algoCapital,
                            mode: 'upstox',
                            sl_pct: stopLossPct,
                            sl_type: stopLossType
                          });
                          // Refresh sessions list after a short delay so the new session shows in sidebar
                          setTimeout(() => fetchActiveSessions(), 3000);
                        } else {
                          const data = await res.json();
                          alert(formatAlertError(data.error || data.detail, "Failed to allocate capital."));
                        }
                      } catch (e) { console.error("Error starting session", e); }
                      finally { setIsDeploying(false); }
                    }}
                    style={{
                      flex: 2,
                      padding: '10px',
                      fontSize: 13,
                      fontWeight: 700,
                      color: isValid ? 'var(--pb-on-action, #fff)' : 'var(--pb-body, #fff)',
                      background: isValid ? 'var(--pb-action, linear-gradient(90deg, #2563eb 0%, #4f46e5 100%))' : 'var(--pb-edge, #e2e8f0)',
                      border: 'none',
                      borderRadius: 8,
                      cursor: isValid && !isDeploying ? 'pointer' : 'not-allowed',
                      opacity: isValid && !isDeploying ? 1 : 0.5,
                      transition: 'all 0.15s',
                    }}
                  >
                    {isDeploying ? "Deploying..." : "🚀 Confirm Deploy"}
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {isSearchOverlayOpen && (
        <SearchOverlay
          onClose={() => setIsSearchOverlayOpen(false)}
          onSelectTicker={(symbol: string) => { handleToggleTicker(symbol); setIsSearchOverlayOpen(false); }}
        />
      )}

    </div>
  );
}












