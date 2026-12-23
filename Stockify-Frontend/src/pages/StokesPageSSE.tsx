import MarketDepth from "../components/stocks/MarketDepth";
import ChartDropdown from "../components/charts/ChartDropdown";
import OrderWindowHandle from "../components/stocks/OrderWindowHandle";
import { aggregateBars, availableIntervals, sourceInterval, type Interval } from "../components/charts/stockIntervals";
import StockIndicators from "../components/charts/StockIndicators";
import { useEffect, useState, useContext, useMemo, useRef } from "react";
import { useParams } from "react-router-dom";
import StockHeader from "../components/stocks/StockHeader";
import ConstituentsContainer from "../components/stocks/ConstituentsContainer";
import { StockChartIndia, GraphSkeleton } from "../components/charts/StocksChartIndia";
import TimeframeBar from "../components/charts/TimeframeBar";
import OrderPanel from "../components/stocks/OrderPanel";
import StockSheet from "../components/stocks/StockSheet";
import { useWebSocket } from "../context/WebSocketContext";
import "../Styles/stock.css";
import "../Styles/StockFullscreen.css";
import StockPerformance from "../components/stocks/StockPerformanceFundamentals"
import CompanyNewsPanel from "../components/stocks/CompanyNewsPanel";
import CompanyProfile from "../components/stocks/CompanyProfile";
import StockSectorAlerts from "../components/stocks/StockSectorAlerts";
import { AuthContext } from "../auth/AuthProvider";
import StockChart from "../components/charts/StockChart";
import ReplayControls from "../components/stocks/ReplayControls";
import ReplayHistory from "../components/stocks/ReplayHistory";
import ReplayTradeWidget from "../components/stocks/ReplayTradeWidget";
import { Bell, Loader2, ChartLine, ChartCandlestick, Maximize2, Minimize2, PanelsTopLeft } from "lucide-react";
import { createAegisAlert } from "../utils/alertIntentParser";
import AegisStockSidebar from "../components/stocks/AegisStockSidebar";
import aegisLogo from "../assets/logos/aegis.png";

/* =========================
   TYPES
========================= */

type Candle2 = {
  x: number;
  o: number;
  h: number;
  l: number;
  c: number;
}
type Trade = {
  side: "BUY" | "SELL";
  quantity: number;
  pricePerShare: number;
  createdAtIST: string;
};
type YahooQuote = {
  regularMarketPrice: number;
  regularMarketPreviousClose?: number;
  regularMarketChange?: number;
  regularMarketChangePercent?: number;
  marketState?: string;
  longName?: string;
  shortName?: string;
  symbol?: string;
  fullExchangeName?: string;
  regularMarketDayHigh?: number;
  regularMarketDayLow?: number;
  regularMarketOpen?: number;
  fiftyTwoWeekHigh?: number;
  fiftyTwoWeekLow?: number;
  [key: string]: any;
};

/* =========================
   TIMEFRAME → DAYS
========================= */
const timeframeToDays: Record<string, number | "ALL"> = {
  "1W": 7,
  "1M": 30,
  "3M": 90,
  "6M": 180,
  "1Y": 365,
  "3Y": 1095,
  "5Y": 1825,
  "All": "ALL"
};

/* =========================
   SOUND EFFECTS
========================= */
const playAlertSound = () => {
  try {
    const AudioContext = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioContext) return;
    const ctx = new AudioContext();
    
    const playTone = (freq: number, type: OscillatorType, startTime: number, duration: number, vol: number) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, ctx.currentTime + startTime);
      
      gain.gain.setValueAtTime(vol, ctx.currentTime + startTime);
      gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + startTime + duration);
      
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(ctx.currentTime + startTime);
      osc.stop(ctx.currentTime + startTime + duration);
    };
    
    // Aggressive synth alert
    playTone(800, 'square', 0.0, 0.2, 0.1);
    playTone(600, 'square', 0.15, 0.2, 0.1);
    playTone(400, 'sawtooth', 0.3, 0.4, 0.15);
  } catch(e) {
    console.error("Audio play failed:", e);
  }
};

