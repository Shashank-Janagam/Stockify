// @ts-nocheck
import { darkMarketColors } from "../charts/chartPalette";
import { useTheme } from "../../context/ThemeContext";
import React, { useState, useEffect } from 'react';
import { AlgoBacktestChart } from '../charts/AlgoBacktestChart';
import StockLogo from '../common/StockLogo';

interface StudioResultsViewProps {
  results: {
    portfolio_summary?: any;
    stock_reports?: any[];
  };
  isRunning?: boolean;
  onRunAgain?: () => void;
  onDeployLive?: (selectedTicker: string) => void;
  extraActions?: React.ReactNode;
  embedded?: boolean;
  stockNames?: Record<string, string>;
}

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

function computeWinRate(tradeLog: any[]): string | null {
  if (!Array.isArray(tradeLog) || tradeLog.length === 0) return null;
  let wins = 0;
  let losses = 0;
  for (const t of tradeLog) {
    if (t.pnl != null) {
      if (t.pnl > 0) wins++;
      else losses++;
    }
  }
  const total = wins + losses;
  if (total === 0) return null;
  return `${((wins / total) * 100).toFixed(1)}%`;
}

export const StudioResultsView: React.FC<StudioResultsViewProps> = ({
  results,
  isRunning = false,
  onRunAgain,
  onDeployLive,
  extraActions,
  embedded = false,
  stockNames = {},
}) => {
  const getDisplayName = (sym?: string) =>
    sym ? (stockNames[sym] || INDEX_NAMES[sym] || cleanStockSymbol(sym)) : '';
  const { theme } = useTheme();
  const stockReports = results?.stock_reports || [];
  const [selectedChartTicker, setSelectedChartTicker] = useState<string>(
    stockReports[0]?.ticker || ''
  );
  const [showTradeLedger, setShowTradeLedger] = useState<boolean>(!embedded);
  const [hoveredTrade, setHoveredTrade] = useState<any>(null);
  const [replayPnl, setReplayPnl] = useState<number | null>(null);

  useEffect(() => {
    if (stockReports.length > 0 && !stockReports.some((r: any) => r.ticker === selectedChartTicker)) {
      setSelectedChartTicker(stockReports[0].ticker);
    }
  }, [stockReports, selectedChartTicker]);

  useEffect(() => {
    setReplayPnl(null);
  }, [selectedChartTicker, results]);

  if (!results || !stockReports.length) return null;

  const activeReport =
    stockReports.find((r: any) => r.ticker === selectedChartTicker) || stockReports[0];

  const portfolioSummary = results.portfolio_summary;
  const allTrades = stockReports.flatMap((r: any) => r.trade_log || []);
  const portfolioWinRate =
    portfolioSummary?.win_rate || computeWinRate(allTrades) || 'N/A';
  const stockWinRate =
    activeReport?.summary?.win_rate != null
      ? (String(activeReport.summary.win_rate).includes('%')
          ? activeReport.summary.win_rate
          : `${activeReport.summary.win_rate}%`)
      : computeWinRate(activeReport?.trade_log || []) || 'N/A';

  const portfolioMaxDd =
    portfolioSummary?.max_drawdown != null
      ? `${Number(portfolioSummary.max_drawdown).toFixed(2)}%`
      : 'N/A';
  const stockMaxDd =
    activeReport?.summary?.max_drawdown != null
      ? `${Number(activeReport.summary.max_drawdown).toFixed(2)}%`
      : 'N/A';

  const indicatorKeySet = new Set<string>();
  (activeReport?.price_history || []).forEach((d: any) => {
    Object.keys(d).forEach((k) => {
      if (k !== 'date' && k !== 'price') indicatorKeySet.add(k);
    });
  });
  const indicatorKeys = Array.from(indicatorKeySet);
  const lblParts = indicatorKeys
    .slice(0, 3)
    .map((k) =>
      k.replace(/^indicator_/i, '').replace(/period(\d+)/i, '($1)').replace(/_/g, ' ').trim()
    );

  const hasRsi = indicatorKeys.some((k) => k.toLowerCase().includes('rsi'));
  const hasThresholds = indicatorKeys.some((k) => k.toLowerCase().startsWith('threshold'));
  const extendedKeys = [...indicatorKeys];
  if (hasRsi && !hasThresholds) extendedKeys.push('Threshold_70', 'Threshold_30');

  const colors = theme === 'dark'
    ? ['#83b2db', '#e9bb6a', '#6abbbf', '#d9928b', '#b4c18d', '#92d9c4', '#df9968', '#a9bdcb']
    : ['#6366f1', '#f59e0b', '#06b6d4', '#ec4899', '#8b5cf6', '#14b8a6', '#f97316', '#3b82f6'];
  const indicatorSeries = extendedKeys.map((k, i) => {
    const isThreshold = k.toLowerCase().startsWith('threshold');
    const threshMatch = k.match(/\d+(\.\d+)?/);
    const threshNum = threshMatch ? parseFloat(threshMatch[0]) : null;
    let color = colors[i % colors.length];
    if (isThreshold && threshNum != null) {
      color = theme === 'dark'
        ? (threshNum >= 50 ? darkMarketColors.loss : darkMarketColors.gain)
        : (threshNum >= 50 ? '#ef4444' : '#10b981');
    }
    const formattedLabel =
      isThreshold && threshNum != null
        ? `Threshold (${threshNum})`
        : k.replace(/^indicator_/i, '').replace(/period(\d+)/i, '($1)').replace(/_/g, ' ').trim();
    return {
      key: k,
      label: formattedLabel,
      color,
      width: isThreshold ? 1.5 : 2,
      values: (activeReport.price_history || [])
        .map((d: any) => ({
          x: new Date(d.date).getTime(),
          y:
            d[k] !== undefined && d[k] !== null
              ? d[k]
              : isThreshold && threshNum != null
              ? threshNum
              : null,
        }))
        .filter((d: any) => d.y !== undefined && d.y !== null),
    };
  });

  return (
    <div
      className="studio-results"
      style={
        embedded
          ? { padding: '4px 0', width: '100%', maxWidth: '100%', color: 'var(--s-text)' }
          : undefined
      }
    >
      {/* Unified Performance Summaries */}
      <div className="studio-unified-perf-card">
        <div className="studio-unified-perf-split">
          {/* Left: Overall Portfolio */}
          <div className="studio-unified-perf-half">
            <div className="studio-unified-perf-header">Overall Portfolio Summary</div>
            <div className="studio-unified-perf-grid">
              <div className="studio-u-stat">
                <span className="studio-u-stat-lbl">Total return</span>
                <span
                  className={`studio-u-stat-val ${
                    (portfolioSummary?.roi ?? 0) >= 0 ? 'green' : 'red'
                  }`}
                >
                  {portfolioSummary
                    ? (portfolioSummary.roi > 0 ? '+' : '') + portfolioSummary.roi + '%'
                    : '---'}
                </span>
              </div>
              <div className="studio-u-stat">
                <span className="studio-u-stat-lbl">Final value</span>
                <span className="studio-u-stat-val">
                  {portfolioSummary
                    ? 'INR ' + Number(portfolioSummary.final_capital).toLocaleString()
                    : '---'}
                </span>
              </div>
              <div className="studio-u-stat">
                <span className="studio-u-stat-lbl">Max drawdown</span>
                <span className="studio-u-stat-val red">{portfolioMaxDd}</span>
              </div>
              <div className="studio-u-stat">
                <span className="studio-u-stat-lbl">Win rate</span>
                <span className="studio-u-stat-val">{portfolioWinRate}</span>
              </div>
              <div className="studio-u-stat">
                <span className="studio-u-stat-lbl">Total trades</span>
                <span className="studio-u-stat-val">
                  {portfolioSummary ? portfolioSummary.trades : '---'}
                </span>
              </div>
              <div className="studio-u-stat">
                <span className="studio-u-stat-lbl">Total P&amp;L</span>
                <span
                  className={`studio-u-stat-val ${
                    (portfolioSummary?.total_pnl ?? 0) >= 0 ? 'green' : 'red'
                  }`}
                >
                  {portfolioSummary
                    ? (portfolioSummary.total_pnl >= 0 ? '+' : '') +
                      'INR ' +
                      Number(portfolioSummary.total_pnl).toLocaleString()
                    : '---'}
                </span>
              </div>
            </div>
          </div>

          <div className="studio-unified-perf-divider" />

          {/* Right: Individual Stock (Selected) */}
          <div className="studio-unified-perf-half">
            <div className="studio-unified-perf-header">
              Individual Summary:{' '}
              {getDisplayName(activeReport?.ticker) || 'N/A'}
            </div>
            <div className="studio-unified-perf-grid">
              <div className="studio-u-stat">
                <span className="studio-u-stat-lbl">Total return</span>
                <span
                  className={`studio-u-stat-val ${
                    (activeReport?.summary?.roi ?? 0) >= 0 ? 'green' : 'red'
                  }`}
                >
                  {activeReport?.summary
                    ? (activeReport.summary.roi > 0 ? '+' : '') +
                      (activeReport.summary.roi || 0) +
                      '%'
                    : '---'}
                </span>
              </div>
              <div className="studio-u-stat">
                <span className="studio-u-stat-lbl">Final value</span>
                <span className="studio-u-stat-val">
                  {activeReport?.summary
                    ? 'INR ' + (activeReport.summary.final_capital || 0).toLocaleString()
                    : '---'}
                </span>
              </div>
              <div className="studio-u-stat">
                <span className="studio-u-stat-lbl">Max drawdown</span>
                <span className="studio-u-stat-val red">{stockMaxDd}</span>
              </div>
              <div className="studio-u-stat">
                <span className="studio-u-stat-lbl">Win rate</span>
                <span className="studio-u-stat-val">{stockWinRate}</span>
              </div>
              <div className="studio-u-stat">
                <span className="studio-u-stat-lbl">Total trades</span>
                <span className="studio-u-stat-val">
                  {activeReport?.summary ? activeReport.summary.trades || 0 : '---'}
                </span>
              </div>
              <div className="studio-u-stat">
                <span className="studio-u-stat-lbl">Total P&amp;L</span>
                <span
                  className={`studio-u-stat-val ${
                    (replayPnl !== null ? replayPnl : activeReport?.summary?.total_pnl ?? 0) >= 0
                      ? 'green'
                      : 'red'
                  }`}
                >
                  {replayPnl !== null
                    ? (replayPnl >= 0 ? '+' : '') +
                      'INR ' +
                      replayPnl.toLocaleString(undefined, {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })
                    : activeReport?.summary
                    ? (activeReport.summary.total_pnl >= 0 ? '+' : '') +
                      'INR ' +
                      (activeReport.summary.total_pnl || 0).toLocaleString()
                    : '---'}
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Chart and Trades Split */}
      <div className="studio-split-view">
        {/* Left Column: Chart */}
        <div className="studio-chart-side">
          <div className="studio-equity-section">
            {stockReports.length > 1 && (
              <div className="studio-chart-ticker-tabs">
                {stockReports.map((r: any) => (
                  <button
                    key={r.ticker}
                    className={`studio-chart-ticker-btn ${
                      selectedChartTicker === r.ticker ? 'active' : ''
                    }`}
                    onClick={() => setSelectedChartTicker(r.ticker)}
                  >
                    <StockLogo
                      symbol={r.ticker}
                      name={getDisplayName(r.ticker)}
                      fallbackToAvatar
                      style={{ width: '14px', height: '14px', borderRadius: '50%' }}
                    />
                    {getDisplayName(r.ticker)}
                  </button>
                ))}
              </div>
            )}

            <div
              className="studio-equity-title"
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                paddingRight: '12px',
                flexWrap: 'wrap',
                gap: '8px',
              }}
            >
              <div>
                Equity curve
                {activeReport?.ticker && (
                  <span className="studio-equity-subtitle">
                    {' '}
                    vs {getDisplayName(activeReport.ticker)}
                    {lblParts.length > 0 ? ': ' + lblParts.join(', ') : ''}
                  </span>
                )}
              </div>
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                {extraActions}
                {onDeployLive && (
                  <button
                    className="studio-cta-btn"
                    style={{
                      background: 'var(--s-card)',
                      color: 'var(--pb-positive, #10b981)',
                      border: '1px solid var(--pb-positive, #10b981)',
                      padding: '6px 14px',
                      fontSize: '11px',
                      gap: '6px',
                      minHeight: '26px',
                      borderRadius: '6px',
                      fontWeight: 600,
                      transition: 'all 0.2s',
                      boxShadow: '0 1px 2px rgba(16,185,129,0.1)',
                    }}
                    onClick={() => onDeployLive(activeReport?.ticker || '')}
                    disabled={isRunning}
                  >
                    <svg
                      width="12"
                      height="12"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <polygon points="5 3 19 12 5 21 5 3"></polygon>
                    </svg>
                    Deploy Live
                  </button>
                )}
                {onRunAgain && (
                  <button
                    className="studio-cta-btn"
                    style={{
                      background: 'var(--s-card)',
                      color: 'var(--s-primary)',
                      border: '1px solid var(--s-primary)',
                      padding: '6px 14px',
                      fontSize: '11px',
                      gap: '6px',
                      minHeight: '26px',
                      borderRadius: '6px',
                      fontWeight: 600,
                      transition: 'all 0.2s',
                    }}
                    onClick={onRunAgain}
                    disabled={isRunning}
                  >
                    <svg
                      width="12"
                      height="12"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <polyline points="23 4 23 10 17 10"></polyline>
                      <polyline points="1 20 1 14 7 14"></polyline>
                      <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path>
                    </svg>
                    {isRunning ? 'Running...' : 'Re-run'}
                  </button>
                )}
                <button
                  className="pb-btn"
                  onClick={() => setShowTradeLedger(!showTradeLedger)}
                  style={{
                    fontSize: '10px',
                    padding: '4px 10px',
                    background: showTradeLedger ? 'var(--s-card-hover)' : 'var(--s-primary-dim)',
                    color: showTradeLedger ? 'var(--s-text)' : 'var(--s-primary)',
                    height: '26px',
                  }}
                >
                  {showTradeLedger ? 'Hide Trade Ledger' : 'Show Trade Ledger'}
                </button>
              </div>
            </div>

            <div className="studio-chart-wrap">
              <div className="studio-chart-inner">
                {!activeReport ? (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      height: '100%',
                      color: 'var(--s-text-muted)',
                    }}
                  >
                    No chart data
                  </div>
                ) : (
                  <AlgoBacktestChart
                    indicatorSeries={indicatorSeries}
                    lineData={(activeReport.price_history || []).map((d: any) => ({
                      x: new Date(d.date).getTime(),
                      y: d.price,
                    }))}
                    timeframe="ALL"
                    marketState="CLOSED"
                    percent={(activeReport.summary?.roi ?? 0).toString()}
                    trades={(activeReport.trade_log || []).map((t: any) => ({
                      side: t.type === 'BUY' ? 'BUY' : 'SELL',
                      quantity: t.shares || 1,
                      pricePerShare: t.price,
                      createdAtIST: new Date(t.date).getTime(),
                      pnl: t.pnl,
                      reason: t.reason,
                    }))}
                    activeTrade={hoveredTrade}
                    onReplayProgress={setReplayPnl}
                  />
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Right Column: Trade History */}
        <div className={`studio-trades-side ${showTradeLedger ? 'open' : 'collapsed'}`}>
          {!activeReport?.trade_log?.length ? (
            <div className="studio-trades-section">
              <div className="studio-trades-title">Trade Ledger</div>
              <div style={{ color: 'var(--s-text-muted)', fontSize: '12px', marginTop: '16px' }}>
                No trades taken.
              </div>
            </div>
          ) : (
            <div className="studio-trades-section">
              <div className="studio-trades-title">Trade Ledger</div>
              <div className="studio-trade-timeline">
                {activeReport.trade_log.map((t: any, index: number) => (
                  <div
                    key={index}
                    className="studio-timeline-item"
                    onMouseEnter={() =>
                      setHoveredTrade({
                        x: new Date(t.date).getTime(),
                        y: t.price,
                        side: t.type === 'BUY' ? 'BUY' : 'SELL',
                        quantity: t.shares || 1,
                        pnl: t.pnl,
                        reason: t.reason,
                        originalIndex: index,
                      })
                    }
                    onMouseLeave={() => setHoveredTrade(null)}
                  >
                    <div className={`studio-timeline-node ${t.type.toLowerCase()}`} />
                    <div className="studio-timeline-content">
                      <div className="studio-tl-header">
                        <span className={`studio-tl-badge ${t.type.toLowerCase()}`}>{t.type}</span>
                        <span className="studio-tl-date">
                          {new Date(t.date).toLocaleString('en-US', {
                            timeZone: 'UTC',
                            month: 'short',
                            day: 'numeric',
                            year: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                      </div>
                      <div className="studio-tl-body">
                        <div className="studio-tl-stat">
                          <span className="studio-tl-lbl">Price</span>
                          <span className="studio-tl-val">INR {Number(t.price).toFixed(2)}</span>
                        </div>
                        <div className="studio-tl-stat">
                          <span className="studio-tl-lbl">Shares</span>
                          <span className="studio-tl-val">{t.shares || 1}</span>
                        </div>
                        {t.pnl != null && (
                          <div className="studio-tl-stat">
                            <span className="studio-tl-lbl">P&amp;L</span>
                            <span className={`studio-tl-val ${t.pnl >= 0 ? 'green' : 'red'}`}>
                              {t.pnl >= 0 ? '+' : ''}INR {Number(t.pnl).toFixed(2)}
                            </span>
                          </div>
                        )}
                      </div>
                      {t.reason && <div className="studio-tl-reason">{t.reason}</div>}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
