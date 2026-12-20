import { useTheme } from "../../context/ThemeContext";
import { useState, useRef, useEffect, useContext, useCallback } from "react";
import { X, Clock } from "lucide-react";
import { AuthContext } from "../../auth/AuthProvider";
import StockLogo from "../common/StockLogo";
import aegisLogo from "../../assets/logos/aegis.png";
import { HOST } from "../../config/api";
import { AegisIcons as I, SmartMessage } from "../../pages/AegisPage";
import "../../Styles/Aegis.css";
import "../../Styles/AegisStockSidebar.css";

interface TempMessage {
  id: string;
  role: "user" | "ai";
  content: string;
  time: string;
  isStreaming?: boolean;
  statuses?: string[];
  model?: string;
}

interface AegisStockSidebarProps {
  isOpen: boolean;
  onClose: () => void;
  symbol: string;
  companyName?: string;
  price?: number | null;
  change?: number;
  percent?: number;
  sector?: string;
  industry?: string;
  onLoginClick?: () => void;
}

export default function AegisStockSidebar({
  isOpen,
  onClose,
  symbol,
  companyName,
  price,
  change = 0,
  percent = 0,
  sector,
  industry,
  onLoginClick,
}: AegisStockSidebarProps) {
  const { user } = useContext(AuthContext);

  // Ephemeral in-memory messages only — never saved to MongoDB or localStorage
  const [messages, setMessages] = useState<TempMessage[]>([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const { theme, toggle } = useTheme();
  const isDark = theme === "dark";
  const [selectedModel, setSelectedModel] = useState<string>(
    () => localStorage.getItem("aegis-selected-model") || "gemini-3.5-flash-lite"
  );
  const [isModelDropdownOpen, setIsModelDropdownOpen] = useState(false);
  const [drawerWidth, setDrawerWidth] = useState<number>(460);
  const [isResizing, setIsResizing] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const modelDropdownRef = useRef<HTMLDivElement>(null);

  // Drag-to-resize handler on the left edge of the drawer
  const handleResizeStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    setIsResizing(true);
    const onMouseMove = (moveEvent: MouseEvent) => {
      const maxW = Math.min(860, Math.floor(window.innerWidth * 0.85));
      const newWidth = Math.max(340, Math.min(maxW, window.innerWidth - moveEvent.clientX));
      setDrawerWidth(newWidth);
    };
    const onMouseUp = () => {
      setIsResizing(false);
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  }, []);

  const cleanSymbol = symbol.toUpperCase().replace(/\.(NS|BO)$/i, "");
  const isPositive = change >= 0;
  const firstName = user?.displayName?.split(" ")[0] ?? "there";
  const initials = (user?.displayName?.[0] ?? user?.email?.[0] ?? "S").toUpperCase();

  // Reset temporary chat whenever the user navigates to a different stock
  useEffect(() => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    setMessages([]);
    setInput("");
    setStreaming(false);
  }, [symbol]);

  // Close on Escape key
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, onClose]);

  // Close model dropdown on outside click
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (modelDropdownRef.current && !modelDropdownRef.current.contains(e.target as Node)) {
        setIsModelDropdownOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  // Scroll to bottom when new user message is added
  useEffect(() => {
    if (messagesEndRef.current?.parentElement) {
      messagesEndRef.current.parentElement.scrollTo({
        top: messagesEndRef.current.parentElement.scrollHeight,
        behavior: "smooth",
      });
    }
  }, [messages.length]);

  const handleClearTempChat = () => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    setMessages([]);
    setInput("");
    setStreaming(false);
  };

  const handleStop = useCallback(() => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    setStreaming(false);
    setMessages((prev) => prev.map((m) => (m.isStreaming ? { ...m, isStreaming: false } : m)));
  }, []);

  const handleSend = useCallback(
    async (forcedText?: string) => {
      const text = (forcedText ?? input).trim();
      if (!text || streaming) return;

      if (!user) {
        onLoginClick?.();
        return;
      }

      const now = new Date().toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
      const userMsg: TempMessage = {
        id: crypto.randomUUID(),
        role: "user",
        content: text,
        time: now,
      };
      const aiMsg: TempMessage = {
        id: crypto.randomUUID(),
        role: "ai",
        content: "",
        time: now,
        isStreaming: true,
        model: selectedModel,
      };

      setMessages((prev) => [...prev, userMsg, aiMsg]);
      if (!forcedText) setInput("");
      setStreaming(true);

      const stockContext = `[Stock Page Temporary Enquiry | Symbol: ${symbol} (${cleanSymbol})${
        companyName ? `, Company: ${companyName}` : ""
      }${price != null ? `, Price: ₹${price.toFixed(2)}` : ""}${
        sector ? `, Sector: ${sector}` : ""
      }${industry ? `, Industry: ${industry}` : ""}]`;

      const history = [...messages, userMsg].map((m, idx, arr) => ({
        id: m.id,
        role: m.role === "ai" ? "assistant" : "user",
        content: idx === arr.length - 1 ? `${stockContext}\n${m.content}` : m.content,
      }));

      abortRef.current = new AbortController();

      try {
        const res = await fetch(`${HOST}/api/ai/aegis/chat`, {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            messages: history,
            temporary: true,
            uid: user.uid,
            displayName: user.displayName,
            mode: "deep",
            model: selectedModel,
          }),
          signal: abortRef.current.signal,
        });

        if (!res.ok || !res.body) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === aiMsg.id
                ? { ...m, content: "⚠️ Failed to reach AEGIS. Please try again.", isStreaming: false }
                : m
            )
          );
          setStreaming(false);
          return;
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = "";
        let firstDataReceived = false;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const lines = buf.split("\n");
          buf = lines.pop() ?? "";

          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith("data: ")) continue;
            try {
              const evt = JSON.parse(trimmed.slice(6));
              if (evt.type === "status") {
                setMessages((prev) =>
                  prev.map((m) =>
                    m.id === aiMsg.id ? { ...m, statuses: [...(m.statuses || []), evt.text] } : m
                  )
                );
                firstDataReceived = true;
              } else if (evt.type === "token") {
                setMessages((prev) =>
                  prev.map((m) =>
                    m.id === aiMsg.id
                      ? { ...m, content: firstDataReceived ? m.content + evt.text : evt.text }
                      : m
                  )
                );
                firstDataReceived = true;
              } else if (evt.type === "model") {
                setMessages((prev) =>
                  prev.map((m) => (m.id === aiMsg.id ? { ...m, model: evt.model } : m))
                );
              } else if (evt.type === "done") {
                setMessages((prev) =>
                  prev.map((m) => (m.id === aiMsg.id ? { ...m, isStreaming: false } : m))
                );
              } else if (evt.type === "error") {
                setMessages((prev) =>
                  prev.map((m) =>
                    m.id === aiMsg.id ? { ...m, content: `⚠️ ${evt.text}`, isStreaming: false } : m
                  )
                );
              }
            } catch {
              /* partial */
            }
          }
        }

        setMessages((prev) =>
          prev.map((m) => (m.id === aiMsg.id ? { ...m, isStreaming: false } : m))
        );
      } catch (err: any) {
        if (err?.name === "AbortError") {
          setMessages((prev) =>
            prev.map((m) => (m.id === aiMsg.id ? { ...m, isStreaming: false } : m))
          );
        } else {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === aiMsg.id
                ? { ...m, content: "⚠️ Connection lost. Please try again.", isStreaming: false }
                : m
            )
          );
        }
      } finally {
        setStreaming(false);
      }
    },
    [input, streaming, user, onLoginClick, selectedModel, symbol, cleanSymbol, companyName, price, sector, industry, messages]
  );

  const onQuickAction = useCallback(
    (text: string) => {
      handleSend(text);
    },
    [handleSend]
  );

  const quickActions = [
    { icon: <I.ChartLine />, label: `Analyze ${cleanSymbol} fundamentals & valuation` },
    { icon: <I.Activity />, label: `Technical outlook & key levels for ${cleanSymbol}` },
    { icon: <I.Reports />, label: `Latest news & sentiment for ${cleanSymbol}` },
    { icon: <I.Shield />, label: `Bull vs Bear case for ${cleanSymbol}` },
  ];

  const showHero = messages.length === 0;

  return (
    <aside
      className={`aegis-shell aegis-stock-drawer-shell${isDark ? " dark" : " light"}${isOpen ? " open" : ""}${isResizing ? " resizing" : ""}`}
      style={{ width: `${drawerWidth}px` }}
      aria-label={`AEGIS temporary chat for ${cleanSymbol}`}
    >
      <div
        className="aegis-drawer-resize-handle"
        onMouseDown={handleResizeStart}
        title="Drag to resize AEGIS sidebar"
      />
        {/* ── HEADER ── */}
        <div className="aegis-stock-drawer-header">
          <div className="aegis-stock-drawer-top-row">
            <div className="aegis-brand-logo">
              <img src={aegisLogo} alt="AEGIS" className="aegis-brand-img" />
              <div>
                <div className="aegis-brand-name" style={{ fontSize: "16px", lineHeight: 1.2 }}>AEGIS</div>
                <div className="aegis-stock-drawer-temp-badge">
                  <Clock size={11} /> Temporary chat • Not saved
                </div>
              </div>
            </div>

            <div className="aegis-stock-drawer-actions">
              <button
                type="button"
                className="aegis-stock-drawer-btn pill"
                onClick={handleClearTempChat}
                title="New Temporary Chat"
              >
                <I.Plus /> New chat
              </button>
              <button
                type="button"
                className="aegis-stock-drawer-btn icon-only"
                onClick={toggle}
                title={isDark ? "Switch to light mode" : "Switch to dark mode"}
              >
                {isDark ? <I.Sun /> : <I.Moon />}
              </button>
              <button
                type="button"
                className="aegis-stock-drawer-btn icon-only"
                onClick={onClose}
                title="Close AEGIS"
              >
                <X size={16} />
              </button>
            </div>
          </div>

          <div className="aegis-stock-context-strip">
            <div className="aegis-stock-context-left">
              <StockLogo
                symbol={symbol}
                name={companyName}
                className="aegis-stock-context-logo"
                fallbackToAvatar
              />
              <div className="aegis-stock-context-meta">
                <span className="aegis-stock-context-sym">{cleanSymbol}</span>
                <span className="aegis-stock-context-name">{companyName || cleanSymbol}</span>
              </div>
            </div>
            <div className="aegis-stock-context-right">
              <span className="aegis-stock-context-price">
                {price != null
                  ? `₹${price.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                  : "--"}
              </span>
              <span className={`aegis-stock-context-chg ${isPositive ? "up" : "down"}`}>
                {isPositive ? "+" : "-"}
                {Math.abs(percent).toFixed(2)}%
              </span>
            </div>
          </div>
        </div>

        {/* ── MAIN AEGIS CANVAS ── */}
        <main className="aegis-main">
          <div className="aegis-bg-canvas" aria-hidden="true">
            <div className="aegis-orb" />
            <svg
              className="aegis-elegant-waves"
              viewBox="0 0 1600 900"
              preserveAspectRatio="xMidYMid slice"
              xmlns="http://www.w3.org/2000/svg"
              style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }}
            >
              <g fill="none" strokeLinecap="round">
                <path
                  d="M -200 1100 Q 500 200 900 550 T 1900 -200"
                  stroke="var(--elegant-wave-1, #e0ece4)"
                  strokeWidth="6"
                  className="aegis-wave-path"
                />
                <path
                  d="M -150 1200 Q 600 300 1000 650 T 2000 -100"
                  stroke="var(--elegant-wave-2, #ebf2ee)"
                  strokeWidth="10"
                  className="aegis-wave-path"
                />
              </g>
            </svg>
          </div>

          {showHero && (
            <div className="aegis-hero-container">
              <div className="aegis-hero">
                <div className="aegis-hero-logo-wrap">
                  <img src={aegisLogo} alt="AEGIS AI" className="aegis-hero-logo" />
                </div>
                <div className="aegis-hero-eyebrow">{cleanSymbol} • TEMPORARY SESSION</div>
                <h1 className="aegis-hero-heading">
                  <span className="aegis-hero-heading-white">Ask AEGIS about </span>
                  <span className="aegis-hero-heading-gold">{cleanSymbol}</span>
                </h1>
                <p className="aegis-hero-sub">
                  Ephemeral stock enquiry — chats are cleared when you switch stocks or close the session.
                </p>
              </div>
              <div className="aegis-quick-actions">
                {quickActions.map(({ icon, label }) => (
                  <button key={label} className="aegis-chip" onClick={() => handleSend(label)}>
                    {icon}
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {!showHero && (
            <div className="aegis-messages">
              {messages.map((msg) =>
                msg.role === "user" ? (
                  <div key={msg.id} className="aegis-msg-user">
                    <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end" }}>
                      <div className="aegis-msg-user-bubble">{msg.content}</div>
                      <div className="aegis-msg-user-time">{msg.time}</div>
                    </div>
                    <div className="aegis-msg-user-avatar">
                      {user?.photoURL ? (
                        <img
                          src={user.photoURL}
                          alt={firstName}
                          style={{ width: "100%", height: "100%", borderRadius: "50%", objectFit: "cover" }}
                        />
                      ) : (
                        initials
                      )}
                    </div>
                  </div>
                ) : (
                  <div key={msg.id} className="aegis-msg-ai">
                    <div className="aegis-msg-ai-avatar">
                      <img src={aegisLogo} alt="Aegis" className="aegis-ai-avatar-img" />
                    </div>
                    <div className="aegis-msg-ai-body">
                      {msg.isStreaming && msg.statuses && msg.statuses.length > 0 && !msg.content && (
                        (() => {
                          const activeStatus = msg.statuses[msg.statuses.length - 1];
                          const isThinkingOrSynthesis = /synthesiz|analyzing query|reasoning|thinking|structuring|planning/i.test(
                            activeStatus
                          );
                          if (isThinkingOrSynthesis) {
                            return (
                              <div className="aegis-thinking-candles">
                                <div className="aegis-candle up" />
                                <div className="aegis-candle down" />
                                <div className="aegis-candle up" />
                                <div className="aegis-candle down" />
                              </div>
                            );
                          }
                          return (
                            <div className="aegis-status-pill">
                              <div className="aegis-status-row">
                                <span className="aegis-status-dot">▲</span>
                                <span className="aegis-status-text" key={activeStatus}>
                                  {activeStatus}
                                </span>
                              </div>
                            </div>
                          );
                        })()
                      )}

                      {msg.content ? (
                        <SmartMessage content={msg.content} onAction={onQuickAction} />
                      ) : (
                        !msg.statuses?.length && (
                          <div className="aegis-thinking-candles">
                            <div className="aegis-candle up" />
                            <div className="aegis-candle down" />
                            <div className="aegis-candle up" />
                            <div className="aegis-candle down" />
                          </div>
                        )
                      )}

                      {!msg.isStreaming && msg.content && (
                        <div className="aegis-msg-ai-actions" style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                          <button
                            className="aegis-msg-ai-action-btn"
                            title="Copy"
                            onClick={() => navigator.clipboard.writeText(msg.content)}
                          >
                            <I.Copy />
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                )
              )}
              <div ref={messagesEndRef} />
            </div>
          )}

          {/* ── INPUT BAR (exact AegisPage structure) ── */}
          <div className="aegis-input-bar">
            <div className="aegis-input-inner">
              <textarea
                className="aegis-input-field"
                rows={1}
                placeholder={`Ask AEGIS about ${cleanSymbol}…`}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    handleSend();
                  }
                }}
                disabled={streaming}
              />

              <div className="aegis-custom-select-container" ref={modelDropdownRef}>
                <button
                  type="button"
                  className={`aegis-custom-select-trigger ${isModelDropdownOpen ? "open" : ""}`}
                  onClick={() => !streaming && setIsModelDropdownOpen((prev) => !prev)}
                  title={`Model: ${selectedModel} (click to switch)`}
                >
                  <span className="aegis-model-dot" />
                  <span className="aegis-model-label">
                    {selectedModel
                      .replace("gemini-", "")
                      .replace("-flash-lite", " Lite")
                      .replace("-flash", " Flash")
                      .replace("-hydrogen", " Pro")
                      .replace("openai/gpt-oss-", "GPT-")
                      .replace("qwen/qwen", "Qwen ")}
                  </span>
                  <span className={`aegis-select-arrow ${isModelDropdownOpen ? "open" : ""}`}>
                    <I.ChevDown />
                  </span>
                </button>

                {isModelDropdownOpen && (
                  <div className="aegis-custom-dropdown-menu">
                    <div className="aegis-dropdown-group-header">
                      <span className="aegis-group-tag gemini">Google Gemini</span>
                    </div>
                    {[
                      { id: "gemini-4-hydrogen", name: "Gemini 4 hydrogen", tag: "Flagship" },
                      { id: "gemini-3.8-flash", name: "Gemini 3.8 Flash", tag: "Fast" },
                      { id: "gemini-3.6-flash", name: "Gemini 3.6 Flash", tag: "Fast" },
                      { id: "gemini-3-flash", name: "Gemini 3 Flash", tag: "Fast" },
                      { id: "gemini-3.5-flash-lite", name: "Gemini 3.5 Flash Lite", tag: "Recommended" },
                      { id: "gemini-3.1-flash-lite", name: "Gemini 3.1 Flash Lite", tag: "Lite" },
                      { id: "gemini-2.5-flash-lite", name: "Gemini 2.5 Flash Lite", tag: "Lite" },
                      { id: "gemma-3-27b-it", name: "Gemma 3 27B", tag: "Free / Open" },
                    ].map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        className={`aegis-dropdown-item ${selectedModel === m.id ? "active" : ""}`}
                        onClick={() => {
                          setSelectedModel(m.id);
                          localStorage.setItem("aegis-selected-model", m.id);
                          setIsModelDropdownOpen(false);
                        }}
                      >
                        <div className="aegis-item-info">
                          <span className="aegis-item-name">{m.name}</span>
                          <span className="aegis-item-tag">{m.tag}</span>
                        </div>
                        {selectedModel === m.id && (
                          <span className="aegis-item-check">
                            <I.CheckCircle2 size={13} color="#10b981" />
                          </span>
                        )}
                      </button>
                    ))}

                    <div className="aegis-dropdown-group-header groq">
                      <span className="aegis-group-tag groq">Groq</span>
                    </div>
                    {[
                      { id: "openai/gpt-oss-120b", name: "gpt-oss-120b", tag: "120B" },
                      { id: "openai/gpt-oss-20b", name: "gpt-oss-20b", tag: "20B" },
                      { id: "qwen/qwen3.8-27b", name: "qwen3.8-27b", tag: "27B" },
                    ].map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        className={`aegis-dropdown-item ${selectedModel === m.id ? "active" : ""}`}
                        onClick={() => {
                          setSelectedModel(m.id);
                          localStorage.setItem("aegis-selected-model", m.id);
                          setIsModelDropdownOpen(false);
                        }}
                      >
                        <div className="aegis-item-info">
                          <span className="aegis-item-name">{m.name}</span>
                          <span className="aegis-item-tag groq">{m.tag}</span>
                        </div>
                        {selectedModel === m.id && (
                          <span className="aegis-item-check">
                            <I.CheckCircle2 size={13} color="#10b981" />
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <button
                className="aegis-send-btn"
                onClick={streaming ? handleStop : () => handleSend()}
                title={streaming ? "Stop" : "Send"}
                style={streaming ? { background: "#dc2626" } : {}}
              >
                {streaming ? <I.Loader /> : <I.Send />}
              </button>
            </div>
            <div className="aegis-input-disclaimer">
              Temporary session for {cleanSymbol} • AEGIS provides educational insights, not financial advice.
            </div>
          </div>
        </main>
      </aside>
  );
}