/* =========================
   PAGE
========================= */
export default function StockPageSSE({ onLoginClick }: { onLoginClick: () => void }) {
  const { symbol = "" } = useParams<{
    symbol: string;
  }>();

  if (!symbol) return null;

  const symUpper = symbol.toUpperCase();
  const isIndex =
    [
      "^NSEI",
      "^BSESN",
      "^NSEBANK",
      "^CNXIT",
      "^CNXFIN",
      "^CRSMID",
      "^CNXMIDCAP",
      "NIFTY_FIN_SERVICE.NS",
      "NIFTY_MIDCAP_100.NS",
      "NIFTY_FIN_SERVICE",
      "NIFTY_MIDCAP_100",
      "NSE",
      "NIFTY",
      "NIFTY50",
      "NIFTY 50",
      "SENSEX",
      "BANKNIFTY",
      "FINNIFTY",
      "MIDCPNIFTY"
    ].includes(symUpper) || symUpper.startsWith("^");

  const isFund =
    !isIndex &&
    (symUpper.includes("BEES") ||
      symUpper.includes("ETF") ||
      symUpper.includes("FUND") ||
      symUpper.includes("IETF") ||
      [
        "NIFTYBEES",
        "BANKBEES",
        "GOLDBEES",
        "SILVERBEES",
        "SMALLIETF",
        "SETFNIF50",
        "NIFTYAXIS",
        "GOLDAXIS",
        "BANKNIFTY1",
        "MIDCAP",
        "CPSEETF",
        "AUTOBEES",
        "PHARMABEES",
        "ITBEES",
        "JUNIORBEES",
        "MON100",
        "LIQUIDBEES",
      ].includes(symUpper.replace(/\.(NS|BO)$/, "")));



  const [timeframe, setTimeframe] = useState("1D");
  const [chartType, setChartType] = useState<"line" | "candle">("line");
  const [preferredInterval, setPreferredInterval] = useState<Interval>("1m");
  const [loading, setLoading] = useState(true);

  const [marketState, setMarketState] = useState<string | null>(null);

  // --- LOCAL SIMULATION STATE ---
  const [simActive, setSimActive] = useState(false);
  const [simDate, setSimDate] = useState(() => {
    // Default to yesterday
    const d = new Date();
    d.setDate(d.getDate() - 1);
    // Skip back past weekends
    while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() - 1);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const dayNum = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${dayNum}`;
  });
  const choices = availableIntervals(simActive ? "1D" : timeframe);
  const selectedInterval = choices.includes(preferredInterval) ? preferredInterval : choices[0];
  const candleInterval = sourceInterval(timeframe, selectedInterval);
  const [simTime, setSimTime] = useState<number | null>(null);
  const [simSpeed, setSimSpeed] = useState(1);
  const [simPlaying, setSimPlaying] = useState(false);
  const [simFullData, setSimFullData] = useState<any[]>([]);
  const [simSessionId, setSimSessionId] = useState<number | null>(null);

  const HOST = import.meta.env.VITE_HOST_ADDRESS || ""
  const [refresh, setRefresh] = useState(0)
  function rerefresh() {
    setRefresh(value => value + 1);
  }
  const [price, setPrice] = useState<number | null>(null);
  const [baseline, setBaseline] = useState<number | null>(null);
  const [change, setChange] = useState<number>(0);
  const [percent, setPercent] = useState<number>(0);
  const [companyName, setCompanyName] = useState("");
  const [quote, setQuote] = useState<YahooQuote | null>(null);
  const [profile, setProfile] = useState<{ sector?: string; industry?: string } | null>(null);
  if (!symbol) {
    return null; // or <Navigate /> or fallback UI
  }

  /* ── Alert input state (inline above OrderPanel with smooth shift) ── */
  const [showAlertBox, setShowAlertBox] = useState(false);
  const [compact, setCompact] = useState(() => matchMedia("(max-width: 900px)").matches);
  const [orderSide, setOrderSide] = useState<"BUY" | "SELL" | null>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [depthOpen, setDepthOpen] = useState(false);
  const [depthDraft, setDepthDraft] = useState<{symbol:string; side:"BUY"|"SELL"; price:number} | null>(null);
  const showDepth = !isIndex && !isFund && !simActive && !/\.BO$/i.test(symbol) && quote?.fullExchangeName !== "BSE";
  const [ticketOpen, setTicketOpen] = useState(false);
  const ticketTrigger = useRef<HTMLButtonElement>(null);
  const closeTicket = () => {
    setTicketOpen(false);
    ticketTrigger.current?.focus({preventScroll:true});
  };
  const exitChart = () => {
    if (document.fullscreenElement === pageRef.current && document.fullscreenElement) {
      void document.exitFullscreen().catch(() => setExpanded(false));
    } else setExpanded(false);
  };
  const toggleChart = () => {
    if (expanded) return exitChart();
    setDepthOpen(false);
    setTicketOpen(orderBusy);
    setExpanded(true);
    // Keep the viewport layout on browsers without element fullscreen.
    pageRef.current?.requestFullscreen?.().catch(() => {});
  };
  useEffect(() => {
    if (!expanded) return;
    const page = pageRef.current;
    const sync = () => {
      if (document.fullscreenElement !== page) setExpanded(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || document.querySelector("dialog[open]")) return;
      if (!document.fullscreenElement) setExpanded(false);
    };
    document.addEventListener("fullscreenchange", sync);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("fullscreenchange", sync);
      document.removeEventListener("keydown", escape);
    };
  }, [expanded]);
  const [orderBusy, setOrderBusy] = useState(false);
  useEffect(() => {
    const query = matchMedia("(max-width: 900px)");
    const resize = () => setCompact(query.matches);
    query.addEventListener("change", resize);
    return () => query.removeEventListener("change", resize);
  }, []);
  useEffect(() => {
    setOrderSide(null);
    setOrderBusy(false);
    setShowAlertBox(false);
  }, [symbol, simActive]);
  useEffect(() => {
    if (!compact && !orderBusy) setOrderSide(null);
  }, [compact, orderBusy]);
  const [showAegisSidebar, setShowAegisSidebar] = useState(false);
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

    const clean = symbol.toUpperCase().replace(/\.NS$/, "").replace(/\.BO$/, "");
    setAlertSubmitting(true);
    setAlertFeedback(null);

    try {
      // Connect alert prompt directly with Aegis Sentinel and default LLM
      const result = await createAegisAlert({
        prompt: text,
        symbol: clean,
        currentPrice: price || 1000,
      });

      if (result.success) {
        setAlertFeedback({
          type: "success",
          text: result.message || `Aegis Sentinel alert active for ${clean}!`,
        });
        setAlertPrompt("");
        setTimeout(() => {
          setAlertFeedback(null);
          setShowAlertBox(false);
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

  const { user } = useContext(AuthContext);
  const [token, setToken] = useState<string | null>(null);
  useEffect(() => {
    if (!user) {
      return;
    }

    let isMounted = true;
    console.log("fetching token for user:", user)
    const fetchToken = async () => {
      try {
        const jwt = await user.getIdToken(true); // force refresh
        if (isMounted) {
          setToken(jwt);
        }
      } catch (err) {
        console.log("Failed to fetch token", err);
      }
    };

    fetchToken();

    return () => {
      isMounted = false;
    };
  }, [user]); // Added [user] dependency to stop infinite loop
  useEffect(() => {
    const updateRecent = async () => {
      if (!companyName || !symbol) return;
      if (isIndex) return;

      try {
        await fetch(`${HOST}/api/searchUpdates/hit`, {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ symbol, name: companyName })
        });
      } catch (e) {
        // ignore safely
      }
    };

    updateRecent();
  }, [symbol, companyName]);

  const [realTrades, setRealTrades] = useState<Trade[]>([]);
  const [simTrades, setSimTrades] = useState<Trade[]>([]);
  const [simCash, setSimCash] = useState<number>(100000);
  const [simHeldQty, setSimHeldQty] = useState<number>(0);
  const [availableQty, setAvailableQty] = useState<number>(0);
  const [intradayQty, setIntradayQty] = useState<number>(0);
  const [deliveryQty, setDeliveryQty] = useState<number>(0);
  const [pendingSL, setPendingSL] = useState<any[]>([]);

  useEffect(() => {
    setPendingSL([]);
    if (!token) return;
    const controller = new AbortController();
    let timer: number | undefined;
    const loadStops = async () => {
      try {
        const response = await fetch(`${HOST}/api/holdings/pending-stoploss`, {
          credentials: "include", signal: controller.signal
        });
        if (!response.ok) throw new Error("Cannot load stops");
        const data = await response.json();
        if (!Array.isArray(data) || controller.signal.aborted) return;
        const ticker = symbol.toUpperCase().replace(/\.NS$/, "");
        const stops = data.filter(o => o.symbol.toUpperCase().replace(/\.NS$/, "") === ticker);
        setPendingSL(stops);
        if (!stops.some(o => o.trail_unit)) return;
      } catch {
        if (controller.signal.aborted) return;
      }
      timer = window.setTimeout(loadStops, 15000);
    };
    void loadStops();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [HOST, symbol, token, refresh]);

  const fetchSimState = () => {
    if (!simSessionId) return;
    Promise.all([
      fetch(`${HOST}/api/simulation/balance?session_id=${simSessionId}`, {
        method: "GET",
        credentials: "include",
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) }
      }).then(r => r.ok ? r.json() : null),
      fetch(`${HOST}/api/simulation/positions?session_id=${simSessionId}`, {
        method: "GET",
        credentials: "include",
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) }
      }).then(r => r.ok ? r.json() : []),
      fetch(`${HOST}/api/simulation/trades/${symbol}?session_id=${simSessionId}`, {
        method: "GET",
        credentials: "include",
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) }
      }).then(r => r.ok ? r.json() : [])
    ])
    .then(([balanceData, positionsData, tradesData]) => {
      if (balanceData && typeof balanceData.cash === "number") {
        setSimCash(balanceData.cash);
      }
      if (Array.isArray(positionsData)) {
        const filtered = positionsData.filter((p: any) => p.symbol === symbol || p.symbol === symbol + ".NS");
        const total = filtered.reduce((sum: number, p: any) => sum + (Number(p.quantity) || 0), 0);
        setSimHeldQty(total);
      }
      if (Array.isArray(tradesData)) {
        setSimTrades(tradesData);
      }
    })
    .catch(err => console.error("Failed to fetch sim state", err));
  };

  useEffect(() => {
    if (!token) return;
    if (simActive && simSessionId) {
      fetchSimState();
    } else if (!simActive) {
      fetch(`${HOST}/api/sellstock/holding/${symbol}`, {
        method: "GET",
        credentials: "include"
      })
        .then(res => res.json())
        .then(data => {
          setRealTrades(data.trades || []);
          setAvailableQty(data.totalQuantity || 0);
          setIntradayQty(data.intradayQuantity || 0);
          setDeliveryQty(data.deliveryQuantity || 0);
        });
    }
  }, [symbol, token, refresh, simActive, simSessionId]);

  // --- SIMULATION TICKER ---
  useEffect(() => {
    if (!simActive || !simPlaying || simFullData.length === 0) return;
    
    // Default to the first timestamp of the day if not set
    if (!simTime && simFullData.length > 0) {
      setSimTime(simFullData[0].x);
    }

    const tickDuration = 1000 / simSpeed;

    const intervalId = setInterval(() => {
      setSimTime(prev => {
        if (!prev) return simFullData[0].x;
        const nextTime = prev + 60000; // Always step exactly 1 minute at a time
        
        // Find all candles up to nextTime
        const visibleCandles = simFullData.filter(c => c.x <= nextTime);
        if (visibleCandles.length > 0) {
          const lastCandle = visibleCandles[visibleCandles.length - 1];
          setPrice(lastCandle.c);
          setChange(lastCandle.c - simFullData[0].o);
          setPercent(((lastCandle.c - simFullData[0].o) / simFullData[0].o) * 100);
          
          setData(visibleCandles);

        }

        // Stop if we reached the end
        if (nextTime >= simFullData[simFullData.length - 1].x) {
          setSimPlaying(false);
          return simFullData[simFullData.length - 1].x;
        }
        
        return nextTime;
      });
    }, tickDuration);

    return () => clearInterval(intervalId);
  }, [simActive, simPlaying, simFullData, simSpeed]);

  const toggleSimulation = () => {
    if (simActive) {
      // Mark session as completed when exiting
      if (simSessionId) {
        fetch(`${HOST}/api/replay/sessions/${simSessionId}/complete`, {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { 'Authorization': `Bearer ${token}` } : {})
          }
        }).catch(() => {});
      }
      setSimActive(false);
      setSimPlaying(false);
      setSimTime(null);
      setSimFullData([]);
      setSimSessionId(null);
      setSimTrades([]);
      setSimHeldQty(0);
      rerefresh();
    } else {
      setSimActive(true);
      setSimTrades([]);
      setSimHeldQty(0);
    }
  };

  const loadSimulationData = async () => {
    setLoading(true);
    setTimeframe("1D");
    try {
      // 1. Create a new isolated replay session
      const sessionRes = await fetch(`${HOST}/api/replay/sessions`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { 'Authorization': `Bearer ${token}` } : {})
        },
        body: JSON.stringify({
          symbol: symbol.replace('.NS', ''),
          replay_date: simDate,
          interval_used: '1m',
          initial_capital: 100000,
        }),
      });
      const sessionData = await sessionRes.json();
      if (!sessionRes.ok || !sessionData.sessionId) {
        alert('Failed to create replay session: ' + (sessionData.error || 'Please check your connection and try again.'));
        setLoading(false);
        return;
      }
      setSimSessionId(sessionData.sessionId);
      setSimCash(Number(sessionData.initialCapital || 100000));
      setSimHeldQty(0);
      setSimTrades([]);

      // 2. Fetch 1m candles (7 days back), filter by selected date
      const res = await fetch(`${HOST}/api/stocks/${symbol}/history?days=7&interval=1m`);
      const candles = await res.json();
      if (candles && candles.length > 0) {
        const shifted = candles.map((d: any) => ({ ...d, x: d.x + 5.5 * 3600 * 1000 }));
        const targetDateStr = new Date(simDate).toISOString().split('T')[0];
        const filtered = shifted.filter((c: any) => {
          const cDateStr = new Date(c.x).toISOString().split('T')[0];
          return cDateStr === targetDateStr;
        });

        if (filtered.length > 0) {
          setSimFullData(filtered);
          setSimTime(filtered[0].x);
          setBaseline(filtered[0].o);
          setPrice(filtered[0].o);
          setData([filtered[0]]);

        } else {
          alert(`No 1m market data found for ${simDate}. Please select a different trading day.`);
          setSimActive(false);
          setSimSessionId(null);
        }
      } else {
        alert(`No historical market data returned for ${symbol}. Please select another date or stock.`);
        setSimActive(false);
        setSimSessionId(null);
      }
    } catch (e) {
      console.error(e);
      alert('Error starting replay session: ' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setLoading(true);

  }, [timeframe])
  useEffect(() => {
    // Only fetch quote if symbol changed OR market is open OR we don't have a quote yet
    const isMarketOpen = marketState === "REGULAR";
    if (quote && quote.symbol === symbol && !isMarketOpen && timeframe !== "1D") {
      // If we already have the quote for this symbol, market is closed, and we're just changing timeframe, 
      // we don't need to re-fetch the basic quote info unless it's 1D (where we might want latest status).
      return;
    }

    fetch(`${HOST}/api/stocks/${encodeURIComponent(symbol)}/quote`)
      .then(res => {
        if (!res.ok) throw new Error("No quote available");
        return res.json();
      })
      .then((q: YahooQuote) => {
        if (!q || typeof q.regularMarketPrice !== "number") return;
        setMarketState(q.marketState ?? null);
        setQuote(q);
        setCompanyName(q.longName ?? q.shortName ?? q.symbol ?? symbol);
        setPrice(q.regularMarketPrice);
        setBaseline(q.regularMarketPreviousClose ?? null);
        setChange(q.regularMarketChange ?? 0);
        setPercent(q.regularMarketChangePercent ?? 0);
      })
      .catch((err) => {
        console.warn(`[StockPageSSE] Could not load quote for ${symbol}:`, err.message);
      });

    // Also fetch profile for Sector/Industry
    fetch(`${HOST}/api/stocks/${encodeURIComponent(symbol)}/profile`)
      .then(res => {
        if (!res.ok) throw new Error("Failed to fetch profile");
        return res.json();
      })
      .then(data => {
        if (data && !data.error) {
          setProfile(data);
        }
      })
      .catch(err => console.error("Error fetching profile for header:", err));
  }, [symbol, timeframe]); // ⚠️ Do NOT add marketState here — it causes an infinite re-fetch loop

  /* =========================
     1D → SSE (MARKET OPEN)
  ========================= */
  const { subscribe, unsubscribe, lastMessage, pauseBackgroundFeeds, resumeBackgroundFeeds } = useWebSocket();

  const [stoplossAlert, setStoplossAlert] = useState<{ show: boolean; symbol: string } | null>(null);

  useEffect(() => {
    // Force authentication on this WS connection so backend knows our userId for direct messages
    subscribe("USER_EVENTS");
    return () => unsubscribe("USER_EVENTS");
  }, []);

  // Listen for background execution events
  useEffect(() => {
    if (lastMessage?.type === "ORDER_EXECUTED") {
      // Ensure the order status has officially transitioned to EXECUTED
      if (lastMessage.status && lastMessage.status !== "EXECUTED") {
        return;
      }

      // Instantly refresh trades, balance, and holdings
      rerefresh();

      // Only trigger audio alert & modal banner if it was specifically a STOPLOSS execution
      const isStoploss = lastMessage.isStoploss === true || lastMessage.category === "STOPLOSS";
      if (isStoploss) {
        playAlertSound();
        setStoplossAlert({ show: true, symbol: lastMessage.symbol });
        setTimeout(() => setStoplossAlert(null), 8000);
      }
    }
  }, [lastMessage]);

  // ⏸️ Pause all background feeds while this stock page is active for faster updates
  useEffect(() => {
    pauseBackgroundFeeds();
    return () => {
      resumeBackgroundFeeds();
    };
  }, []);

  useEffect(() => {
    if (timeframe !== "1D") return;



    if (simActive) {
      // In simulation mode, do not connect to live websocket or fetch static data
      return;
    }

    let isCancelled = false;
    setData([]);
    setLoading(true);

    // 1. Immediately fetch the 1D chart candles via HTTP so graph loads instantly without waiting
    fetch(`${HOST}/api/stocks/${encodeURIComponent(symbol)}/history?days=1&interval=${candleInterval}`)
      .then((res) => {
        if (!res.ok) throw new Error("Failed to fetch 1D history");
        return res.json();
      })
      .then((candles: Candle2[]) => {
        if (isCancelled) return;
        if (Array.isArray(candles) && candles.length > 0) {
          const shifted = candles.map((d) => ({
            ...d,
            x: d.x + 5.5 * 3600 * 1000,
          }));

          setData(shifted);
          const last = shifted[shifted.length - 1];
          if (last) {
            setPrice((prev) => prev ?? last.c);
          }
        }
      })
      .catch((err) => {
        console.warn(`[StockPageSSE] 1D history fetch:`, err.message);
      })
      .finally(() => {
        // Always clear loading after HTTP fetch — don't wait for WebSocket
        if (!isCancelled) setLoading(false);
      });

    // 2. Subscribe to WebSocket for real-time live tick updates
    // For index symbols (^NSEI etc.), the backend sends TICK_PRICE event-driven from Upstox.
    // For regular stocks it also sends STOCK_UPDATE with candles (handled below).
    subscribe("STOCK_LIVE", { symbol, interval: candleInterval });

    return () => {
      isCancelled = true;
      unsubscribe("STOCK_LIVE", { symbol, interval: candleInterval });
    };
  }, [symbol, timeframe, candleInterval, simActive]);

  useEffect(() => {
    if (!lastMessage || simActive || timeframe !== "1D") return;

    const symClean = symbol.replace(/\.NS$/, "").toUpperCase();
    const msgSymClean = (lastMessage.symbol || "").replace(/\.NS$/, "").toUpperCase();

    const isNifty50 = (s: string) => ["^NSEI", "NIFTY", "NIFTY 50", "NIFTY50", "NSE"].includes(s);
    const isSensex = (s: string) => ["^BSESN", "SENSEX", "BSESN"].includes(s);
    const isBankNifty = (s: string) => ["^NSEBANK", "BANKNIFTY", "NIFTY BANK", "NSEBANK"].includes(s);
    const isFinNifty = (s: string) => ["FINNIFTY", "NIFTY_FIN_SERVICE", "^CNXFIN"].includes(s);
    const isMidcap = (s: string) => ["MIDCPNIFTY", "NIFTY_MIDCAP_100", "^CRSMID", "^CNXMIDCAP"].includes(s);

    const isSymbolMatch =
      symClean === msgSymClean ||
      (isIndex && (
        (isNifty50(symClean) && isNifty50(msgSymClean)) ||
        (isSensex(symClean) && isSensex(msgSymClean)) ||
        (isBankNifty(symClean) && isBankNifty(msgSymClean)) ||
        (isFinNifty(symClean) && isFinNifty(msgSymClean)) ||
        (isMidcap(symClean) && isMidcap(msgSymClean))
      ));

    // Handle INDICES_UPDATE broadcast for index pages
    // lastMessage.data is an ARRAY: [{symbol, label, price, change, percent}, ...]
    if (lastMessage.type === "INDICES_UPDATE" && isIndex && Array.isArray(lastMessage.data)) {
      let matchedIndexData: any = null;
      for (const entry of lastMessage.data) {
        const entrySym = (entry.symbol || "").replace(/\.NS$/, "").toUpperCase();
        if (isNifty50(symClean) && isNifty50(entrySym)) { matchedIndexData = entry; break; }
        if (isSensex(symClean) && isSensex(entrySym)) { matchedIndexData = entry; break; }
        if (isBankNifty(symClean) && isBankNifty(entrySym)) { matchedIndexData = entry; break; }
        if (isFinNifty(symClean) && isFinNifty(entrySym)) { matchedIndexData = entry; break; }
        if (isMidcap(symClean) && isMidcap(entrySym)) { matchedIndexData = entry; break; }
      }

      if (matchedIndexData && matchedIndexData.price != null) {
        const { price: newPrice, change: newChange, percent: newPercent, high, low, open, prev_close } = matchedIndexData;
        setLoading(false);
        setPrice(newPrice);
        if (newChange != null) setChange(newChange);
        if (newPercent != null) setPercent(newPercent);
        if (prev_close != null) setBaseline((b) => b ?? prev_close);

        setData(prev => {
          if (!prev.length) return prev;
          const last = prev[prev.length - 1];
          return [...prev.slice(0,-1), {...last, c:newPrice, h:Math.max(last.h,newPrice), l:Math.min(last.l,newPrice)}];
        });

        setQuote((prev) =>
          prev
            ? {
                ...prev,
                regularMarketPrice: newPrice,
                regularMarketChange: newChange ?? prev.regularMarketChange,
                regularMarketChangePercent: newPercent ?? prev.regularMarketChangePercent,
                regularMarketDayHigh: high ?? prev.regularMarketDayHigh,
                regularMarketDayLow: low ?? prev.regularMarketDayLow,
                regularMarketOpen: open ?? prev.regularMarketOpen,
                regularMarketPreviousClose: prev_close ?? prev.regularMarketPreviousClose,
              }
            : {
                symbol,
                regularMarketPrice: newPrice,
                regularMarketChange: newChange ?? 0,
                regularMarketChangePercent: newPercent ?? 0,
                regularMarketDayHigh: high ?? newPrice,
                regularMarketDayLow: low ?? newPrice,
                regularMarketOpen: open ?? newPrice,
                regularMarketPreviousClose: prev_close ?? newPrice,
              }
        );
      }
      return;
    }

    if (!isSymbolMatch) return;

    if (lastMessage.type === "TICK_PRICE") {
      const { price: newPrice, change: newChange, percent: newPercent, high, low, open, prev_close } = lastMessage.data || {};
      if (newPrice != null) {
        setLoading(false);
        setPrice(newPrice);

        setData((prev) => {
          if (!prev || prev.length === 0) return [{ x: Date.now(), o: newPrice, h: newPrice, l: newPrice, c: newPrice }];
          const updated = [...prev];
          const lastIdx = updated.length - 1;
          const lastCandle = updated[lastIdx];
          updated[lastIdx] = {
            ...lastCandle,
            c: newPrice,
            h: Math.max(lastCandle.h, newPrice),
            l: Math.min(lastCandle.l, newPrice),
          };
          return updated;
        });
      }
      if (newChange != null) setChange(newChange);
      if (newPercent != null) setPercent(newPercent);
      if (prev_close != null) {
        setBaseline((prev) => prev ?? prev_close);
      }
      if (newPrice != null) {
        setQuote((prev) =>
          prev
            ? {
                ...prev,
                regularMarketPrice: newPrice,
                regularMarketChange: newChange ?? prev.regularMarketChange,
                regularMarketChangePercent: newPercent ?? prev.regularMarketChangePercent,
                regularMarketDayHigh: high ?? prev.regularMarketDayHigh,
                regularMarketDayLow: low ?? prev.regularMarketDayLow,
                regularMarketOpen: open ?? prev.regularMarketOpen,
                regularMarketPreviousClose: prev_close ?? prev.regularMarketPreviousClose,
              }
            : {
                symbol,
                regularMarketPrice: newPrice,
                regularMarketChange: newChange ?? 0,
                regularMarketChangePercent: newPercent ?? 0,
                regularMarketDayHigh: high ?? newPrice,
                regularMarketDayLow: low ?? newPrice,
                regularMarketOpen: open ?? newPrice,
                regularMarketPreviousClose: prev_close ?? newPrice,
              }
        );
      }
    } else if (lastMessage.type === "STOCK_UPDATE") {
      const { candles, quote: newQuote } = lastMessage.data || {};
      if (candles) {
        const shifted = candles.map((d: any) => ({
          ...d,
          x: d.x + 5.5 * 3600 * 1000,
        }));

        setData(shifted);
        const last = shifted[shifted.length - 1];
        if (last && newQuote?.regularMarketPrice == null) {
          setPrice(last.y || last.c);
        }
        setLoading(false);
      }
      if (newQuote) {
        setQuote(newQuote);
        if (newQuote.regularMarketPrice != null) setPrice(newQuote.regularMarketPrice);
        if (newQuote.regularMarketChange != null) setChange(newQuote.regularMarketChange);
        if (newQuote.regularMarketChangePercent != null) setPercent(newQuote.regularMarketChangePercent);
      }
    }
  }, [lastMessage, symbol]);


  /* =========================
     NON-1D → STATIC FETCH
  ========================= */
  const [data, setData] = useState<Candle2[]>([]);
  useEffect(() => {
    if (timeframe === "1D" || simActive) return;

    const days = timeframeToDays[timeframe];
    const controller = new AbortController();
    setLoading(true);
    setData([]);

    fetch(`${HOST}/api/stocks/${encodeURIComponent(symbol)}/history?days=${days}&interval=${candleInterval}`, { signal: controller.signal })
      .then(res => res.json())
      .then((data: Candle2[]) => {
        if (controller.signal.aborted || !Array.isArray(data) || !data.length) return;
        if (typeof days === "number" && days > 365) {
          const cutoff = Date.now() - days * 86400000;
          data = data.filter(bar => bar.x >= cutoff);
          if (!data.length) return;
        }
        const shifted = data.map(d => ({
          ...d,
          x: d.x + 5.5 * 3600 * 1000
        }));

        const first = shifted[0];
        const last = shifted[shifted.length - 1];



        setPrice(last.c);
        setBaseline(first.c);
        setChange(last.c - first.c);
        setPercent(((last.c - first.c) / first.c) * 100);
        setData(shifted);
      })
      .catch(err => { if (!controller.signal.aborted) console.warn(err.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [symbol, timeframe, candleInterval, simActive]);
  const chartBars = useMemo(() => aggregateBars(data, selectedInterval), [data, selectedInterval]);
  const formattedData = chartBars
    .map((c) => ({
      // Timestamp already shifted by 5.5 hours at the source
      time: (c.x / 1000) as any,
      open: c.o,
      high: c.h,
      low: c.l,
      close: c.c,
    }));

  /* =========================
     RENDER
  ========================= */

  console.log("quote:", quote)
  return (
    <>
      {stoplossAlert?.show && (
        <div 
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            width: '100vw',
            height: '100vh',
            zIndex: 999999,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: 'rgba(0, 0, 0, 0.85)',
            backdropFilter: 'blur(15px)',
            animation: 'fadeIn 0.3s ease-out'
          }}
        >
          <style>{`
            @keyframes fadeIn { from { opacity: 0; } to { opacity: 1; } }
            @keyframes popIn3D { 
              0% { opacity: 0; transform: perspective(1000px) scale(0.8) rotateX(20deg) translateY(40px); } 
              100% { opacity: 1; transform: perspective(1000px) scale(1) rotateX(0deg) translateY(0); } 
            }
            @keyframes spinBorder {
              100% { transform: rotate(360deg); }
            }
            @keyframes pulseAlert {
              0%, 100% { opacity: 1; transform: scale(1); filter: drop-shadow(0 0 15px rgba(239,68,68,0.8)); }
              50% { opacity: 0.7; transform: scale(0.95); filter: drop-shadow(0 0 5px rgba(239,68,68,0.4)); }
            }
          `}</style>
          
          <div style={{ position: 'relative', padding: '4px', borderRadius: '32px', overflow: 'hidden', animation: 'popIn3D 0.6s cubic-bezier(0.2, 1.2, 0.3, 1)' }}>
            {/* Rotating gradient border */}
            <div style={{
              position: 'absolute',
              top: '-50%', left: '-50%', width: '200%', height: '200%',
              background: 'conic-gradient(from 0deg, transparent 0%, transparent 35%, #ff0000 50%, transparent 65%, transparent 100%)',
              animation: 'spinBorder 2.5s linear infinite',
              zIndex: 0
            }}></div>

            <div 
              style={{
                background: 'linear-gradient(145deg, #111827, #030712)',
                borderRadius: '28px',
                padding: '3.5rem',
                maxWidth: '550px',
                width: '90vw',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                textAlign: 'center',
                position: 'relative',
                zIndex: 1,
                boxShadow: 'inset 0 0 40px rgba(0,0,0,0.8)'
              }}
            >
              {/* Background ambient glow */}
              <div style={{ position: 'absolute', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', width: '300px', height: '300px', background: 'radial-gradient(circle, rgba(239,68,68,0.15) 0%, transparent 70%)', filter: 'blur(40px)', pointerEvents: 'none' }}></div>

              <div style={{
                width: '120px',
                height: '120px',
                background: 'rgba(239, 68, 68, 0.1)',
                borderRadius: '50%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                marginBottom: '2rem',
                border: '2px solid rgba(239, 68, 68, 0.6)',
                zIndex: 1,
                animation: 'pulseAlert 1.5s cubic-bezier(0.4, 0, 0.6, 1) infinite'
              }}>
                <svg style={{ width: '60px', height: '60px', color: '#ff2222' }} fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                </svg>
              </div>

              <h2 style={{ fontSize: '3rem', fontWeight: 900, color: '#ffffff', marginBottom: '1.25rem', letterSpacing: '0.08em', zIndex: 1, textShadow: '0 0 25px rgba(239,68,68,0.7)', textTransform: 'uppercase' }}>
                STOPLOSS HIT
              </h2>
              
              <p style={{ fontSize: '1.35rem', color: '#e5e7eb', lineHeight: 1.7, zIndex: 1 }}>
                Protective trigger for <span style={{ color: '#ff4444', fontWeight: 900, fontSize: '1.6rem', padding: '0 6px', textShadow: '0 0 15px rgba(239,68,68,0.4)' }}>{stoplossAlert.symbol}</span> executed successfully.
              </p>

              <button 
                onClick={() => setStoplossAlert(null)}
                style={{
                  marginTop: '3rem',
                  background: 'rgba(239, 68, 68, 0.15)',
                  border: '1px solid rgba(239, 68, 68, 0.5)',
                  color: '#ff6666',
                  padding: '1rem 4rem',
                  borderRadius: '9999px',
                  fontWeight: 800,
                  fontSize: '1.2rem',
                  cursor: 'pointer',
                  transition: 'all 0.3s cubic-bezier(0.175, 0.885, 0.32, 1.275)',
                  zIndex: 1,
                  boxShadow: '0 0 20px rgba(239,68,68,0.15)'
                }}
                onMouseOver={(e) => {
                  e.currentTarget.style.background = 'rgba(239, 68, 68, 0.3)';
                  e.currentTarget.style.transform = 'scale(1.05)';
                  e.currentTarget.style.boxShadow = '0 0 35px rgba(239,68,68,0.4)';
                }}
                onMouseOut={(e) => {
                  e.currentTarget.style.background = 'rgba(239, 68, 68, 0.15)';
                  e.currentTarget.style.transform = 'scale(1)';
                  e.currentTarget.style.boxShadow = '0 0 20px rgba(239,68,68,0.15)';
                }}
              >
                DISMISS
              </button>
            </div>
          </div>
        </div>
      )}
      <div ref={pageRef} className={`stock-page ${expanded ? "stock-expanded" : ""} ${expanded && ticketOpen ? "ticket-open" : ""} ${isIndex ? 'stock-page--index' : ''}`}>
      <div className="stock-left">
        <StockHeader
          companyName={companyName}
          symbol={symbol}
          price={price}
          change={change}
          percent={percent}
          timeframe={timeframe}
          marketState={simActive ? "SIMULATION" : marketState}
          simulatedTime={simTime}
          quote={quote}
          profile={profile}
          onOpenAlert={isIndex ? undefined : () => {
            setShowAlertBox((prev) => !prev);
          }}
          isAlertOpen={showAlertBox}
        />
        <div className="chart-controls">
            {expanded && <div className="focus-quote">
              <strong>{simActive ? "Replay · " : ""}{symbol.replace(/\.(NS|BO)$/i, "")}</strong>
              <span>{price == null ? "—" : "₹" + price.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
            </div>}
            {!simActive && <TimeframeBar compact={expanded}
              active={timeframe}
              onChange={setTimeframe}
            />}

            <div className="chart-type-toggle" role="group" aria-label="Chart type">
              <button
                type="button" title="Line" aria-label="Line" aria-pressed={chartType === "line"}
                className={chartType === "line" ? "active" : ""}
                onClick={() => setChartType("line")}
              >
                <ChartLine size={19} aria-hidden="true" />
              </button>
              <button
                type="button" title="Candles" aria-label="Candles" aria-pressed={chartType === "candle"}
                className={chartType === "candle" ? "active" : ""}
                onClick={() => setChartType("candle")}
              >
                <ChartCandlestick size={19} aria-hidden="true" />
              </button>
            </div>
            <ChartDropdown value={selectedInterval} options={choices}
              onChange={value => setPreferredInterval(value as Interval)} />

            {expanded && showDepth && <button type="button" className="focus-ticket"
              aria-expanded={depthOpen} disabled={orderBusy}
              onClick={() => { setTicketOpen(false); setDepthOpen(!depthOpen); }}>Depth</button>}
            {expanded && !isIndex && (
              <button type="button" className="focus-ticket"
                ref={ticketTrigger} aria-expanded={ticketOpen} aria-controls="stock-order-window"
                disabled={orderBusy || (simActive && !simSessionId)}
                onClick={() => {
                  if (!user) { exitChart(); onLoginClick(); return; }
                  setDepthOpen(false);
                  setTicketOpen(!ticketOpen);
                }}>
                <PanelsTopLeft size={17} aria-hidden /> Order
              </button>
            )}
            <button type="button" className="focus-toggle" onClick={toggleChart}
              aria-label={expanded ? "Exit fullscreen" : "Fullscreen chart"}
              title={expanded ? "Exit fullscreen (Esc)" : "Fullscreen chart"}>
              {expanded ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
            </button>
            <button
              className="terminal-btn"
              onClick={() => window.open(`https://www.tradingview.com/chart/?symbol=NSE:${(symbol || "").replace(".NS", "")}`, "_blank")}
            >
              <span>Terminal</span>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path>
                <polyline points="15 3 21 3 21 9"></polyline>
                <line x1="10" y1="14" x2="21" y2="3"></line>
              </svg>
            </button>
        </div>

        <div className="main-chart-container">
          {loading && <GraphSkeleton />}
          {!loading && !chartBars.length && !simActive && <p role="status">No candles available for this interval. Try another interval or range.</p>}

          <StockIndicators expanded={expanded} bars={chartBars} daily={timeframe === "1D" || simActive} loading={loading}>
          {overlays => !loading && (() => {
            const replayDisplayTrades = simActive
              ? simTrades.filter((t: any) => {
                  const rawDate = t.createdAtIST || t.created_at || t.createdAt;
                  const tTime = typeof rawDate === 'number' ? rawDate : new Date(rawDate).getTime();
                  return !simTime || isNaN(tTime) || tTime <= simTime + 30000;
                })
              : realTrades;

            return (
              <div className="stock-price-pane" style={{ height: "400px", width: "100%", position: "relative" }}>
                {chartType === "line" ? (
                  <StockChartIndia
                    lineData={chartBars.map(bar => ({ x: bar.x, y: bar.c }))}
                    indicatorSeries={overlays}
                    timeframe={simActive ? "1D" : timeframe}
                    referencePrice={baseline}
                    marketState={simActive ? "SIMULATION" : (marketState ?? "")}
                    trades={replayDisplayTrades}
                    percent={percent.toString()}
                    pendingSL={simActive ? [] : pendingSL}
                  />
                ) : (() => {
                  let fixedRange = undefined;
                  if (timeframe === "1D" || simActive) {
                    const anchorTs = data.length > 0 ? data[data.length - 1].x : Date.now();
                    const d = new Date(anchorTs);
                    const marketOpen = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 9, 15, 0);
                    const marketClose = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 15, 30, 0);
                    fixedRange = { min: marketOpen / 1000, max: Math.max(marketClose, anchorTs) / 1000 };
                  }
                  return <StockChart overlays={overlays} data={formattedData} fixedXRange={fixedRange} />;
                })()}
              </div>
            );
          })()}

          </StockIndicators>
        </div>
        {showDepth && <MarketDepth symbol={symbol} hidden={expanded && !depthOpen}
          closed={marketState === "CLOSED"} busy={orderBusy}
          onPick={(side, price) => {
            if (!user) { if (expanded) exitChart(); onLoginClick(); return; }
            setDepthDraft({symbol, side, price});
            if (expanded) { setDepthOpen(false); setTicketOpen(true); }
            else if (compact) setOrderSide(side);
          }} />}

        <div style={{ marginTop: '2px', marginBottom: '8px' }}>
          <ReplayControls
            isActive={simActive}
            isDataLoaded={simFullData.length > 0}
            selectedDate={simDate}
            simulatedTime={simTime}
            speed={simSpeed}
            onToggleActive={toggleSimulation}
            onDateChange={(d) => { setSimDate(d); setSimFullData([]); setSimTime(null); setSimPlaying(false); }}
            onSpeedChange={setSimSpeed}
            onPlayPause={() => setSimPlaying(!simPlaying)}
            onLoadData={loadSimulationData}
            isPlaying={simPlaying}
            totalTicks={simFullData.length}
            currentTick={simFullData.findIndex(c => c.x === simTime)}
            onSeek={(idx) => {
              if (simFullData[idx]) {
                setSimTime(simFullData[idx].x);
                const visibleCandles = simFullData.filter(c => c.x <= simFullData[idx].x);
                if (visibleCandles.length > 0) {
                  const lastCandle = visibleCandles[visibleCandles.length - 1];
                  setPrice(lastCandle.c);
                  setChange(lastCandle.c - simFullData[0].o);
                  setPercent(((lastCandle.c - simFullData[0].o) / simFullData[0].o) * 100);
                  setData(visibleCandles);

                }
              }
            }}
          />
        </div>

        {/* Replay History — only shown when sim is active */}
        {simActive && (
          <ReplayHistory
            symbol={symbol}
            activeSessionId={simSessionId}
          />
        )}

        {/* ── CONSTITUENT STOCKS / HOLDINGS (For Indices & Mutual Funds/ETFs) ── */}
        {(isIndex || isFund) && (
          <ConstituentsContainer
            symbol={symbol}
            companyName={companyName}
            isIndex={isIndex}
            isFund={isFund}
          />
        )}

        {!isIndex && !isFund && <StockSectorAlerts symbol={symbol} />}
        {!isIndex && !isFund && <StockPerformance quote={quote} />}
        {!isIndex && <CompanyProfile symbol={symbol} companyName={companyName} />}

      </div>
      {!isIndex && (
        <div className="stock-right" id="stock-order-window"
          role={expanded && ticketOpen ? "dialog" : undefined}
          aria-label={expanded && ticketOpen ? "Order window" : undefined}>
          {expanded && ticketOpen && <OrderWindowHandle busy={orderBusy} close={closeTicket}
            title={(simActive ? "Replay · " : "") + symbol.replace(/\.(NS|BO)$/i, "") + " order"} />}
          {/* Smooth shifting Inline Alert Component above OrderPanel */}
          {!expanded && showAlertBox && (() => {
            const alertForm = (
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
                    onClick={() => setShowAlertBox(false)}
                    title="Close"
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
                      onClick={() => setShowAlertBox(false)}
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
            );
            return compact ? (
              <StockSheet title={symbol.replace(/\.(NS|BO)$/i, "")} busy={alertSubmitting} onDismiss={() => setShowAlertBox(false)}>
                {alertForm}
              </StockSheet>
            ) : alertForm;
          })()}

          {(!compact || orderSide || (expanded && ticketOpen)) && (() => {
            const panel = simActive ? (
            <ReplayTradeWidget
              initialTab={orderSide ?? "BUY"}
              onBusyChange={setOrderBusy}
              symbol={symbol}
              companyName={companyName}
              currentPrice={price ?? 0}
              simulatedTime={simTime}
              sessionId={simSessionId}
              heldQty={simHeldQty}
              simCash={simCash}
              token={token}
              onTradeSuccess={fetchSimState}
            />
          ) : (
            <OrderPanel
              depthDraft={depthDraft?.symbol === symbol ? depthDraft : null}
              clearDraft={() => setDepthDraft(null)}
              key={symbol}
              initialTab={orderSide ?? "BUY"}
              initialMode={orderSide === "SELL" && !deliveryQty && intradayQty > 0 ? "Intraday" : "Delivery"}
              onBusyChange={setOrderBusy}
              inSheet={!!orderSide || (expanded && compact)}
              companyName={companyName}
              symbol={symbol}
              price={price ?? 0}
              changePercent={percent}
              fullExchangeName={quote?.fullExchangeName === "BSE" ? "BSE" : "NSE"}
              onLoginClick={onLoginClick}
              trades={realTrades}
              availableQty={availableQty}
              intradayQty={intradayQty}
              deliveryQty={deliveryQty}
              refresh={refresh}
              rerefresh={rerefresh}
            />
            );
            return orderSide ? (
              <StockSheet title={(simActive ? "Replay · " : "") + symbol.replace(/\.(NS|BO)$/i, "")}
                busy={orderBusy} onDismiss={() => setOrderSide(null)}>
                {panel}
              </StockSheet>
            ) : <div className={expanded ? "ticket-body" + (compact ? " stock-sheet" : "") : "stock-order-content"}>{panel}</div>;
          })()}
          {!expanded && <CompanyNewsPanel symbol={symbol} />}
        </div>
      )}
    </div>

    {!expanded && compact && !isIndex && !showAegisSidebar && (
      <div className="stock-action-dock" role="group" aria-label="Stock actions">
        <button className="stock-ask" onClick={() => setShowAegisSidebar(true)}>
          <img src={aegisLogo} alt="" />AEGIS
        </button>
        {(["BUY", "SELL"] as const).map(side => (
          <button key={side} className={side === "BUY" ? "stock-buy" : "stock-sell"}
            aria-haspopup="dialog" disabled={orderBusy || (simActive && !simSessionId)}
            onClick={() => {
              if (!user) return onLoginClick();
              setOrderSide(side);
            }}>
            {simActive ? "Replay " : ""}{side === "BUY" ? "Buy" : "Sell"}
          </button>
        ))}
      </div>
    )}
    {!expanded && !showAegisSidebar && (!compact || isIndex) && (
      <button
        type="button"
        className="aegis-right-edge-tab"
        onClick={() => setShowAegisSidebar(true)}
        title={`Open AEGIS for ${symbol.replace(/\.(NS|BO)$/i, "")}`}
        aria-label="Open AEGIS sidebar"
      >
        <img src={aegisLogo} alt="AEGIS" />
        <span>AEGIS</span>
      </button>
    )}

    <AegisStockSidebar
      isOpen={showAegisSidebar}
      onClose={() => setShowAegisSidebar(false)}
      symbol={symbol}
      companyName={companyName}
      price={price}
      change={change}
      percent={percent}
      sector={profile?.sector}
      industry={profile?.industry}
      onLoginClick={onLoginClick}
    />
    </>
  );
}
