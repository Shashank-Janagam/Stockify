import AgentStatus from "./AgentStatus";
import React, { useState, useEffect, useCallback } from "react";
import { useWebSocket } from "../../context/WebSocketContext";
import {
  ResponsiveContainer,
  ComposedChart,
  Area,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from "recharts";

const HOST = import.meta.env.VITE_HOST_ADDRESS || "";

import { AgentSettings, ApplyChanges, Review, modes, money, settings } from "./AgentSettings";

const time = (v: string) =>
  new Date(v).toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Kolkata",
  }) + " IST";
function SimulationResults({state, title}: {state:any; title:string}) {
  return <section className="ag-panel ag-stack">
    <h3>{title}</h3>
    {!state ? <small>Waiting for the first evaluation.</small> : <>
      <div className="ag-row"><b>{state.count || 0} simulated fills</b><b>Cash {money(state.cashBalance)}</b>
        <b>P&L {money(state.pnl)}</b></div>
      <small>Last observation {new Date(state.at).toLocaleString("en-IN")}
        {state.missing?.length > 0 && " · Last known prices for " + state.missing.join(", ")}</small>
      {state.positions.map((p:any)=><div className="ag-row" key={p.symbol}>
        <b>{p.symbol} × {p.quantity}</b><span>Average {money(p.avgPrice)} · Last {money(p.currentPrice)}</span>
      </div>)}
      {!!state.trades.length && <details><summary>Recent simulated fills (up to 100)</summary>
        {state.trades.map((t:any,i:number)=><div className="ag-row" key={i}>
          <span>{t.side} {t.quantity} {t.symbol} @ {money(t.price)}</span>
          <small>{new Date(t.at).toLocaleString("en-IN")}</small>
        </div>)}</details>}
    </>}
  </section>
}

function AgentTesting({agent}: {agent:any}) {
  const [result,setResult]=React.useState<any>(null);
  const [busy,setBusy]=React.useState(false);
  const [error,setError]=React.useState("");
  return <div className="ag-stack">
    {agent.autonomyLevel === "shadow" ?
      <SimulationResults title="Shadow portfolio" state={agent.shadow}/> :
      <div className="ag-panel">For a forward test, choose Shadow simulation under Edit limits → Permission. Simulated fills use a separate balance.</div>}
    <form className="ag-panel ag-stack" onSubmit={async e=>{
      e.preventDefault();
      const maxOrderAmount=Number(new FormData(e.currentTarget).get("cap"));
      setBusy(true); setResult(null); setError("");
      try {
        const res=await fetch(HOST+"/api/agents/"+agent.id+"/replay",{method:"POST",credentials:"include",
          headers:{"Content-Type":"application/json"}, body:JSON.stringify({maxOrderAmount,version:agent.policyVersion})});
        const data=await res.json();
        if(!res.ok) throw Error(data.message || "Replay failed.");
        setResult({...data,cap:maxOrderAmount});
      } catch(err){setError(err instanceof Error ? err.message : "Replay failed.");}
      finally {setBusy(false);}
    }}>
      <h3>Replay decisions</h3>
      <small>Compare the current buy cap with a trial cap on up to 500 recent checks across modes. Both start empty and use validated proposals, including unapproved ones. Current sizing and entry rules apply. Fills use observed prices without fees or slippage. No new AI decisions or orders.</small>
      <div className="ag-row"><label>Trial buy cap (₹, 0 removes cap)
        <input name="cap" type="number" min="0" step="0.01" required defaultValue={agent.maxOrderAmount || 5000}/></label>
        <button className="ag-primary" disabled={busy}>{busy ? "Replaying…" : "Compare"}</button></div>
      {error && <span role="alert">{error}</span>}
    </form>
    {result && (result.trial.checks ? <>
      <small>{result.trial.checks} checks from {new Date(result.trial.start).toLocaleString("en-IN")}</small>
      <SimulationResults title="Current limits" state={result.baseline.state}/>
      <SimulationResults title={result.cap ? "Trial cap · "+money(result.cap) : "Trial without buy cap"} state={result.trial.state}/>
      <details className="ag-panel"><summary>{result.trial.skipped.length} skipped trial proposals</summary>
        {result.trial.skipped.map((v:any,i:number)=><p key={i}>{new Date(v.at).toLocaleString("en-IN")} · {v.symbol} · {v.reason}</p>)}</details>
    </> : <p>No recorded proposals yet. Run a check when quotes are available.</p>)}
  </div>
}

const tabs = ["Overview", "Decisions", "Positions", "Strategy", "Performance", "Testing", "Activity"];
function Decision({ event, open = false }: { event: any; open?: boolean }) {
  const d = event.details || {};
  return (
    <details className="ag-line" open={open}>
      <summary>
        {d.action} {d.symbol} · {time(event.timestamp)}
        <div>{event.description}</div>
      </summary>
      <div className="ag-stack">
        {d.cutoff && (
          <small>
            {d.scheduled ? "Scheduled" : "Manual"} · {time(new Date(d.cutoff * 1000).toISOString())} ·{" "}
            {d.scanned} quotes · v{d.version}
          </small>
        )}
        {d.indicators && (
          <div className="ag-actions">
            {Object.entries(d.indicators).map(
              ([key, val]) =>
                val != null && (
                  <span className="ag-tag" key={key}>
                    {key} {String(val)}
                  </span>
                ),
            )}
          </div>
        )}
        {d.filter && d.filter !== "any" && d.proposal === "BUY" && (
          <div>
            Entry check ·{" "}
            {d.filter.startsWith("rsi")
              ? "RSI 14 " + (d.filter === "rsiBelow" ? "< " : "> ") + d.threshold
              : "EMA 9 " + (d.filter === "emaBullish" ? ">" : "<") + " EMA 21"}{" "}
            · {d.required} closed bars
            {d.evidence?.map((bar: any, i: number) => (
              <small key={i}>
                {" "}
                · {d.filter.startsWith("rsi") ? bar.rsi14 : bar.ema9 + " / " + bar.ema21}
              </small>
            ))}
          </div>
        )}
        {d.sizing && (
          <div>
            Wallet {money(d.wallet)} · Budget left {money(d.cash)} · Risk cap {money(d.sizing.allocation)}
            {d.sizing.orderLimit && " · Buy cap " + money(d.sizing.orderLimit)} · Exposure left{" "}
            {money(d.sizing.exposureLeft)}
          </div>
        )}
        {d.quantity && (
          <div>
            Proposal · {d.quantity} × {money(d.price)} = {money(d.price * d.quantity)}
          </div>
        )}
        {d.validation && (
          <small>
            Checks · {String(d.validation).replaceAll("_", " ")} · Daily P&L {money(d.dailyPnl)}
          </small>
        )}
      </div>
    </details>
  );
}

interface AgentWorkspaceViewProps {
  agentId: string;
  onBackToChat: () => void;
  onAgentsChanged?: () => void;
}

export const AgentWorkspaceView: React.FC<AgentWorkspaceViewProps> = ({
  agentId,
  onBackToChat,
  onAgentsChanged,
}) => {
  const [agent, setAgent] = useState<any>(null);
  const [activity, setActivity] = useState<any[]>([]);
  const [approvals, setApprovals] = useState<any[]>([]);
  const [monitors, setMonitors] = useState<any[]>([]);
  const [watchedSymbols, setWatchedSymbols] = useState<string[]>([]);
  const [livePrices, setLivePrices] = useState<Record<string, { price: number; percent: number }>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [cmdInput, setCmdInput] = useState("");
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [tab, changeTab] = useState("Overview");
  const [decisions, setDecisions] = useState<any[]>([]);
  const [editing, edit] = useState<any>(null);
  const [preview, review] = useState<any>(null);
  const [draft, setDraft] = useState<any>(null);
  const [exits, setExits] = useState<any>(null);
  const sequence = React.useRef(0);
  const [selectedStock, setSelectedStock] = useState<string | null>(null);
  const [stockIndicators, setStockIndicators] = useState<any>(null);
  const [loadingIndicators, setLoadingIndicators] = useState(false);
  const { lastMessage, subscribe, unsubscribe } = useWebSocket();

  const loadAgent = useCallback(async () => {
    const request = ++sequence.current;
    try {
      const res = await fetch(`${HOST}/api/agents/${agentId}`, { credentials: "include" });
      if (!res.ok) throw Error("Refresh failed");
      const data = await res.json();
      if (request !== sequence.current) return;
      if (data.success) {
        setDecisions(data.decisions || []);
        setAgent(data.agent);
        setActivity(data.activity || []);
        setApprovals(data.approvals || []);
        setMonitors(data.monitors || []);
        setWatchedSymbols(data.watchedSymbols || []);
        if (Array.isArray(data.liveQuotes)) {
          setLivePrices((prev) => {
            const next = { ...prev };
            for (const q of data.liveQuotes) {
              if (q?.symbol && q.price > 0) {
                next[q.symbol] = { price: Number(q.price), percent: Number(q.percent || 0) };
              }
            }
            return next;
          });
        }
      }
    } catch {
      if (request === sequence.current) setStatusNote("Could not refresh. Displayed values may be stale.");
    } finally {
      setLoading(false);
    }
  }, [agentId]);

  useEffect(() => {
    setLoading(true);
    loadAgent();
  }, [loadAgent]);

  // Auto-refresh while active
  useEffect(() => {
    if (!agent || (agent.status === "stopped" && !agent.pendingOrder)) return;
    const timer = setInterval(loadAgent, 8000);
    return () => clearInterval(timer);
  }, [agent?.status, agent?.pendingOrder, loadAgent]);

  // Live refresh selected stock indicators after each minute closes
  useEffect(() => {
    if (!selectedStock) return;
    let active = true;
    const refreshInd = async () => {
      try {
        const res = await fetch(
          `${HOST}/api/agents/${agentId}/indicators/${encodeURIComponent(selectedStock)}`,
          {
            credentials: "include",
          },
        );
        const data = await res.json();
        if (active && data.success && data.indicators) {
          setStockIndicators(data.indicators);
        }
      } catch {
        /* ignore */
      }
    };
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      timer = setTimeout(
        async () => {
          await refreshInd();
          if (active) schedule();
        },
        62000 - (Date.now() % 60000),
      );
    };
    schedule();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [selectedStock, agentId]);

  // Subscribe to WebSocket live ticks for all watched symbols & positions
  useEffect(() => {
    const syms = new Set<string>(watchedSymbols);
    for (const p of agent?.positions || []) {
      if (p?.symbol) syms.add(p.symbol);
    }
    const list = Array.from(syms);
    list.forEach((s) => subscribe("STOCK_LIVE", { symbol: s, interval: "1m" }));
    return () => {
      list.forEach((s) => unsubscribe("STOCK_LIVE", { symbol: s, interval: "1m" }));
    };
  }, [watchedSymbols.join(","), (agent?.positions || []).map((p: any) => p.symbol).join(",")]);

  // Apply incoming TICK_PRICE updates immediately to livePrices & open positions
  useEffect(() => {
    if (!lastMessage || lastMessage.type !== "TICK_PRICE") return;
    const clean = String(lastMessage.symbol || "")
      .replace(/\.(NS|BO)$/i, "")
      .toUpperCase();
    const { price, percent } = lastMessage.data || {};
    if (!clean || price == null) return;
    const numPrice = Number(price);
    const numPct = Number(percent || 0);

    setLivePrices((prev) => ({ ...prev, [clean]: { price: numPrice, percent: numPct } }));
    setAgent((prev: any) => {
      if (!prev || !Array.isArray(prev.positions)) return prev;
      let changed = false;
      const nextPositions = prev.positions.map((p: any) => {
        const pClean = String(p.symbol || "")
          .replace(/\.(NS|BO)$/i, "")
          .toUpperCase();
        if (pClean === clean) {
          changed = true;
          return { ...p, currentPrice: numPrice };
        }
        return p;
      });
      if (!changed) return prev;
      const invested = nextPositions.reduce(
        (sum: number, p: any) => sum + Number(p.quantity || 0) * Number(p.currentPrice || p.avgPrice || 0),
        0,
      );
      const totalValue = Number(prev.cashBalance || 0) + invested;
      const vCap = Number(prev.virtualCapital || 100000);
      const pnl = totalValue - vCap;
      const pnlPercent = vCap > 0 ? (pnl / vCap) * 100 : 0;
      return { ...prev, positions: nextPositions, totalValue, pnl, pnlPercent };
    });
  }, [lastMessage]);

  async function action(path: string, body: any = {}, method = "POST") {
    if (busy) return;
    setBusy(true);
    setStatusNote(null);
    try {
      const res = await fetch(HOST + "/api/agents/" + agentId + path, {
        method,
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version: agent.policyVersion, ...body }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw Error(data.message || "Request failed.");
      if (data.preview) {
        edit(agent);
        review(data.preview);
        changeTab("Strategy");
        return;
      }
      if (data.orders) {
        setExits({ orders: data.orders, prompt: body.prompt, version: data.version });
        return;
      }
      setExits(null);
      setCmdInput("");
      if (method === "DELETE") {
        onBackToChat();
        onAgentsChanged?.();
        return;
      }
      setStatusNote(
        data.message ||
          (path === "/approve"
            ? body.decision === "approve"
              ? "Approved · Awaiting order confirmation."
              : "Proposal skipped."
            : path === "/run"
              ? "Evaluation finished. See Decisions."
              : "Updated."),
      );
      await loadAgent();
      onAgentsChanged?.();
    } catch (e) {
      setStatusNote((e as Error).message);
      await loadAgent();
    } finally {
      setBusy(false);
    }
  }
  const status = (v: any) => action("/status", v, "PATCH");
  const stockRequest = React.useRef(0);
  const handleSelectStock = async (sym: string) => {
    const request = ++stockRequest.current;
    const clean = sym.replace(/\.(NS|BO)$/i, "").toUpperCase();
    if (selectedStock === clean) {
      setSelectedStock(null);
      setStockIndicators(null);
      return;
    }
    setSelectedStock(clean);
    setLoadingIndicators(true);
    setStockIndicators(null);
    try {
      const res = await fetch(`${HOST}/api/agents/${agentId}/indicators/${encodeURIComponent(clean)}`, {
        credentials: "include",
      });
      const data = await res.json();
      if (request === stockRequest.current && data.success && data.indicators) {
        setStockIndicators(data.indicators);
      }
    } catch {
      if (request === stockRequest.current) setStockIndicators(null);
    } finally {
      if (request === stockRequest.current) setLoadingIndicators(false);
    }
  };

  if (loading && !agent) {
    return (
      <div
        style={{ padding: "32px", maxWidth: "960px", margin: "0 auto", color: "#64748b", fontSize: "14px" }}
      >
        Loading agent workspace...
      </div>
    );
  }

  if (!agent) {
    return (
      <div style={{ padding: "32px", maxWidth: "960px", margin: "0 auto" }}>
        <p style={{ color: "#ef4444" }}>Agent not found.</p>
        <button
          onClick={onBackToChat}
          style={{ padding: "8px 14px", borderRadius: "8px", border: "1px solid #cbd5e1", cursor: "pointer" }}
        >
          Back to Chat
        </button>
      </div>
    );
  }

  const positions = agent.positions || [];
  const running = agent.status === "running";
  const mode = modes[agent.autonomyLevel as keyof typeof modes];
  const perf = agent.performance;
  const automatic = running && agent.autonomyLevel === "autonomous";
  const openSettings = () => {
    edit(agent);
    setDraft(null);
    review(null);
    changeTab("Strategy");
  };
  const propose = (prompt: string) => action("/command", { prompt });
  const done = () => {
    edit(null);
    review(null);
    setCmdInput("");
    setStatusNote("Settings applied. Prior approvals expired.");
    void loadAgent();
    onAgentsChanged?.();
  };
  const controls = (
    <div className="ag-actions">
      {running ? (
        <button disabled={busy} onClick={() => status({ entriesPaused: !agent.entriesPaused })}>
          {agent.entriesPaused ? "Resume entries" : "Pause entries"}
        </button>
      ) : (
        <button className="ag-primary" disabled={busy} onClick={() => status({ status: "running" })}>
          Start agent
        </button>
      )}
      <button disabled={busy} onClick={openSettings}>
        Edit limits
      </button>
      <button
        disabled={busy || (!running && agent.status !== "monitoring") || agent.pendingOrder}
        onClick={() => action("/run")}
      >
        Check now
      </button>
      {agent.status !== "stopped" && (
        <button
          className="ag-danger"
          disabled={busy}
          onClick={() => {
            if (
              window.confirm(
                "Stop this agent and discard run-only changes? Open positions and submitted orders remain. Automatic exits stop.",
              )
            )
              status({ status: "stopped" });
          }}
        >
          Stop agent
        </button>
      )}
    </div>
  );
  return (
    <div className="ag-ui ag-scroll">
      <div className="ag-wrap ag-stack">
        <div className="ag-row">
          <button onClick={onBackToChat}>← Back</button>
          <small>AEGIS · Paper trading</small>
        </div>
        <div className="ag-row">
          <div>
            <h2>{agent.name}</h2>
            <small>
              {agent.marketUniverse} · {mode} · Checks every {agent.intervalMinutes || 1} min
            </small>
          </div>
          <span className="ag-tag">
            {agent.marketState === "sleeping" ? "Sleeping · resumes at 09:15 IST" : agent.status}
            {running && agent.entriesPaused ? " · Entries paused" : ""}
            {agent.runOverride ? " · This run" : ""}
          </span>
        </div>
        {controls}
        {statusNote && (
          <div role="status" className="ag-note">
            {statusNote}
          </div>
        )}
        {exits && (
          <div className="ag-panel ag-stack">
            <h3>Confirm paper exits</h3>
            {exits.orders.map((o: any) => (
              <div key={o.symbol}>
                Sell {o.quantity} {o.symbol} at market
              </div>
            ))}
            <small>Orders are submitted in sequence after fills. Pause entries to prevent new buys.</small>
            <div className="ag-actions">
              <button disabled={busy} onClick={() => setExits(null)}>
                Cancel
              </button>
              <button
                disabled={busy}
                className="ag-danger"
                onClick={() =>
                  action("/command", { prompt: exits.prompt, confirm: exits.orders, version: exits.version })
                }
              >
                Confirm sell
              </button>
            </div>
          </div>
        )}
        <nav className="ag-tabs" aria-label="Agent sections">
          {tabs.map((t) => (
            <button key={t} aria-pressed={tab === t} onClick={() => changeTab(t)}>
              {t}
            </button>
          ))}
        </nav>
        {tab === "Testing" && <AgentTesting key={agent.id+"-"+agent.policyVersion} agent={agent}/>}
        {agent.autonomyLevel === "shadow" && tab !== "Testing" && <div className="ag-note">
          Shadow mode · Portfolio and performance totals below refer to paper orders. <button onClick={()=>changeTab("Testing")}>View simulation</button>
        </div>}
        {tab === "Overview" && (
          <>
            <div className="ag-panel ag-metrics">
              <div>
                <small>Budget left</small>
                <b>{money(agent.cashBalance)}</b>
                <small>of {money(agent.virtualCapital)}</small>
              </div>
              <div>
                <small>Available wallet</small>
                <b>{money(agent.walletAvailable)}</b>
                <small>After pending buys</small>
              </div>
              <div>
                <small>Positions</small>
                <b>
                  {positions.length} / {agent.maxOpenPositions}
                </b>
              </div>
              <div>
                <small>Total P&L</small>
                <b className={agent.pnl >= 0 ? "ag-good" : "ag-danger"}>{money(agent.pnl)}</b>
              </div>
            </div>
            <small>Agents share your wallet. A stock held or awaiting an order from another agent is blocked for new buys.</small>
            {approvals.map((app) => (
              <section key={app.id} className="ag-panel ag-stack">
                <h3>
                  Approval needed · {app.side} {app.quantity} {app.symbol}
                </h3>
                <div>
                  {money(app.price)} each · {money(app.price * app.quantity)} estimated
                </div>
                <div>{app.rationale}</div>
                <small>Expires {time(app.expiresAt)} · Market price rechecked before submission</small>
                <div className="ag-actions">
                  {["reject", "approve"].map((decision) => (
                    <button
                      key={decision}
                      className={decision === "approve" ? "ag-primary" : ""}
                      disabled={busy || !running || +new Date(app.expiresAt) <= Date.now()}
                      onClick={() => action("/approve", { decision, approvalId: app.id })}
                    >
                      {decision === "approve" ? "Approve" : "Skip"}
                    </button>
                  ))}
                </div>
              </section>
            ))}
            <div className="ag-panel">
              <h3>
                {agent.pendingOrder
                  ? "Waiting for a fill"
                  : approvals.length
                    ? "Awaiting approval"
                    : agent.evaluating
                      ? "Evaluating market"
                      : running
                        ? "Latest check"
                        : "Agent " + agent.status}
              </h3>
              <AgentStatus agent={agent} compact />
              <small>
                {automatic ? "Automatic exit monitoring enabled" : "Automatic exits off"} ·{" "}
                {agent.entryBlock || agent.objective}
              </small>
            </div>
            <section className="ag-panel">
              <h3>Why this decision?</h3>
              {decisions.length ? (
                decisions.slice(0, 3).map((d, i) => <Decision key={d._id} event={d} open={i === 0} />)
              ) : (
                <small>Waiting for the first check.</small>
              )}
            </section>
            <details className="ag-panel">
              <summary>Watchlist and indicators · {watchedSymbols.length}</summary>
              <div className="ag-feed">
                {watchedSymbols.map((sym) => {
                  const key = sym.replace(".NS", ""),
                    lp = livePrices[key];
                  return (
                    <button
                      key={key}
                      aria-pressed={selectedStock === key}
                      onClick={() => handleSelectStock(sym)}
                    >
                      {key} <small>{money(lp?.price)}</small>
                    </button>
                  );
                })}
              </div>
              {selectedStock && (
                <div
                  style={{
                    marginBottom: "12px",
                    padding: "10px 12px",
                    borderRadius: "10px",
                    border: "1px solid rgba(59,130,246,0.28)",
                    background: "rgba(59,130,246,0.06)",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      marginBottom: "8px",
                    }}
                  >
                    <div style={{ fontSize: "12.5px", fontWeight: 700 }}>
                      {selectedStock} Indicators
                      {stockIndicators?.signal && (
                        <span
                          style={{
                            marginLeft: "8px",
                            fontSize: "10px",
                            fontWeight: 700,
                            padding: "2px 7px",
                            borderRadius: "999px",
                            background:
                              stockIndicators.signal === "OVERSOLD" ||
                              stockIndicators.signal === "BULLISH_CROSS"
                                ? "#dcfce7"
                                : stockIndicators.signal === "OVERBOUGHT" ||
                                    stockIndicators.signal === "BEARISH_CROSS"
                                  ? "#fee2e2"
                                  : "#e2e8f0",
                            color:
                              stockIndicators.signal === "OVERSOLD" ||
                              stockIndicators.signal === "BULLISH_CROSS"
                                ? "#15803d"
                                : stockIndicators.signal === "OVERBOUGHT" ||
                                    stockIndicators.signal === "BEARISH_CROSS"
                                  ? "#b91c1c"
                                  : "#334155",
                          }}
                        >
                          {stockIndicators.signal}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedStock(null);
                        setStockIndicators(null);
                      }}
                      style={{
                        border: "none",
                        background: "transparent",
                        color: "var(--ag-muted)",
                        cursor: "pointer",
                        fontWeight: 700,
                      }}
                    >
                      ×
                    </button>
                  </div>
                  {loadingIndicators ? (
                    <div style={{ fontSize: "12px", color: "var(--ag-muted)" }}>
                      Loading indicators from Monitor...
                    </div>
                  ) : stockIndicators && stockIndicators.rsi14 != null ? (
                    <>
                      <div
                        style={{
                          display: "grid",
                          gridTemplateColumns: "repeat(auto-fit,minmax(116px,1fr))",
                          gap: "8px",
                          fontSize: "11.5px",
                          marginBottom: "10px",
                        }}
                      >
                        <div>
                          <span style={{ color: "var(--ag-muted)" }}>RSI (14):</span>{" "}
                          <strong>{stockIndicators.rsi14}</strong>
                        </div>
                        <div>
                          <span style={{ color: "var(--ag-muted)" }}>EMA (9):</span>{" "}
                          <strong style={{ color: "#f59e0b" }}>₹{stockIndicators.ema9}</strong>
                        </div>
                        <div>
                          <span style={{ color: "var(--ag-muted)" }}>EMA (21):</span>{" "}
                          <strong style={{ color: "var(--pb-blue,#368dd4)" }}>
                            ₹{stockIndicators.ema21}
                          </strong>
                        </div>
                        <div>
                          <span style={{ color: "var(--ag-muted)" }}>SMA (50):</span>{" "}
                          <strong>₹{stockIndicators.sma50}</strong>
                        </div>
                        <div>
                          <span style={{ color: "var(--ag-muted)" }}>MACD Hist:</span>{" "}
                          <strong>{stockIndicators.macdHist}</strong>
                        </div>
                        <div>
                          <span style={{ color: "var(--ag-muted)" }}>BB Range:</span>{" "}
                          <strong>
                            ₹{stockIndicators.bbLower}–₹{stockIndicators.bbUpper}
                          </strong>
                        </div>
                      </div>
                      {Array.isArray(stockIndicators.series) && stockIndicators.series.length > 1 && (
                        <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                          <div style={{ height: "160px", width: "100%" }}>
                            <ResponsiveContainer width="100%" height="100%">
                              <ComposedChart
                                data={stockIndicators.series}
                                margin={{ top: 4, right: 6, left: -12, bottom: 0 }}
                              >
                                <defs>
                                  <linearGradient id="agentPriceGrad" x1="0" y1="0" x2="0" y2="1">
                                    <stop offset="5%" stopColor="#10b981" stopOpacity={0.25} />
                                    <stop offset="95%" stopColor="#10b981" stopOpacity={0} />
                                  </linearGradient>
                                </defs>
                                <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.18)" />
                                <XAxis
                                  dataKey="time"
                                  tick={{ fontSize: 10, fill: "var(--ag-muted)" }}
                                  minTickGap={20}
                                />
                                <YAxis
                                  domain={["auto", "auto"]}
                                  tick={{ fontSize: 10, fill: "var(--ag-muted)" }}
                                  width={52}
                                />
                                <Tooltip
                                  contentStyle={{
                                    fontSize: "11px",
                                    borderRadius: "8px",
                                    border: "1px solid #cbd5e1",
                                  }}
                                />
                                <Area
                                  type="monotone"
                                  dataKey="close"
                                  name="Price"
                                  stroke="#10b981"
                                  strokeWidth={2}
                                  fill="url(#agentPriceGrad)"
                                  isAnimationActive={false}
                                />
                                <Line
                                  type="monotone"
                                  dataKey="ema9"
                                  name="EMA 9"
                                  stroke="#f59e0b"
                                  strokeWidth={1.5}
                                  dot={false}
                                  isAnimationActive={false}
                                />
                                <Line
                                  type="monotone"
                                  dataKey="ema21"
                                  name="EMA 21"
                                  stroke="var(--pb-blue,#368dd4)"
                                  strokeWidth={1.5}
                                  dot={false}
                                  isAnimationActive={false}
                                />
                              </ComposedChart>
                            </ResponsiveContainer>
                          </div>
                          <div style={{ height: "75px", width: "100%" }}>
                            <ResponsiveContainer width="100%" height="100%">
                              <ComposedChart
                                data={stockIndicators.series}
                                margin={{ top: 2, right: 6, left: -12, bottom: 0 }}
                              >
                                <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.15)" />
                                <XAxis dataKey="time" hide />
                                <YAxis
                                  domain={[0, 100]}
                                  ticks={[30, 70]}
                                  tick={{ fontSize: 9, fill: "var(--ag-muted)" }}
                                  width={52}
                                />
                                <Tooltip contentStyle={{ fontSize: "11px", borderRadius: "8px" }} />
                                <Line
                                  type="monotone"
                                  dataKey="rsi14"
                                  name="RSI 14"
                                  stroke="var(--ag-green)"
                                  strokeWidth={1.6}
                                  dot={false}
                                  isAnimationActive={false}
                                />
                              </ComposedChart>
                            </ResponsiveContainer>
                          </div>
                        </div>
                      )}
                    </>
                  ) : (
                    <div style={{ fontSize: "12px", color: "var(--ag-muted)" }}>
                      Monitor service offline or indicators unavailable for {selectedStock}.
                    </div>
                  )}
                </div>
              )}

              {monitors.map((m, i) => (
                <div className="ag-row ag-line" key={i}>
                  {m.symbol} · {m.name}
                  <strong>{m.triggered ? "Triggered" : "Watching"}</strong>
                </div>
              ))}
            </details>
          </>
        )}
        {tab === "Decisions" && (
          <section className="ag-panel">
            <h3>Recent decisions</h3>
            {decisions.length
              ? decisions.map((d) => <Decision key={d._id} event={d} />)
              : "No checks recorded."}
          </section>
        )}
        {tab === "Positions" && (
          <section className="ag-panel ag-stack">
            <div className="ag-row">
              <h3>Open positions</h3>
              <button
                className="ag-danger"
                disabled={!running || busy || agent.pendingOrder || !positions.length}
                onClick={() => propose("exit all")}
              >
                Exit all positions
              </button>
            </div>
            {!positions.length && "No open positions."}
            {positions.map((p: any) => {
              const policy = p.exitPolicy || agent;
              const stop = Math.max(
                p.avgPrice * (1 - policy.stopLossPct / 100),
                policy.trailingPct ? (p.highWater || p.avgPrice) * (1 - policy.trailingPct / 100) : 0,
              );
              return (
                <div className="ag-row ag-line" key={p.symbol}>
                  <div>
                    <strong>
                      {p.symbol} × {p.quantity}
                    </strong>{" "}
                    · Average {money(p.avgPrice)} · Latest {money(p.currentPrice)}
                    <div>
                      Stop {money(stop)} {policy.trailingPct > 0 && "· Trail " + policy.trailingPct + "%"} ·
                      Target {money(p.avgPrice * (1 + policy.takeProfitPct / 100))}
                    </div>
                  </div>
                  <button
                    disabled={!running || busy || agent.pendingOrder}
                    onClick={() => propose("exit " + p.symbol)}
                  >
                    Exit
                  </button>
                </div>
              );
            })}
            <small>
              {automatic
                ? "Exit triggers use fresh quotes."
                : "Automatic exits off. Start in automatic mode for tick-based protection."}
            </small>
            <h3>Recent order updates</h3>
            {activity
              .filter((d) => d.phase === "execution")
              .map((d) => (
                <div key={d.id}>{d.description}</div>
              ))}
          </section>
        )}
        {tab === "Strategy" && (
          <section className="ag-panel ag-stack">
            {preview ? (
              <ApplyChanges
                agent={editing}
                values={preview}
                done={done}
                cancel={() => {
                  setDraft(preview);
                  review(null);
                }}
              />
            ) : editing ? (
              <AgentSettings
                editing
                initial={draft || editing}
                onReview={review}
                onCancel={() => edit(null)}
              />
            ) : (
              <>
                <h3>Active settings · v{agent.policyVersion}</h3>
                <form
                  className="ag-actions"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void propose(cmdInput);
                  }}
                >
                  <input
                    className="ag-prompt"
                    aria-label="Change settings"
                    placeholder="Set max order to ₹5,000 and stop loss to 1%"
                    value={cmdInput}
                    onChange={(e) => setCmdInput(e.target.value)}
                  />
                  <button disabled={busy || !cmdInput.trim()}>Preview</button>
                </form>
                <Review values={settings(agent)} />
                <h3>Change history</h3>
                {agent.history?.length
                  ? agent.history.map((h: any) => (
                      <div className="ag-row ag-line" key={h.version}>
                        <div>
                          v{h.version} · {time(h.at)} · {h.scope}
                          <div>{h.fields.join(", ") || "Status change"}</div>
                        </div>
                        {!!h.fields.length && (
                          <button
                            onClick={() => {
                              edit(agent);
                              review(h.before);
                            }}
                          >
                            Review rollback
                          </button>
                        )}
                      </div>
                    ))
                  : "No changes yet."}
                <button
                  className="ag-danger"
                  disabled={busy || agent.pendingOrder || positions.length > 0}
                  onClick={() => {
                    if (window.confirm("Delete agent and its history?")) action("", {}, "DELETE");
                  }}
                >
                  Delete agent
                </button>
              </>
            )}
          </section>
        )}
        {tab === "Performance" && (
          <section className="ag-panel ag-stack">
            <h3>Since creation</h3>
            <div className="ag-metrics">
              {Object.entries({
                "Total value": money(agent.totalValue),
                Realized: money(agent.realizedPnl),
                Unrealized: money(agent.pnl - agent.realizedPnl),
                "P&L / budget": agent.pnlPercent + "%",
              }).map(([k, v]) => (
                <div key={k}>
                  <small>{k}</small>
                  <b>{v}</b>
                </div>
              ))}
            </div>
            <small>Values use last available prices and the current budget.</small>
            <div>
              Profitable sells ·{" "}
              {agent.closedSells
                ? agent.winningSells +
                  " of " +
                  agent.closedSells +
                  " (" +
                  ((100 * agent.winningSells) / agent.closedSells).toFixed(1) +
                  "%)"
                : "No tracked sells yet"}
            </div>
            <small>Sell counts start when performance tracking is enabled.</small>
            {perf && (
              <>
                <h3>Last sampled session · {perf.day}</h3>
                <div>
                  Daily P&L {money(perf.dailyPnl)} · Largest observed drawdown {money(perf.drawdown)}
                </div>
                {perf.base && perf.benchmark ? (
                  <div>
                    Since {time(perf.base.at)} · Agent{" "}
                    {(((perf.dailyPnl - perf.base.dailyPnl) * 100) / perf.base.capital).toFixed(2)}% · NIFTY
                    50 {((perf.benchmark / perf.base.benchmark - 1) * 100).toFixed(2)}%
                  </div>
                ) : (
                  <small>Waiting for a matching NIFTY 50 quote.</small>
                )}
                <small>Sampled during agent checks. Latest sample {time(perf.at)}.</small>
              </>
            )}
          </section>
        )}
        {tab === "Activity" && (
          <section className="ag-panel">
            <h3>Activity</h3>
            {activity.map((item) => (
              <div className="ag-line" key={item.id}>
                <small>
                  {time(item.timestamp)} · {item.phase}
                </small>
                <div>{item.description}</div>
              </div>
            ))}
          </section>
        )}
      </div>
    </div>
  );
};
