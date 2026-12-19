import { memo, useLayoutEffect, useState, useRef, useEffect, useContext, useCallback } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { AuthContext } from "../auth/AuthProvider";
import { useWebSocket } from "../context/WebSocketContext";
import { StockChartIndia, GraphSkeleton } from "../components/charts/StocksChartIndia";
import StockChart from "../components/charts/StockChart";
import StockHeader from "../components/stocks/StockHeader";
import OrderPanel from "../components/stocks/OrderPanel";
import TimeframeBar from "../components/charts/TimeframeBar";
import { AlgoBacktestChart } from "../components/charts/AlgoBacktestChart";
import StockLogo from "../components/common/StockLogo";
import { PieChart, Pie, Cell, Tooltip as RechartsTooltip, Radar, RadarChart, PolarGrid, PolarAngleAxis, PolarRadiusAxis, ResponsiveContainer, AreaChart, Area, XAxis, YAxis, CartesianGrid } from 'recharts';
import "../Styles/Aegis.css";
import "../Styles/PaperBullStudio.css";
import "../Styles/stock.css";
import { StudioResultsView } from "../components/studio/StudioResultsView";
import { persistStrategy } from '../components/studio/strategyPersistence';
import { StrategyDraftCard } from "../components/studio/StrategyDraftCard";
import { CreateAgentCard } from "../components/agents/CreateAgentCard";
import { AgentDashboardCard } from "../components/agents/AgentDashboardCard";
import { AgentActivityCard } from "../components/agents/AgentActivityCard";
import { AgentWorkspaceView } from "../components/agents/AgentWorkspaceView";
import aegisLogo from "../assets/logos/aegis.png";

const HOST = import.meta.env.VITE_HOST_ADDRESS || "";

/* ─── Types ─── */
interface Message {
  id: string;
  role: "user" | "ai";
  content: string;
  time: string;
  symbol?: string | null;    // detected stock symbol
  isStreaming?: boolean;
  statuses?: string[];       // background reasoning trace
  model?: string;            // model that served this response
}

interface LinePoint { x: number; y: number; }

interface QuoteData {
  regularMarketPrice: number;
  regularMarketPreviousClose: number;
  regularMarketChange: number;
  regularMarketChangePercent: number;
  marketState: string;
  longName?: string;
  shortName?: string;
  symbol?: string;
}

interface ConvMeta { id: string; title: string; updatedAt: string; }



/* ─── SVG Icons (inline, no deps) ─── */
export const AegisIcons = {
  Chat: () => <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></svg>,
  Markets: () => <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12" /></svg>,
  Portfolio: () => <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="2" y="3" width="20" height="14" rx="2" /><path d="M8 21h8M12 17v4" /></svg>,
  Watchlist: () => <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" /><circle cx="12" cy="12" r="3" /></svg>,
  Research: () => <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" /></svg>,
  Trading: () => <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="7" height="7" /><rect x="14" y="3" width="7" height="7" /><rect x="14" y="14" width="7" height="7" /><rect x="3" y="14" width="7" height="7" /></svg>,
  Backtest: () => <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 3v5h5" /><path d="M3.05 13A9 9 0 1 0 6 5.3L3 8" /></svg>,
  Reports: () => <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><polyline points="14 2 14 8 20 8" /><line x1="16" y1="13" x2="8" y2="13" /><line x1="16" y1="17" x2="8" y2="17" /></svg>,
  Conv: () => <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></svg>,
  Plus: () => <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>,
  Send: () => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="22" y1="2" x2="11" y2="13" /><polygon points="22 2 15 22 11 13 2 9 22 2" /></svg>,
  Paperclip: () => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" /></svg>,
  ChevDown: () => <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><polyline points="6 9 12 15 18 9" /></svg>,
  Copy: () => <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></svg>,
  ThumbUp: () => <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3H14z" /><path d="M7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3" /></svg>,
  ThumbDown: () => <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M10 15v4a3 3 0 0 0 3 3l4-9V2H5.72a2 2 0 0 0-2 1.7l-1.38 9a2 2 0 0 0 2 2.3H10z" /><path d="M17 2h2.67A2.31 2.31 0 0 1 22 4v7a2.31 2.31 0 0 1-2.33 2H17" /></svg>,
  ChartLine: () => <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12" /></svg>,
  ListBullet: () => <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="8" y1="6" x2="21" y2="6" /><line x1="8" y1="12" x2="21" y2="12" /><line x1="8" y1="18" x2="21" y2="18" /><line x1="3" y1="6" x2="3.01" y2="6" /><line x1="3" y1="12" x2="3.01" y2="12" /><line x1="3" y1="18" x2="3.01" y2="18" /></svg>,
  Shield: () => <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /></svg>,
  Activity: (p: any) => <svg width={p.size || "14"} height={p.size || "14"} viewBox="0 0 24 24" fill="none" stroke={p.color || "currentColor"} strokeWidth="2" {...p}><polyline points="22 12 18 12 15 21 9 3 6 12 2 12" /></svg>,
  TestTube: () => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2"><polyline points="22 7 13.5 15.5 8.5 10.5 2 17" /><polyline points="16 7 22 7 22 13" /></svg>,
  Loader: () => <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="aegis-spin"><path d="M21 12a9 9 0 1 1-6.219-8.56" /></svg>,
  Moon: () => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" /></svg>,
  Sun: () => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="5" /><line x1="12" y1="1" x2="12" y2="3" /><line x1="12" y1="21" x2="12" y2="23" /><line x1="4.22" y1="4.22" x2="5.64" y2="5.64" /><line x1="18.36" y1="18.36" x2="19.78" y2="19.78" /><line x1="1" y1="12" x2="3" y2="12" /><line x1="21" y1="12" x2="23" y2="12" /><line x1="4.22" y1="19.78" x2="5.64" y2="18.36" /><line x1="18.36" y1="5.64" x2="19.78" y2="4.22" /></svg>,
  PanelLeft: () => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect><line x1="9" y1="3" x2="9" y2="21"></line></svg>,
  CheckCircle2: (p: any) => <svg width={p.size || "16"} height={p.size || "16"} viewBox="0 0 24 24" fill="none" stroke={p.color || "currentColor"} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...p}><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" /><polyline points="22 4 12 14.01 9 11.01" /></svg>,
  ArrowUpRight: (p: any) => <svg width={p.size || "16"} height={p.size || "16"} viewBox="0 0 24 24" fill="none" stroke={p.color || "currentColor"} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...p}><line x1="7" y1="17" x2="17" y2="7" /><polyline points="7 7 17 7 17 17" /></svg>,
  ArrowDownRight: (p: any) => <svg width={p.size || "16"} height={p.size || "16"} viewBox="0 0 24 24" fill="none" stroke={p.color || "currentColor"} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...p}><line x1="7" y1="7" x2="17" y2="17" /><polyline points="17 7 17 17 7 17" /></svg>,
  Shield2: (p: any) => <svg width={p.size || "14"} height={p.size || "14"} viewBox="0 0 24 24" fill="none" stroke={p.color || "currentColor"} strokeWidth="2" {...p}><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /></svg>,
};
const I = AegisIcons;



/* ─── Inline markdown-lite renderer (editorial financial report layout) ─── */
function renderMarkdownText(text: string): string {
  let parsed = text.trim();

  // Group consecutive bullet points into adaptive report layouts:
  // 1. Numeric/percentage metrics -> Unified horizontal metric strip (no boxes, vertical dividers, contextual risk color, consolidated note)
  // 2. Technical indicators -> Clean indicator rows with visual badge/scale
  // 3. News / Analyst / Narrative -> Editorial stacked rows with icons, horizontal dividers & empty-state sublabels
  const bulletBlockRegex = /(?:^[*-]\s+.*(?:\n\s*)*)+/gm;
  const kpiValueRegex = /^([+-]?(?:₹|\$|€)?\d[\d,]*(?:\.\d+)?(?:\s*%|[xX]|[kKmMbB])?)\s*(.*)$/;

  parsed = parsed.replace(bulletBlockRegex, (match) => {
    const lines = match.split('\n').filter(l => /^[*-]\s+/.test(l.trim()));
    const items = lines.map(line => {
      const content = line.trim().replace(/^[*-]\s+/, '').trim();
      const titleMatch = content.match(/^\*\*(.+?)\*\*:?\s*(?:[-–—]\s+)?([\s\S]*)$/);
      if (titleMatch) {
        return { title: titleMatch[1].replace(/:$/, '').trim(), desc: titleMatch[2].trim() };
      }
      const parts = content.split(/:\s(.+)/);
      if (parts.length > 1) {
        return { title: parts[0].trim(), desc: parts[1].trim() };
      }
      return { title: '', desc: content };
    });

    const kpiCount = items.filter(it => it.title && kpiValueRegex.test(it.desc)).length;
    const isMetricStrip = items.length >= 2 && items.length <= 6 && kpiCount >= Math.ceil(items.length / 2);

    if (isMetricStrip) {
      const interpretations: string[] = [];
      const cellsHtml = items.map(({ title, desc }) => {
        const valMatch = desc.match(kpiValueRegex);
        let displayVal = valMatch ? valMatch[1] : desc;
        const extraNote = valMatch && valMatch[2] ? valMatch[2].replace(/^\((.+)\)$/, '$1').trim() : '';
        const lowerTitle = title.toLowerCase();
        const numVal = parseFloat(displayVal.replace(/[^\d.-]/g, ''));

        // Compact very large INR / numeric values so they fit cleanly in the metric strip
        if (!isNaN(numVal) && lowerTitle.includes('market cap') && displayVal.length > 12) {
          const isRupee = displayVal.includes('₹');
          const prefix = isRupee ? '₹' : '';
          if (numVal >= 1e12) displayVal = `${prefix}${(numVal / 1e12).toFixed(2)}L Cr`;
          else if (numVal >= 1e7) displayVal = `${prefix}${(numVal / 1e7).toFixed(2)} Cr`;
        } else if (!isNaN(numVal) && lowerTitle.includes('volume') && displayVal.length > 10) {
          if (numVal >= 1e7) displayVal = `${(numVal / 1e7).toFixed(2)} Cr`;
          else if (numVal >= 1e5) displayVal = `${(numVal / 1e5).toFixed(2)} L`;
        }

        // Contextual risk coloring for high drawdown / volatility / beta
        let isHighRisk = false;
        if (!isNaN(numVal)) {
          if (lowerTitle.includes('drawdown') && numVal >= 35) isHighRisk = true;
          else if (lowerTitle.includes('volatility') && numVal >= 45) isHighRisk = true;
          else if (lowerTitle.includes('beta') && numVal >= 1.5) isHighRisk = true;
        }

        // Keep short sub-caption under metric, move long sentence to consolidated interpretation
        let shortSub = '';
        if (extraNote) {
          if (extraNote.length > 42) {
            interpretations.push(extraNote.charAt(0).toUpperCase() + extraNote.slice(1).replace(/\.?$/, '.'));
          } else {
            shortSub = extraNote;
          }
        }
        if (!shortSub) {
          if (lowerTitle.includes('beta')) shortSub = 'vs NIFTY 50 benchmark';
          else if (lowerTitle.includes('volatility')) shortSub = 'Historical price variability';
          else if (lowerTitle.includes('drawdown')) shortSub = 'Peak-to-trough decline';
        }

        const isCompact = displayVal.length >= 11;
        const valClasses = [
          'aegis-report-metric-val',
          isHighRisk ? 'is-risk' : '',
          isCompact ? 'is-compact' : '',
        ].filter(Boolean).join(' ');
        return `<div class="aegis-report-metric-cell">` +
          `<div class="aegis-report-metric-label">${title}</div>` +
          `<div class="${valClasses}">${displayVal}</div>` +
          (shortSub ? `<div class="aegis-report-metric-sub">${shortSub}</div>` : '') +
        `</div>`;
      }).join('');

      const interpHtml = interpretations.length > 0
        ? `<div class="aegis-report-interp">${interpretations.join(' ')}</div>`
        : '';

      return `<div class="aegis-report-metric-block"><div class="aegis-report-metric-strip">${cellsHtml}</div>${interpHtml}</div>\n\n`;
    }

    // Editorial stacked rows (News, Analyst insights, Technicals, Conclusions)
    const rowsHtml = items.map(({ title, desc }) => {
      const lowerTitle = title.toLowerCase();
      const lowerDesc = desc.toLowerCase();
      const isUnavailable = /no active|no specific|unavailable|not found|none tracked|no recent/.test(lowerDesc);

      // Minimal Lucide-style inline SVG icons
      let iconSvg = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>`;
      if (/news|headline|media|press/.test(lowerTitle)) {
        iconSvg = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 22h16a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v16a2 2 0 0 1-2 2Zm0 0a2 2 0 0 1-2-2v-9c0-1.1.9-2 2-2h2"/><path d="M18 14h-8"/><path d="M15 18h-5"/><path d="M10 6h8v4h-8V6Z"/></svg>`;
      } else if (/analyst|rating|recommend|broker|coverage/.test(lowerTitle)) {
        iconSvg = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>`;
      } else if (/rsi|macd|sma|ema|bollinger|technical|indicator/.test(lowerTitle)) {
        iconSvg = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3v18h18"/><path d="m19 9-5 5-4-4-3 3"/></svg>`;
      }

      const emptySub = isUnavailable && /analyst|rating|coverage/.test(lowerTitle)
        ? `<div class="aegis-report-row-sub">No ratings available</div>`
        : '';

      if (title) {
        return `<div class="aegis-report-row">` +
          `<div class="aegis-report-row-left">` +
            `<span class="aegis-report-row-icon">${iconSvg}</span>` +
            `<div class="aegis-report-row-meta"><div class="aegis-report-row-title">${title}</div>${emptySub}</div>` +
          `</div>` +
          `<div class="aegis-report-row-body">${desc}</div>` +
        `</div>`;
      }
      return `<div class="aegis-report-row aegis-report-row-plain"><div class="aegis-report-row-body">${desc}</div></div>`;
    }).join('');

    return `<div class="aegis-report-editorial-list">${rowsHtml}</div>\n\n`;
  });

  // Format headings with optional right-aligned horizon tag e.g. "(1-Year Horizon)"
  const formatHeading = (tag: string, cls: string, rawTitle: string) => {
    const horizonMatch = rawTitle.match(/^(.*?)\s*\(([^)]*(?:year|month|day|horizon|period)[^)]*)\)\s*$/i);
    if (horizonMatch) {
      const cleanTitle = horizonMatch[1].replace(/^\d+\.\s*/, '').trim();
      const horizon = horizonMatch[2].replace(/\s*horizon/i, '').trim().toLowerCase();
      return `<div class="aegis-report-sec-head"><${tag} class="${cls}">${cleanTitle}</${tag}><span class="aegis-report-horizon">${horizon}</span></div>`;
    }
    const cleanTitle = rawTitle.replace(/^\d+\.\s*/, '').trim();
    return `<div class="aegis-report-sec-head"><${tag} class="${cls}">${cleanTitle}</${tag}></div>`;
  };

  return parsed
    .replace(/^#{4}\s+(.+)$/gm, (_, t) => formatHeading('h4', 'aegis-md-h4', t))
    .replace(/^#{3}\s+(.+)$/gm, (_, t) => formatHeading('h3', 'aegis-md-h3', t))
    .replace(/^#{2}\s+(.+)$/gm, (_, t) => formatHeading('h2', 'aegis-md-h2', t))
    .replace(/^#{1}\s+(.+)$/gm, (_, t) => formatHeading('h1', 'aegis-md-h1', t))
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.+?)\*/g, '<em>$1</em>')
    .replace(/`(.+?)`/g, '<code class="aegis-md-code">$1</code>')
    .replace(/^---+$/gm, '<hr class="aegis-md-hr"/>')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/\n/g, '<br/>')
    // Clean up unwanted <br/> tags inside and around our layout containers and block elements
    .replace(/(?:<br\/>\s*)+<div class="aegis-report-(?:metric-block|editorial-list|sec-head)">/g, (m) => m.replace(/(?:<br\/>\s*)+/g, ''))
    .replace(/<\/div>\s*(?:<br\/>\s*)+/g, '</div>')
    .replace(/<div class="aegis-report-(?:metric-block|editorial-list|sec-head)">(?:<br\/>\s*)+/g, (m) => m.replace(/(?:<br\/>\s*)+/g, ''))
    .replace(/(<hr[^>]*>)\s*(?:<br\/>\s*)+/g, '$1');
}


/* ─── Parse a markdown table into headers + rows ─── */
function parseMarkdownTable(block: string): { headers: string[]; rows: string[][] } | null {
  const lines = block.trim().split('\n').filter(l => l.trim().startsWith('|'));
  if (lines.length < 2) return null;
  const parse = (line: string) => line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/)
    .map(c => c.trim().replace(/\\\|/g, '|') || '—');
  const headers = parse(lines[0]);
  const dataLines = lines.filter(l => !l.match(/^\s*\|[-:\s|]+\|\s*$/));
  if (dataLines.length < 2) return null;
  const rows = dataLines.slice(1).map(parse);
  return { headers, rows };
}

/* ─── Detect if a cell contains a change % value ─── */
function cellStyle(header: string, value: string): React.CSSProperties {
  const h = header.toLowerCase();
  const isChangeCol = /change|chg|%|return|gain|loss|pnl|diff/.test(h);
  if (isChangeCol || /^[+-]?\d/.test(value)) {
    const num = parseFloat(value.replace(/[^-\d.]/g, ''));
    if (!isNaN(num)) {
      const isPos = value.startsWith('+') || num > 0;
      const isNeg = value.startsWith('-') || num < 0;
      if (isPos) return { color: '#059669', fontWeight: 600 };
      if (isNeg) return { color: '#dc2626', fontWeight: 600 };
    }
  }
  // Price columns
  if (/price|ltp|close|open|high|low|value|₹/.test(h)) {
    return { fontWeight: 600, color: 'var(--text-primary)' };
  }
  return {};
}

/* ─── Render inline markdown inside a cell (bold, italic, code) ─── */
function inlineMd(text: string): string {
  return text
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.+?)\*/g, '<em>$1</em>')
    .replace(/`(.+?)`/g, '<code class="aegis-inline-code">$1</code>');
}

/* ─── Beautiful Table Component ─── */
function BeautifulTable({ headers, rows }: { headers: string[]; rows: string[][] }) {
  return (
    <div className="aegis-table-wrap">
      <table className="aegis-table">
        <thead>
          <tr>
            {headers.map((h, i) => (
              <th key={i}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, ri) => (
            <tr key={ri}>
              {headers.map((h, ci) => {
                const val = row[ci] ?? '';
                const plainVal = val.replace(/\*\*?(.+?)\*\*?/g, '$1'); // strip markdown for style detection
                const style = cellStyle(h, plainVal);
                return <td key={ci} style={style} dangerouslySetInnerHTML={{ __html: inlineMd(val) }} />;
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ─── Order Panel Card (uses exact Stock page OrderPanel) ─── */
function OrderPanelCard({ payload }: { payload: any }) {
  const symbol = payload.symbol || "RELIANCE.NS";
  const [price, setPrice] = useState<number>(Number(payload.price || 0));
  const [changePercent, setChangePercent] = useState<number>(Number(payload.change_percent || 0));
  const [companyName, setCompanyName] = useState<string>(payload.company_name || symbol.replace(/\.(NS|BO)$/i, ""));
  const [availableQty, setAvailableQty] = useState<number>(0);
  const [deliveryQty, setDeliveryQty] = useState<number>(0);
  const [intradayQty, setIntradayQty] = useState<number>(0);
  const [trades, setTrades] = useState<any[]>([]);
  const [refresh, setRefresh] = useState<number>(0);

  useEffect(() => {
    let cancelled = false;
    fetch(`${HOST}/api/stocks/${encodeURIComponent(symbol)}/quote`)
      .then((r) => (r.ok ? r.json() : null))
      .then((q) => {
        if (!q || cancelled) return;
        if (q.regularMarketPrice != null) setPrice(Number(q.regularMarketPrice));
        if (q.regularMarketChangePercent != null) setChangePercent(Number(q.regularMarketChangePercent));
        if (q.longName || q.shortName) setCompanyName(q.longName || q.shortName);
      })
      .catch(() => {});

    fetch(`${HOST}/api/holdings/stock/${encodeURIComponent(symbol)}`, { credentials: "include" })
      .then((r) => (r.ok ? r.json() : null))
      .then((h) => {
        if (!h || cancelled) return;
        setAvailableQty(Number(h.availableQty ?? 0));
        setDeliveryQty(Number(h.deliveryQty ?? 0));
        setIntradayQty(Number(h.intradayQty ?? 0));
        if (Array.isArray(h.trades)) setTrades(h.trades);
      })
      .catch(() => {});

    return () => { cancelled = true; };
  }, [symbol, refresh]);

  return (
    <div style={{ width: '100%', maxWidth: '420px', margin: '8px 0 12px' }}>
      <OrderPanel
        symbol={symbol}
        companyName={companyName}
        price={price}
        changePercent={changePercent}
        fullExchangeName={symbol.endsWith('.BO') ? 'BSE' : 'NSE'}
        onLoginClick={() => {}}
        rerefresh={() => setRefresh((r) => r + 1)}
        trades={trades}
        availableQty={availableQty}
        deliveryQty={deliveryQty}
        intradayQty={intradayQty}
        refresh={refresh}
        initialTab={String(payload.side || "").toUpperCase() === "SELL" ? "SELL" : "BUY"}
        initialMode={String(payload.mode || "").toLowerCase() === "intraday" ? "Intraday" : "Delivery"}
        initialQty={payload.qty ?? ""}
      />
    </div>
  );
}

/* ─── Order History Card ─── */
function OrderHistoryCard({ payload, onAction }: { payload: any; onAction: (msg: string) => void }) {
  const orders = payload.orders || [];
  return (
    <div className="studio-form-card" style={{ margin: '8px 0 12px', width: '100%', padding: '14px 16px', gap: '10px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ fontWeight: 700, fontSize: '14px', color: 'var(--s-text)' }}>Order History</div>
        <span style={{ fontSize: '11px', color: 'var(--s-text-muted)', fontWeight: 600 }}>{orders.length} order(s)</span>
      </div>
      {orders.length === 0 ? (
        <div style={{ fontSize: '12px', color: 'var(--s-text-muted)' }}>No orders found.</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '320px', overflowY: 'auto' }}>
          {orders.map((o: any, idx: number) => {
            const side = String(o.side || o.type || 'BUY').toUpperCase();
            const isBuy = side === 'BUY';
            const sym = o.symbol || '';
            const qty = o.quantity ?? o.shares ?? 0;
            const px = Number(o.price ?? o.price_per_share ?? 0);
            const pnl = o.realized_pnl ?? o.pnl;
            const dt = o.created_at || o.createdAt || o.date;
            return (
              <div
                key={idx}
                onClick={() => sym && onAction(`Show live chart for ${sym}`)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '8px 10px',
                  borderRadius: '8px',
                  background: 'var(--s-surface)',
                  border: '1px solid var(--s-border)',
                  cursor: sym ? 'pointer' : 'default',
                  gap: '10px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <StockLogo symbol={sym} fallbackToAvatar style={{ width: '24px', height: '24px', borderRadius: '50%' }} />
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <span style={{
                        fontSize: '10px', fontWeight: 800, padding: '2px 6px', borderRadius: '4px',
                        background: isBuy ? 'rgba(16,185,129,0.12)' : 'rgba(239,68,68,0.12)',
                        color: isBuy ? '#10b981' : '#ef4444',
                      }}>{side}</span>
                      <span style={{ fontWeight: 700, fontSize: '13px', color: 'var(--s-text)' }}>{sym}</span>
                    </div>
                    {dt && (
                      <div style={{ fontSize: '10px', color: 'var(--s-text-muted)', marginTop: '2px' }}>
                        {new Date(dt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
                      </div>
                    )}
                  </div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontWeight: 700, fontSize: '12px', color: 'var(--s-text)' }}>
                    {qty} × ₹{px.toLocaleString('en-IN', { maximumFractionDigits: 2 })}
                  </div>
                  {pnl != null && (
                    <div style={{ fontSize: '11px', fontWeight: 700, color: Number(pnl) >= 0 ? '#10b981' : '#ef4444' }}>
                      {Number(pnl) >= 0 ? '+' : ''}₹{Number(pnl).toFixed(2)}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ─── Pending Stop-Loss Orders Card ─── */
function PendingStoplossCard({ payload }: { payload: any }) {
  const [orders, setOrders] = useState<any[]>(payload.orders || []);
  const [cancellingId, setCancellingId] = useState<number | null>(null);

  const handleCancel = async (orderId: number) => {
    setCancellingId(orderId);
    try {
      const res = await fetch(`${HOST}/api/holdings/cancel-stoploss/${orderId}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      if (res.ok) {
        setOrders((prev) => prev.filter((o) => o.id !== orderId));
      }
    } catch {
      // ignore
    } finally {
      setCancellingId(null);
    }
  };

  return (
    <div className="studio-form-card" style={{ margin: '8px 0 12px', width: '100%', padding: '14px 16px', gap: '10px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ fontWeight: 700, fontSize: '14px', color: 'var(--s-text)' }}>Pending Stop-Loss Orders</div>
        <span style={{ fontSize: '11px', color: 'var(--s-text-muted)', fontWeight: 600 }}>{orders.length} active</span>
      </div>
      {orders.length === 0 ? (
        <div style={{ fontSize: '12px', color: 'var(--s-text-muted)' }}>No pending stop-loss orders.</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
          {orders.map((o: any, idx: number) => {
            const sym = o.symbol || '';
            const trig = Number(o.trigger_price ?? o.sl_price ?? o.price ?? 0);
            const qty = o.quantity ?? o.shares ?? 0;
            return (
              <div
                key={o.id ?? idx}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '8px 10px',
                  borderRadius: '8px',
                  background: 'var(--s-surface)',
                  border: '1px solid var(--s-border)',
                  gap: '10px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <StockLogo symbol={sym} fallbackToAvatar style={{ width: '24px', height: '24px', borderRadius: '50%' }} />
                  <div>
                    <div style={{ fontWeight: 700, fontSize: '13px', color: 'var(--s-text)' }}>{sym}</div>
                    <div style={{ fontSize: '11px', color: 'var(--s-text-muted)' }}>
                      Qty: {qty} · Trigger: ₹{trig.toLocaleString('en-IN', { maximumFractionDigits: 2 })}
                    </div>
                  </div>
                </div>
                {o.id != null && (
                  <button
                    className="pb-btn"
                    disabled={cancellingId === o.id}
                    onClick={() => handleCancel(o.id)}
                    style={{
                      padding: '4px 10px',
                      fontSize: '11px',
                      fontWeight: 600,
                      background: 'rgba(239,68,68,0.12)',
                      color: '#ef4444',
                      border: '1px solid rgba(239,68,68,0.25)',
                    }}
                  >
                    {cancellingId === o.id ? 'Cancelling...' : 'Cancel SL'}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ─── Trade Confirmation Card ─── */
function TradeConfirmCard({ payload }: { payload: any }) {
  const [status, setStatus] = useState<'pending' | 'processing' | 'queued' | 'success' | 'error'>('pending');
  const [resultMsg, setResultMsg] = useState('');

  const handleConfirm = async () => {
    setStatus('processing');
    try {
      // Use the correct backend endpoints
      const endpoint = payload.action === 'buy'
        ? '/api/orderExecution/buy'
        : '/api/sellStock/sell';
      const res = await fetch(`${HOST}${endpoint}`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          symbol: payload.symbol,
          quantity: payload.quantity,
          sl_enabled: payload.stop_loss != null,
          sl_price: payload.stop_loss,
          product_type: payload.product_type || "Delivery",
          idempotency_key: payload.idempotencyKey || payload.proposalId,
        })
      });
      const data = await res.json();
      if (res.ok) {
        const backendStatus = String(data.status || 'PENDING').toUpperCase();
        setStatus(backendStatus === 'EXECUTED' ? 'success' : 'queued');
        setResultMsg(
          backendStatus === 'EXECUTED'
            ? `Executed ${payload.action} order for ${payload.quantity} ${payload.symbol}`
            : `Order queued (${backendStatus}) for ${payload.quantity} ${payload.symbol}${data.orderId ? ` (#${data.orderId})` : ''}`
        );
      } else {
        setStatus('error');
        setResultMsg(data.error || data.message || 'Failed to place order');
      }
    } catch (e: any) {
      setStatus('error');
      setResultMsg(e.message || 'Network error');
    }
  };

  if (status === 'success' || status === 'queued') {
    const isQueued = status === 'queued';
    return (
      <div className={`aegis-trade-card ${isQueued ? 'queued' : 'success'}`}>
        <div className="aegis-trade-header">
          <I.Shield /> <span>{isQueued ? 'Order Queued (Pending)' : 'Trade Executed'}</span>
        </div>
        <div className="aegis-trade-success-msg">{isQueued ? '⏳' : '✅'} {resultMsg}</div>
      </div>
    );
  }

  return (
    <div className="aegis-trade-card">
      <div className="aegis-trade-header">
        <I.Trading /> <span>Order Confirmation</span>
      </div>
      <div className="aegis-trade-details">
        <div className="aegis-trade-row">
          <span className="aegis-trade-label">Action</span>
          <span className={`aegis-trade-val ${payload.action === 'buy' ? 'text-green' : 'text-red'}`}>{payload.action.toUpperCase()}</span>
        </div>
        <div className="aegis-trade-row">
          <span className="aegis-trade-label">Symbol</span>
          <span className="aegis-trade-val">{payload.symbol}</span>
        </div>
        <div className="aegis-trade-row">
          <span className="aegis-trade-label">Quantity</span>
          <span className="aegis-trade-val">{payload.quantity}</span>
        </div>
        {payload.stop_loss && (
          <div className="aegis-trade-row">
            <span className="aegis-trade-label">Stop Loss</span>
            <span className="aegis-trade-val text-red">₹{payload.stop_loss}</span>
          </div>
        )}
      </div>
      {status === 'error' && <div className="aegis-trade-error">⚠️ {resultMsg}</div>}
      <div className="aegis-trade-actions">
        <button className="aegis-trade-btn confirm" onClick={handleConfirm} disabled={status === 'processing'}>
          {status === 'processing' ? 'Executing...' : 'Confirm & Execute'}
        </button>
      </div>
    </div>
  );
}

/* ─── Trade Result Card (Receipt) ─── */
function TradeResultCard({ payload }: { payload: any }) {
  const actionStr = String(payload.action || payload.side || 'buy').toLowerCase();
  const isBuy = actionStr === 'buy';
  const Icon = isBuy ? I.ArrowUpRight : I.ArrowDownRight;
  const orderStatus = String(payload.orderStatus || (payload.status === 'trade_executed' ? 'EXECUTED' : payload.status === 'order_pending' ? 'PENDING' : 'FAILED')).toUpperCase();
  const isExecuted = orderStatus === 'EXECUTED';
  const isPending = orderStatus === 'PENDING';
  const title = isExecuted
    ? 'Trade Executed'
    : isPending
      ? 'Order Queued (Pending)'
      : orderStatus === 'CANCELLED' || orderStatus === 'CANCELED'
        ? 'Order Cancelled'
        : orderStatus === 'REJECTED'
          ? 'Order Rejected'
          : orderStatus === 'UNCERTAIN'
            ? 'Order Status Uncertain'
            : 'Order Failed';
  const statusColorClass = isExecuted ? (isBuy ? 'buy' : 'sell') : isPending ? '' : 'sell';

  return (
    <div className="aegis-receipt-card">
      <I.Shield2 className="aegis-receipt-bg-icon" size={180} />
      
      <div className="aegis-receipt-header">
        <div className="aegis-receipt-title">
          <I.CheckCircle2 color={isExecuted ? "#10b981" : isPending ? "#f59e0b" : "#ef4444"} />
          {title}
        </div>
        <div className="aegis-receipt-badge">
          <Icon size={14} />
          {actionStr.toUpperCase()}
        </div>
      </div>

      <div className="aegis-receipt-grid">
        <div className="aegis-receipt-item">
          <span className="aegis-receipt-label">Symbol</span>
          <span className="aegis-receipt-value">{payload.symbol}</span>
        </div>
        <div className="aegis-receipt-item">
          <span className="aegis-receipt-label">Quantity</span>
          <span className="aegis-receipt-value">{payload.quantity}</span>
        </div>
        <div className="aegis-receipt-item">
          <span className="aegis-receipt-label">Status</span>
          <span className={`aegis-receipt-value ${statusColorClass}`}>{orderStatus}</span>
        </div>
      </div>

      <div className="aegis-receipt-footer">
        <span>{isExecuted ? 'Order executed by Aegis.' : isPending ? 'Order queued in execution pipeline.' : (payload.error || 'Order did not execute.')}</span>
        <span>Action: <strong>{isBuy ? 'PURCHASE' : 'SELL'}</strong></span>
      </div>
    </div>
  );
}

/* ─── Multi Trade Result Card (Basket) ─── */
function MultiTradeResultCard({ payloads }: { payloads: any[] }) {
  const isAllBuy = payloads.every(p => p.action === 'buy');
  const isAllSell = payloads.every(p => p.action === 'sell');
  const Icon = isAllBuy ? I.ArrowUpRight : isAllSell ? I.ArrowDownRight : I.Trading;
  
  return (
    <div style={{
      width: '100%',
      maxWidth: '480px',
      margin: '16px 0',
      background: 'linear-gradient(145deg, rgba(30, 41, 59, 0.7), rgba(15, 23, 42, 0.9))',
      backdropFilter: 'blur(16px)',
      WebkitBackdropFilter: 'blur(16px)',
      border: '1px solid rgba(148, 163, 184, 0.1)',
      borderRadius: '16px',
      overflow: 'hidden',
      boxShadow: '0 20px 40px -10px rgba(0,0,0,0.5)',
      fontFamily: 'Inter, sans-serif',
      position: 'relative'
    }}>
      {/* Decorative Glow */}
      <div style={{
        position: 'absolute',
        top: '-50px',
        right: '-50px',
        width: '150px',
        height: '150px',
        background: 'radial-gradient(circle, rgba(16, 185, 129, 0.15) 0%, transparent 70%)',
        borderRadius: '50%',
        pointerEvents: 'none'
      }} />

      {/* Header */}
      <div style={{
        padding: '20px 24px',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        borderBottom: '1px solid rgba(255,255,255,0.05)',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <div style={{ background: 'rgba(16, 185, 129, 0.2)', padding: '8px', borderRadius: '10px' }}>
            <I.CheckCircle2 color="#10b981" size={18} />
          </div>
          <div>
            <h4 style={{ margin: 0, fontSize: '15px', fontWeight: 600, color: '#f8fafc' }}>Basket Executed</h4>
            <span style={{ fontSize: '12px', color: '#94a3b8' }}>Portfolio Agent</span>
          </div>
        </div>
        <div style={{
          background: 'rgba(59, 130, 246, 0.15)',
          color: '#2f3640',
          padding: '6px 12px',
          borderRadius: '20px',
          fontSize: '11px',
          fontWeight: 700,
          display: 'flex',
          alignItems: 'center',
          gap: '6px',
          letterSpacing: '0.5px'
        }}>
          <Icon size={14} />
          {payloads.length} TRADES
        </div>
      </div>

      {/* Trades List */}
      <div style={{ padding: '16px 24px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
        {payloads.map((payload, idx) => {
          const isBuy = payload.action === 'buy';
          const actionColor = isBuy ? '#10b981' : '#ef4444';
          const actionBg = isBuy ? 'rgba(16, 185, 129, 0.1)' : 'rgba(239, 68, 68, 0.1)';
          
          return (
            <div key={idx} style={{ 
              display: 'flex', 
              justifyContent: 'space-between', 
              alignItems: 'center', 
              background: 'rgba(255, 255, 255, 0.02)', 
              padding: '12px 16px', 
              borderRadius: '12px', 
              border: '1px solid rgba(255,255,255,0.03)',
              transition: 'all 0.2s ease',
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
                <div style={{ 
                  background: actionBg, 
                  color: actionColor,
                  padding: '4px 10px', 
                  borderRadius: '6px',
                  fontSize: '11px',
                  fontWeight: 800,
                  letterSpacing: '1px',
                  textTransform: 'uppercase'
                }}>
                  {payload.action}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column' }}>
                  <span style={{ fontSize: '15px', fontWeight: 600, color: '#f1f5f9' }}>{payload.symbol}</span>
                  <span style={{ fontSize: '11px', color: '#64748b' }}>NSE Equities</span>
                </div>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end' }}>
                <span style={{ fontSize: '11px', color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Quantity</span>
                <span style={{ fontSize: '16px', fontWeight: 700, color: '#f8fafc' }}>{payload.quantity}</span>
              </div>
            </div>
          )
        })}
      </div>

      {/* Footer */}
      <div style={{
        background: 'rgba(0,0,0,0.2)',
        padding: '12px 24px',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        borderTop: '1px solid rgba(255,255,255,0.05)',
        fontSize: '12px',
      }}>
        <span style={{ color: '#94a3b8' }}>Processed via AEGIS Core</span>
        <span style={{ display: 'flex', alignItems: 'center', gap: '6px', color: '#f1f5f9', fontWeight: 600 }}>
          Status: <span style={{ color: '#10b981' }}>COMPLETED</span>
        </span>
      </div>
    </div>
  );
}

/* ─── Portfolio Allocation Card ─── */
const PIE_COLORS = ['#4ade80', '#2f3640', '#facc15', '#f87171', '#a78bfa', '#fb923c'];
function PortfolioAllocationCard({ payload, onAction }: { payload: any, onAction: (msg: string) => void }) {
  const data = payload.holdings || [];
  if (data.length === 0) return null;
  const totalValue = payload.total_value || data.reduce((acc: number, item: any) => acc + item.value, 0);
  const todayPnl = payload.today_pnl || 0;
  const todayPnlPct = payload.today_pnl_pct || 0;
  
  return (
    <div className="aegis-portfolio-card">
      <div className="aegis-portfolio-header">
        <h3 style={{ margin: 0, fontWeight: 700, fontSize: '18px', color: 'var(--text-primary)' }}>Your Portfolio</h3>
        <a href="#" style={{ color: '#10b981', textDecoration: 'none', fontSize: '14px', fontWeight: 600 }}>View full portfolio</a>
      </div>
      
      <div className="aegis-portfolio-chart-area">
        <div className="aegis-portfolio-pie">
          <ResponsiveContainer width="100%" height={160}>
            <PieChart>
              <Pie data={data} dataKey="value" nameKey="name" cx="50%" cy="50%" innerRadius={50} outerRadius={70} stroke="none" paddingAngle={2}>
                {data.map((_: any, index: number) => (
                  <Cell key={`cell-${index}`} fill={PIE_COLORS[index % PIE_COLORS.length]} />
                ))}
              </Pie>
            </PieChart>
          </ResponsiveContainer>
          <div className="aegis-portfolio-pie-center">
            <span style={{ fontSize: '11px', color: 'var(--text-secondary)', fontWeight: 600 }}>Total Value</span>
            <span style={{ fontSize: '14px', fontWeight: 800, color: 'var(--text-primary)' }}>₹{(totalValue / 1000).toFixed(1)}K</span>
          </div>
        </div>
        
        <div className="aegis-portfolio-legend">
          {data.map((item: any, i: number) => (
            <div key={i} className="aegis-portfolio-legend-item" style={{ cursor: 'pointer' }} onClick={() => onAction("Give me a deep dive on " + (item.symbol || item.name))}>
              <span className="aegis-portfolio-dot" style={{ backgroundColor: PIE_COLORS[i % PIE_COLORS.length] }}></span>
              <span className="aegis-portfolio-name">{item.name || item.symbol}</span>
              <span className="aegis-portfolio-weight">{item.weight || ((item.value / totalValue) * 100).toFixed(1)}%</span>
            </div>
          ))}
        </div>
      </div>
      
      <div className="aegis-portfolio-divider"></div>
      
      <div className="aegis-portfolio-holdings">
        {data.map((item: any, i: number) => {
          const isUp = (item.change_pct || 0) >= 0;
          const sym = item.symbol || item.name;
          return (
            <div key={i} className="aegis-portfolio-holding-row" style={{ cursor: 'pointer', gap: '10px' }} onClick={() => onAction("Give me a deep dive on " + sym)}>
              <StockLogo symbol={sym} fallbackToAvatar style={{ width: '28px', height: '28px', borderRadius: '50%', flexShrink: 0 }} />
              <div className="aegis-portfolio-holding-details" style={{ flex: 1 }}>
                <span className="aegis-portfolio-holding-name">{item.name || item.symbol}</span>
                <span className="aegis-portfolio-holding-price">₹{item.price || item.value}</span>
              </div>
              <div className={`aegis-portfolio-holding-change ${isUp ? 'text-green' : 'text-red'}`}>
                {isUp ? '+' : ''}{item.change_pct || 0}%
              </div>
              <div style={{ display: 'flex', gap: '4px' }} onClick={(e) => e.stopPropagation()}>
                <button
                  className="pb-btn"
                  style={{ padding: '2px 7px', fontSize: '10px', background: 'rgba(16,185,129,0.12)', color: '#10b981', border: '1px solid rgba(16,185,129,0.25)' }}
                  onClick={() => onAction(`Buy 1 share of ${sym}`)}
                >
                  Buy
                </button>
                <button
                  className="pb-btn"
                  style={{ padding: '2px 7px', fontSize: '10px', background: 'rgba(239,68,68,0.12)', color: '#ef4444', border: '1px solid rgba(239,68,68,0.25)' }}
                  onClick={() => onAction(`Sell 1 share of ${sym}`)}
                >
                  Sell
                </button>
              </div>
            </div>
          );
        })}
      </div>
      
      <div className="aegis-portfolio-divider" style={{ margin: '12px 0' }}></div>
      
      <div className="aegis-portfolio-footer">
        <span style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>Today's P&L:</span>
        <span className={todayPnl >= 0 ? 'text-green' : 'text-red'} style={{ marginLeft: '8px', fontWeight: 700 }}>
          ₹{todayPnl} ({todayPnlPct}%)
        </span>
      </div>
    </div>
  );
}

/* ─── Risk Radar Card ─── */
function RiskRadarCard({ payload }: { payload: any }) {
  const m = payload.metrics || {};
  const data = [
    { subject: 'Volatility', A: parseFloat(m.volatility) || 0, fullMark: 30 },
    { subject: 'Beta', A: (parseFloat(m.beta) || 0) * 10, fullMark: 20 },
    { subject: 'Sharpe', A: (parseFloat(m.sharpe) || 0) * 10, fullMark: 30 }
  ];
  return (
    <div className="aegis-receipt-card">
      <div className="aegis-receipt-header" style={{ marginBottom: 0, borderBottom: 'none' }}>
        <div className="aegis-receipt-title">
          <I.Shield2 color="#ef4444" size={20} />
          Risk Profile: {payload.symbol}
        </div>
      </div>
      <div style={{ height: 250, width: '100%' }}>
        <ResponsiveContainer>
          <RadarChart cx="50%" cy="50%" outerRadius="70%" data={data}>
            <PolarGrid stroke="#334155" />
            <PolarAngleAxis dataKey="subject" tick={{ fill: '#94a3b8', fontSize: 12 }} />
            <PolarRadiusAxis angle={30} domain={[0, 'dataMax']} tick={false} axisLine={false} />
            <Radar name={payload.symbol} dataKey="A" stroke="#ef4444" fill="#ef4444" fillOpacity={0.4} />
          </RadarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

/* ─── Strategy Backtest Card ─── */
function StrategyConfirmModal({ payload, onConfirm, onCancel, isSaving }: { payload: any, onConfirm: () => void, onCancel: () => void, isSaving: boolean }) {
  const cfg = payload.config || {};

  // Parse DSL to a human-readable string
  const parseDsl = (dsl: any): string => {
    if (!dsl) return '—';
    try {
      const obj = typeof dsl === 'string' ? JSON.parse(dsl) : dsl;
      if (!obj.conditions?.length) return '—';
      const parts = obj.conditions.map((c: any) => {
        if (c.operator) return `(${parseDsl(c)})`;
        const lhs = c.indicator + (c.params?.period ? `(${c.params.period})` : '');
        const rhs = typeof c.value === 'object' && c.value !== null
          ? c.value.indicator + (c.value.params?.period ? `(${c.value.params.period})` : '')
          : String(c.value ?? '');
        return `${lhs} ${c.comparison} ${rhs}`;
      });
      return `${obj.operator}: ${parts.join(', ')}`;
    } catch { return typeof dsl === 'string' ? dsl : JSON.stringify(dsl); }
  };

  const tickers = cfg.tickers || cfg.portfolio?.symbols || (cfg.ticker ? [cfg.ticker] : (payload.symbol ? [payload.symbol] : []));
  const rawCap = cfg.capital ?? cfg.initial_capital ?? cfg.portfolio?.capital;
  const rawSlPct = cfg.stopLossPct ?? (cfg.stop_loss_pct != null ? (Number(cfg.stop_loss_pct) < 1 ? Number((Number(cfg.stop_loss_pct) * 100).toFixed(2)) : cfg.stop_loss_pct) : cfg.stopLoss?.value);
  const rows: { label: string; value: string; color?: string }[] = [
    { label: 'Strategy Name', value: payload.name || cfg.name || '—', color: '#c4b5fd' },
    { label: 'Tickers', value: Array.isArray(tickers) ? tickers.join(', ') : (String(tickers) || '—') },
    { label: 'Capital', value: rawCap != null ? `₹${Number(rawCap).toLocaleString('en-IN')}` : '—' },
    { label: 'Timeframe', value: cfg.timeframe || cfg.portfolio?.interval || '—' },
    { label: 'Start Date', value: cfg.startDate || cfg.start_date || cfg.portfolio?.start || '—' },
    { label: 'End Date', value: cfg.endDate || cfg.end_date || cfg.portfolio?.end || '—' },
    { label: 'Stop-Loss %', value: rawSlPct != null ? `${rawSlPct}%` : '—' },
    { label: 'Stop-Loss Type', value: cfg.stopLossType || cfg.stop_loss_type || cfg.stopLoss?.type || '—' },
    { label: 'Buy Logic', value: parseDsl(cfg.buyDsl || cfg.buy_strategy || cfg.entry), color: '#86efac' },
    { label: 'Sell Logic', value: parseDsl(cfg.sellDsl || cfg.sell_strategy || cfg.exit), color: '#fca5a5' },
  ];

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.65)', backdropFilter: 'blur(4px)', zIndex: 10000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px' }}>
      <div style={{ background: '#0f172a', border: '1px solid #334155', borderRadius: '16px', width: '100%', maxWidth: '520px', boxShadow: '0 25px 60px rgba(0,0,0,0.6)', overflow: 'hidden' }}>
        {/* Header */}
        <div style={{ padding: '20px 24px 16px', borderBottom: '1px solid #1e293b', display: 'flex', alignItems: 'center', gap: '12px' }}>
          <div style={{ width: '36px', height: '36px', borderRadius: '10px', background: 'rgba(139,92,246,0.15)', border: '1px solid rgba(139,92,246,0.3)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#8b5cf6" strokeWidth="2"><path d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
          </div>
          <div>
            <div style={{ fontWeight: 700, fontSize: '15px', color: '#f1f5f9' }}>Confirm Strategy Save</div>
            <div style={{ fontSize: '12px', color: '#64748b', marginTop: '2px' }}>Review all parameters before saving to PaperBull Studio</div>
          </div>
        </div>

        {/* Parameters Table */}
        <div style={{ padding: '16px 24px', maxHeight: '55vh', overflowY: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
            <thead>
              <tr>
                <th style={{ textAlign: 'left', padding: '6px 10px', color: '#475569', fontWeight: 600, fontSize: '10px', letterSpacing: '0.8px', textTransform: 'uppercase', borderBottom: '1px solid #1e293b' }}>Parameter</th>
                <th style={{ textAlign: 'left', padding: '6px 10px', color: '#475569', fontWeight: 600, fontSize: '10px', letterSpacing: '0.8px', textTransform: 'uppercase', borderBottom: '1px solid #1e293b' }}>Value</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, i) => (
                <tr key={i} style={{ background: i % 2 === 0 ? 'rgba(30,41,59,0.4)' : 'transparent' }}>
                  <td style={{ padding: '8px 10px', color: '#94a3b8', fontWeight: 500, verticalAlign: 'top', whiteSpace: 'nowrap', width: '36%' }}>{row.label}</td>
                  <td style={{ padding: '8px 10px', color: row.color || '#e2e8f0', fontWeight: 500, wordBreak: 'break-word', lineHeight: '1.5' }}>{row.value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Warning */}
        <div style={{ margin: '0 24px 16px', padding: '10px 14px', background: 'rgba(234,179,8,0.08)', border: '1px solid rgba(234,179,8,0.2)', borderRadius: '8px', display: 'flex', gap: '10px', alignItems: 'flex-start' }}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#eab308" strokeWidth="2" style={{ flexShrink: 0, marginTop: '1px' }}><path d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/></svg>
          <span style={{ fontSize: '11px', color: '#fbbf24', lineHeight: '1.5' }}>This strategy will be saved and available in PaperBull Studio for backtesting and live trading.</span>
        </div>

        {/* Action buttons */}
        <div style={{ padding: '0 24px 20px', display: 'flex', gap: '10px' }}>
          <button onClick={onCancel} disabled={isSaving} style={{ flex: 1, padding: '10px', borderRadius: '8px', background: 'transparent', color: '#94a3b8', border: '1px solid #334155', fontWeight: 600, fontSize: '13px', cursor: 'pointer', transition: 'all 0.15s' }}>
            Cancel
          </button>
          <button onClick={onConfirm} disabled={isSaving} style={{ flex: 2, padding: '10px', borderRadius: '8px', background: isSaving ? '#6d28d9' : 'linear-gradient(135deg, #7c3aed, #6d28d9)', color: '#fff', border: 'none', fontWeight: 700, fontSize: '13px', cursor: isSaving ? 'wait' : 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px', transition: 'all 0.15s' }}>
            {isSaving ? (
              <><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ animation: 'spin 1s linear infinite' }}><path d="M21 12a9 9 0 11-6.219-8.56"/></svg> Saving...</>
            ) : (
              <><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M19 21H5a2 2 0 01-2-2V5a2 2 0 012-2h11l5 5v11a2 2 0 01-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg> Confirm & Save</>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

function StrategyBacktestCard({ payload }: { payload: any }) {
  const data = payload.pnl_curve || [];
  const metrics = payload.metrics || {};
  const navigate = useNavigate();
  const [showConfirm, setShowConfirm] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [saveResult, setSaveResult] = useState<'idle' | 'success' | 'error'>('idle');

  const cfg = payload.config || {};

  const [savedId, setSavedId] = useState<string | null>(cfg._id || null);
  const [saveError, setSaveError] = useState('');
  const toStudio = () => {
      const rawBuy = cfg.buyDsl ?? cfg.buy_strategy ?? cfg.entry;
      const rawSell = cfg.sellDsl ?? cfg.sell_strategy ?? cfg.exit;
      const rawTickers = cfg.tickers ?? cfg.portfolio?.symbols ?? (cfg.ticker ? [cfg.ticker] : (payload.symbol || '').split(',').map((s: string) => s.trim()).filter(Boolean));
      const rawSlPct = cfg.stopLossPct ?? (cfg.stop_loss_pct != null ? (Number(cfg.stop_loss_pct) < 1 ? Number((Number(cfg.stop_loss_pct) * 100).toFixed(2)) : cfg.stop_loss_pct) : cfg.stopLoss?.value ?? 0);
      // Build the payload in the exact schema the PaperBull backend expects
      const strategyPayload: Record<string, any> = {
        name: payload.name || cfg.name || `Strategy: ${payload.symbol || 'Auto'}`,
        buyDsl: typeof rawBuy === 'string' ? rawBuy : (rawBuy ? JSON.stringify(rawBuy) : undefined),
        sellDsl: typeof rawSell === 'string' ? rawSell : (rawSell ? JSON.stringify(rawSell) : undefined),
        capital: cfg.capital ?? cfg.initial_capital ?? cfg.portfolio?.capital ?? 100000,
        tickers: Array.isArray(rawTickers) ? rawTickers : [String(rawTickers)],
        timeframe: cfg.timeframe ?? cfg.portfolio?.interval ?? '1D',
        startDate: cfg.startDate ?? cfg.start_date ?? cfg.portfolio?.start ?? '',
        startTime: cfg.startTime ?? '09:15',
        endDate: cfg.endDate ?? cfg.end_date ?? cfg.portfolio?.end ?? '',
        endTime: cfg.endTime ?? '15:30',
        stopLossPct: rawSlPct,
        stopLossType: cfg.stopLossType ?? cfg.stop_loss_type ?? cfg.stopLoss?.type ?? 'none',
      };
      return strategyPayload;
  };

  const openStudio = () => navigate('/algo-backtest/studio', {
    state: { strategy: { _id: savedId, config: toStudio() } }
  });

  const doSave = async () => {
    if (isSaving) return;
    setIsSaving(true);
    try {
      const saved = await persistStrategy(HOST, toStudio(), savedId);
      setSavedId(saved._id);
      setSaveResult('success');
    } catch (err: any) {
      setSaveError(err.message);
      setSaveResult('error');
    } finally {
      setIsSaving(false);
      setShowConfirm(false);
      setTimeout(() => setSaveResult('idle'), 3000);
    }
  };

  if (payload.report?.stock_reports?.length > 0) {
    return (
      <>
        {showConfirm && (
          <StrategyConfirmModal
            payload={payload}
            onConfirm={doSave}
            onCancel={() => setShowConfirm(false)}
            isSaving={isSaving}
          />
        )}
        <div style={{ width: '100%', marginTop: '8px' }}>
          {saveResult !== 'idle' && (
            <div style={{ marginBottom: '10px', padding: '8px 12px', borderRadius: '8px', fontSize: '12px', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '8px', background: saveResult === 'success' ? 'rgba(16,185,129,0.1)' : 'rgba(239,68,68,0.1)', border: `1px solid ${saveResult === 'success' ? 'rgba(16,185,129,0.3)' : 'rgba(239,68,68,0.3)'}`, color: saveResult === 'success' ? '#10b981' : '#ef4444' }}>
              {saveResult === 'success'
                ? 'Strategy saved successfully to PaperBull Studio!'
                : saveError}
            </div>
          )}
          <StudioResultsView
            results={payload.report}
            embedded
            extraActions={
              <>
                <button
                  className="pb-btn"
                  onClick={openStudio}
                  style={{ fontSize: '10px', padding: '4px 10px', height: '26px' }}
                >
                  Open in Studio
                </button>
                <button
                  className="studio-cta-btn"
                  onClick={() => { setSaveResult('idle'); setShowConfirm(true); }}
                  style={{ padding: '4px 10px', fontSize: '10px', minHeight: '26px', height: '26px', borderRadius: '6px' }}
                >
                  Save to Studio
                </button>
              </>
            }
          />
        </div>
      </>
    );
  }

  return (
    <>
      {showConfirm && (
        <StrategyConfirmModal
          payload={payload}
          onConfirm={doSave}
          onCancel={() => setShowConfirm(false)}
          isSaving={isSaving}
        />
      )}

      <div className="aegis-receipt-card" style={{ overflow: 'hidden' }}>
        {/* ── Header ── */}
        <div style={{ padding: '14px 16px 10px', background: 'linear-gradient(135deg, rgba(139,92,246,0.12), rgba(99,102,241,0.06))', borderBottom: '1px solid rgba(139,92,246,0.15)', display: 'flex', alignItems: 'center', gap: '10px' }}>
          <div style={{ width: '32px', height: '32px', borderRadius: '8px', background: 'rgba(139,92,246,0.2)', border: '1px solid rgba(139,92,246,0.3)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
            <I.Activity color="#a78bfa" size={16} />
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 700, fontSize: '13px', color: '#f1f5f9', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {payload.name || cfg.name || 'Strategy'}
            </div>
            <div style={{ fontSize: '11px', color: '#7c3aed', fontWeight: 600, marginTop: '1px' }}>
              AEGIS · AI-Generated Strategy
            </div>
          </div>
          <div style={{ padding: '3px 8px', background: 'rgba(139,92,246,0.15)', border: '1px solid rgba(139,92,246,0.25)', borderRadius: '20px', fontSize: '10px', color: '#c4b5fd', fontWeight: 700, letterSpacing: '0.5px' }}>
            BACKTEST
          </div>
        </div>

        {/* ── PnL Curve ── */}
        {data.length > 0 && (
          <div style={{ height: 140, width: '100%', padding: '12px 0 0' }}>
            <ResponsiveContainer>
              <AreaChart data={data} margin={{ top: 0, right: 8, left: -20, bottom: 0 }}>
                <defs>
                  <linearGradient id="colorPnlNew" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#8b5cf6" stopOpacity={0.35}/>
                    <stop offset="95%" stopColor="#8b5cf6" stopOpacity={0}/>
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(51,65,85,0.5)" vertical={false} />
                <XAxis dataKey="date" stroke="#475569" fontSize={9} tickLine={false} axisLine={false} />
                <YAxis stroke="#475569" fontSize={9} tickLine={false} axisLine={false} domain={['auto', 'auto']} width={40} />
                <RechartsTooltip contentStyle={{ background: '#0f172a', border: '1px solid #334155', borderRadius: '8px', fontSize: '11px' }} itemStyle={{ color: '#c4b5fd' }} />
                <Area type="monotone" dataKey="value" stroke="#8b5cf6" strokeWidth={2} fillOpacity={1} fill="url(#colorPnlNew)" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        )}

        {/* ── Performance Metrics ── */}
        {Object.keys(metrics).length > 0 && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '1px', background: '#1e293b', borderTop: '1px solid #1e293b', borderBottom: '1px solid #1e293b' }}>
            {[
              { label: 'Win Rate', value: metrics.win_rate, color: '#10b981' },
              { label: 'Return', value: metrics.total_return, color: '#2f3640' },
              { label: 'Drawdown', value: metrics.max_drawdown, color: '#ef4444' },
              { label: 'Sharpe', value: metrics.sharpe_ratio, color: '#f59e0b' },
            ].map((m, i) => (
              <div key={i} style={{ padding: '10px 8px', background: '#0f172a', textAlign: 'center' }}>
                <div style={{ fontSize: '9px', color: '#475569', fontWeight: 700, letterSpacing: '0.5px', textTransform: 'uppercase', marginBottom: '3px' }}>{m.label}</div>
                <div style={{ fontSize: '13px', fontWeight: 700, color: m.color }}>{m.value || '—'}</div>
              </div>
            ))}
          </div>
        )}

        {/* ── Strategy Parameters Preview ── */}
        <div style={{ padding: '12px 16px' }}>
          <div style={{ fontSize: '10px', color: '#475569', fontWeight: 700, letterSpacing: '0.8px', textTransform: 'uppercase', marginBottom: '8px' }}>Parameters</div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' }}>
            {[
              { label: 'Tickers', value: (cfg.tickers || cfg.portfolio?.symbols || [payload.symbol]).filter(Boolean).join(', ') || '—' },
              { label: 'Capital', value: cfg.capital != null ? `₹${Number(cfg.capital).toLocaleString('en-IN')}` : '—' },
              { label: 'Timeframe', value: cfg.timeframe || '—' },
              { label: 'Stop-Loss', value: cfg.stopLossPct != null ? `${cfg.stopLossPct}% (${cfg.stopLossType || 'fixed'})` : '—' },
              { label: 'Start', value: cfg.startDate || '—' },
              { label: 'End', value: cfg.endDate || '—' },
            ].map((item, i) => (
              <div key={i} style={{ background: '#1e293b', borderRadius: '6px', padding: '7px 10px' }}>
                <div style={{ fontSize: '10px', color: '#475569', fontWeight: 600, marginBottom: '2px' }}>{item.label}</div>
                <div style={{ fontSize: '11px', color: '#cbd5e1', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.value}</div>
              </div>
            ))}
          </div>
        </div>

        {/* ── Description ── */}
        {payload.description && (
          <div style={{ margin: '0 16px 12px', padding: '8px 12px', background: '#1e293b', borderRadius: '8px', fontSize: '11px', color: '#94a3b8', lineHeight: '1.5', borderLeft: '3px solid rgba(139,92,246,0.4)' }}>
            {payload.description}
          </div>
        )}

        {/* ── Save result banner ── */}
        {saveResult !== 'idle' && (
          <div style={{ margin: '0 16px 10px', padding: '8px 12px', borderRadius: '8px', fontSize: '12px', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '8px', background: saveResult === 'success' ? 'rgba(16,185,129,0.1)' : 'rgba(239,68,68,0.1)', border: `1px solid ${saveResult === 'success' ? 'rgba(16,185,129,0.3)' : 'rgba(239,68,68,0.3)'}`, color: saveResult === 'success' ? '#10b981' : '#ef4444' }}>
            {saveResult === 'success' ? (
              <><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M22 11.08V12a10 10 0 11-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg> Strategy saved successfully to PaperBull Studio!</>
            ) : (
              <><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg> {saveError}</>
            )}
          </div>
        )}

        {/* ── Actions ── */}
        <div style={{ padding: '0 16px 16px', display: 'flex', gap: '8px' }}>
          <button
            onClick={openStudio}
            style={{ flex: 1, padding: '9px', borderRadius: '8px', background: 'transparent', color: '#2f3640', border: '1px solid rgba(96,165,250,0.3)', fontWeight: 600, fontSize: '12px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 9h6M9 12h6M9 15h4"/></svg>
            Open in Studio
          </button>
          <button
            onClick={() => { setSaveResult('idle'); setShowConfirm(true); }}
            style={{ flex: 1, padding: '9px', borderRadius: '8px', background: 'linear-gradient(135deg, #7c3aed, #6d28d9)', color: '#fff', border: 'none', fontWeight: 700, fontSize: '12px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M19 21H5a2 2 0 01-2-2V5a2 2 0 012-2h11l5 5v11a2 2 0 01-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>
            Save to Studio
          </button>
        </div>
      </div>
    </>
  );
}

/* ─── Historical Chart Card (uses Studio AlgoBacktestChart) ─── */
function HistoricalChartCard({ payload }: { payload: any }) {
  const data = payload.data || [];
  if (data.length === 0) return null;

  const lineData = data
    .map((d: any) => ({
      x: new Date(d.date || d.timestamp).getTime(),
      y: Number(d.price ?? d.close ?? 0),
    }))
    .filter((d: any) => !Number.isNaN(d.x) && !Number.isNaN(d.y));

  const firstY = lineData[0]?.y || 0;
  const lastY = lineData[lineData.length - 1]?.y || 0;
  const pct = firstY > 0 ? (((lastY - firstY) / firstY) * 100).toFixed(2) : '0.00';

  const indicatorKeySet = new Set<string>();
  data.forEach((d: any) => {
    Object.keys(d).forEach((k) => {
      if (!['date', 'timestamp', 'price', 'close'].includes(k)) indicatorKeySet.add(k);
    });
  });
  const colors = ['#6366f1', '#f59e0b', '#06b6d4', '#ec4899'];
  const indicatorSeries = Array.from(indicatorKeySet).map((k, idx) => ({
    key: k,
    label: k.toUpperCase(),
    color: colors[idx % colors.length],
    width: 2,
    values: data
      .map((d: any) => ({ x: new Date(d.date || d.timestamp).getTime(), y: d[k] }))
      .filter((d: any) => d.y != null && !Number.isNaN(d.x)),
  }));

  return (
    <div className="studio-equity-section" style={{ width: '100%', margin: '8px 0 12px', padding: '14px 16px' }}>
      <div className="studio-equity-title" style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '10px' }}>
        <StockLogo symbol={payload.symbol || ''} fallbackToAvatar style={{ width: '20px', height: '20px', borderRadius: '50%' }} />
        <span>{payload.symbol}</span>
        {payload.timeframe && <span className="studio-equity-subtitle">({payload.timeframe})</span>}
      </div>
      <div className="studio-chart-wrap" style={{ height: '280px' }}>
        <div className="studio-chart-inner">
          <AlgoBacktestChart
            indicatorSeries={indicatorSeries}
            lineData={lineData}
            timeframe="ALL"
            marketState="CLOSED"
            percent={pct}
            trades={[]}
          />
        </div>
      </div>
    </div>
  );
}

/* ─── Market Movers Card (matches MarketMoversPage) ─── */
function MarketMoversCard({ payload, onAction }: { payload: any; onAction: (msg: string) => void }) {
  const gainers = payload.top_gainers || [];
  const losers = payload.top_losers || [];
  const [tab, setTab] = useState<'gainers' | 'losers'>(gainers.length > 0 ? 'gainers' : 'losers');
  const rows = tab === 'gainers' ? gainers : losers;
  if (gainers.length === 0 && losers.length === 0) return null;

  return (
    <div className="studio-form-card" style={{ margin: '8px 0 12px', width: '100%', padding: '14px 16px', gap: '12px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ fontWeight: 700, fontSize: '14px', color: 'var(--s-text)' }}>Market Movers</div>
        <div className="studio-pill-row">
          <button className={`studio-pill ${tab === 'gainers' ? 'active' : ''}`} onClick={() => setTab('gainers')}>
            Top Gainers
          </button>
          <button className={`studio-pill ${tab === 'losers' ? 'active' : ''}`} onClick={() => setTab('losers')}>
            Top Losers
          </button>
        </div>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
        {rows.map((item: any, idx: number) => {
          const chg = Number(item.change_percent ?? item.percent ?? 0);
          const isUp = chg >= 0;
          return (
            <div
              key={idx}
              onClick={() => onAction(`Show quote and chart for ${item.symbol}`)}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '8px 10px',
                borderRadius: '8px',
                background: 'var(--s-surface)',
                border: '1px solid var(--s-border)',
                cursor: 'pointer',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <StockLogo symbol={item.symbol} fallbackToAvatar style={{ width: '24px', height: '24px', borderRadius: '50%' }} />
                <span style={{ fontWeight: 700, fontSize: '13px', color: 'var(--s-text)' }}>{item.symbol}</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <span style={{ fontWeight: 600, fontSize: '13px', color: 'var(--s-text)' }}>
                  ₹{Number(item.price || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}
                </span>
                <span
                  style={{
                    fontWeight: 700,
                    fontSize: '12px',
                    padding: '2px 8px',
                    borderRadius: '6px',
                    background: isUp ? 'rgba(16,185,129,0.12)' : 'rgba(239,68,68,0.12)',
                    color: isUp ? '#10b981' : '#ef4444',
                  }}
                >
                  {isUp ? '+' : ''}{chg.toFixed(2)}%
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ─── Financial Snapshot Card ─── */
function FinancialSnapshotCard({ payload }: { payload: any }) {
  const m = payload.metrics || {};
  return (
    <div className="aegis-receipt-card">
      <div className="aegis-receipt-header">
        <div className="aegis-receipt-title">
          <I.Activity color="#10b981" size={20} />
          Financial Snapshot: {payload.symbol}
        </div>
      </div>
      <div className="aegis-receipt-grid">
        <div className="aegis-receipt-item">
          <span className="aegis-receipt-label">Market Cap</span>
          <span className="aegis-receipt-value" style={{ color: '#2f3640' }}>{m.market_cap || '-'}</span>
        </div>
        <div className="aegis-receipt-item">
          <span className="aegis-receipt-label">P/E Ratio</span>
          <span className="aegis-receipt-value" style={{ color: '#10b981' }}>{m.pe_ratio || '-'}</span>
        </div>
        <div className="aegis-receipt-item">
          <span className="aegis-receipt-label">EPS</span>
          <span className="aegis-receipt-value" style={{ color: '#f59e0b' }}>{m.eps || '-'}</span>
        </div>
        <div className="aegis-receipt-item">
          <span className="aegis-receipt-label">Div Yield</span>
          <span className="aegis-receipt-value" style={{ color: '#8b5cf6' }}>{m.dividend_yield ? m.dividend_yield + '%' : '-'}</span>
        </div>
      </div>
    </div>
  );
}

/* ─── Live Monitor Active Card ─── */
function MonitorActiveCard({ payload }: { payload: any }) {
  const navigate = useNavigate();
  const isBulk = payload.type === "bulk";

  return (
    <div
      style={{
        width: "100%",
        maxWidth: "500px",
        margin: "16px 0",
        background: "linear-gradient(145deg, rgba(15, 23, 42, 0.95), rgba(30, 41, 59, 0.85))",
        border: "1px solid rgba(34, 197, 94, 0.3)",
        borderRadius: "16px",
        overflow: "hidden",
        boxShadow: "0 16px 36px -8px rgba(0,0,0,0.4), 0 0 20px rgba(34, 197, 94, 0.1)",
        fontFamily: "Inter, sans-serif",
      }}
    >
      {/* Header */}
      <div
        style={{
          padding: "16px 20px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          borderBottom: "1px solid rgba(255,255,255,0.06)",
          background: "rgba(34, 197, 94, 0.08)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          <div
            style={{
              background: "rgba(34, 197, 94, 0.2)",
              color: "#22c55e",
              padding: "7px",
              borderRadius: "10px",
              display: "flex",
            }}
          >
            <I.Shield2 size={20} color="#22c55e" />
          </div>
          <div>
            <h4 style={{ margin: 0, fontSize: "15px", fontWeight: 700, color: "#f8fafc" }}>
              {isBulk ? "Bulk Market Protection Active" : "Live Stock Alert Active"}
            </h4>
            <span style={{ fontSize: "11px", color: "#94a3b8" }}>
              Managed by Aegis Sentinel Engine
            </span>
          </div>
        </div>
        <div
          style={{
            background: "rgba(34, 197, 94, 0.15)",
            color: "#4ade80",
            padding: "4px 10px",
            borderRadius: "100px",
            fontSize: "11px",
            fontWeight: 800,
            display: "flex",
            alignItems: "center",
            gap: "5px",
          }}
        >
          <span style={{ width: "6px", height: "6px", borderRadius: "50%", background: "#22c55e" }} />
          LIVE
        </div>
      </div>

      {/* Details Grid */}
      <div style={{ padding: "16px 20px", display: "flex", flexDirection: "column", gap: "10px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: "13px" }}>
          <span style={{ color: "#94a3b8" }}>Target / Scope</span>
          <span style={{ color: "#f1f5f9", fontWeight: 700 }}>
            {isBulk ? `${(payload.basket_id || "BASKET").toUpperCase()} (${payload.symbols_count || payload.count || 0} stocks)` : payload.symbol}
          </span>
        </div>

        <div style={{ display: "flex", justifyContent: "space-between", fontSize: "13px" }}>
          <span style={{ color: "#94a3b8" }}>Condition Trigger</span>
          <span style={{ color: "#38bdf8", fontWeight: 600 }}>
            {payload.summary || payload.preset || payload.rule_type || "Safety Rule"}
            {payload.threshold_pct ? ` (±${payload.threshold_pct}%)` : ""}
            {payload.target_price ? ` (₹${payload.target_price})` : ""}
          </span>
        </div>

        {payload.symbols && Array.isArray(payload.symbols) && payload.symbols.length > 0 && (
          <div style={{ marginTop: "4px" }}>
            <span style={{ fontSize: "11px", color: "#64748b", textTransform: "uppercase", letterSpacing: "0.5px" }}>
              Covered Stocks
            </span>
            <div style={{ display: "flex", gap: "5px", flexWrap: "wrap", marginTop: "6px" }}>
              {payload.symbols.slice(0, 8).map((s: string) => (
                <span
                  key={s}
                  style={{
                    background: "rgba(255,255,255,0.06)",
                    color: "#e2e8f0",
                    padding: "2px 7px",
                    borderRadius: "6px",
                    fontSize: "11px",
                    fontWeight: 600,
                  }}
                >
                  {s}
                </span>
              ))}
              {payload.symbols.length > 8 && (
                <span style={{ color: "#64748b", fontSize: "11px", alignSelf: "center" }}>
                  +{payload.symbols.length - 8} more
                </span>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Footer */}
      <div
        style={{
          padding: "12px 20px",
          background: "rgba(0,0,0,0.25)",
          borderTop: "1px solid rgba(255,255,255,0.05)",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
        }}
      >
        <span style={{ fontSize: "12px", color: "#94a3b8" }}>
          Auto-clears alerts when triggers normalize
        </span>
        <button
          type="button"
          onClick={() => navigate("/monitor")}
          style={{
            border: "none",
            background: "linear-gradient(135deg, #16a34a, #15803d)",
            color: "#ffffff",
            padding: "6px 14px",
            borderRadius: "8px",
            fontSize: "12px",
            fontWeight: 700,
            cursor: "pointer",
            display: "flex",
            alignItems: "center",
            gap: "6px",
          }}
        >
          View on Monitor →
        </button>
      </div>
    </div>
  );
}

/* ─── News Carousel Card ─── */
function NewsCarouselCard({ payload, onAction }: { payload: any, onAction: (msg: string) => void }) {
  const news = payload.news || [];
  return (
    <div className="aegis-news-carousel-container">
      <div className="aegis-receipt-title" style={{ marginBottom: '12px' }}>
        <I.Activity color="#2f3640" size={20} />
        Latest Intelligence: {payload.symbol}
      </div>
      <div className="aegis-news-carousel">
        {news.map((item: any, i: number) => {
          const isBull = item.sentiment === 'Bullish';
          const isBear = item.sentiment === 'Bearish';
          const badgeClass = isBull ? 'buy' : isBear ? 'sell' : 'neutral';
          return (
            <div key={i} className="aegis-news-card" style={{ cursor: 'pointer' }} onClick={() => onAction("Analyze this news: " + item.headline)}>
              <div className={`aegis-news-badge ${badgeClass}`}>{item.sentiment}</div>
              <div className="aegis-news-headline">{item.headline}</div>
              <div className="aegis-news-summary">{item.summary}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ─── Smart Message Renderer ─── */
export function SmartMessage({ content, onAction }: { content: string; onAction: (msg: string) => void }) {

  // Intercept structured JSON payloads
  let cleanContent = content;
  const parsedPayloads: any[] = [];
  
  const statusRegex = /"status"\s*:\s*"(pending_confirmation|trade_executed|order_pending|order_failed|order_rejected|order_cancelled|order_uncertain|order_panel|order_history|pending_stoploss|portfolio_allocation|risk_profile|financial_snapshot|news_sentiment|historical_chart|live_stock_chart|strategy_backtest|strategy_draft|market_movers|monitor_created|agent_create_form|agent_list|agent_activity)"/;

  // ── Step 1: Extract JSON from ```json ... ``` fenced blocks (LLM default output) ──
  {
    const fenceRegex = /```(?:json)?\s*\n?([\s\S]*?)\n?```/g;
    let fenceMatch: RegExpExecArray | null;
    const fenceRanges: Array<[number, number]> = [];
    while ((fenceMatch = fenceRegex.exec(cleanContent)) !== null) {
      const inner = fenceMatch[1].trim();
      if (statusRegex.test(inner)) {
        try {
          parsedPayloads.push(JSON.parse(inner));
          fenceRanges.push([fenceMatch.index, fenceMatch.index + fenceMatch[0].length]);
        } catch (_) { /* invalid JSON, skip */ }
      }
    }
    for (let i = fenceRanges.length - 1; i >= 0; i--) {
      const [s, e] = fenceRanges[i];
      cleanContent = cleanContent.substring(0, s) + cleanContent.substring(e);
    }
    cleanContent = cleanContent.trim();
  }

  // ── Step 2: Scan for bare JSON objects not inside fences ──
  let currentIndex = 0;
  while (currentIndex < cleanContent.length) {
    const startIdx = cleanContent.indexOf('{', currentIndex);
    if (startIdx === -1) break;
    
    let braceCount = 0;
    let endIdx = -1;
    let inString = false;
    let escape = false;
    
    for (let i = startIdx; i < cleanContent.length; i++) {
      const char = cleanContent[i];
      if (escape) { escape = false; continue; }
      if (char === '\\') { escape = true; continue; }
      if (char === '"') { inString = !inString; continue; }
      
      if (!inString) {
        if (char === '{') braceCount++;
        else if (char === '}') braceCount--;
        
        if (braceCount === 0) {
          endIdx = i;
          break;
        }
      }
    }
    
    if (endIdx !== -1) {
      const jsonStr = cleanContent.substring(startIdx, endIdx + 1);
      if (statusRegex.test(jsonStr)) {
        try {
          const payload = JSON.parse(jsonStr);
          parsedPayloads.push(payload);
          cleanContent = (cleanContent.substring(0, startIdx) + cleanContent.substring(endIdx + 1));
          // Clean up dangling backticks
          cleanContent = cleanContent.replace(/```(?:json)?\s*\n*\s*```/g, '').trim();
          currentIndex = 0;
          continue;
        } catch (e) {
          // Just continue if JSON is invalid
        }
      }
    }
    // Skip complete non-card objects. An unfinished streamed object needs more tokens.
    if (endIdx === -1) break;
    currentIndex = endIdx + 1;
  }

  // Otherwise, split the message into text segments and table segments
  const segments: Array<{ type: 'text' | 'table'; content: string }> = [];
  const lines = cleanContent.split('\n');
  let currentText: string[] = [];
  let tableLines: string[] = [];
  let inTable = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('|')) {
      if (!inTable) {
        if (currentText.length > 0) {
          segments.push({ type: 'text', content: currentText.join('\n') });
          currentText = [];
        }
        inTable = true;
      }
      tableLines.push(line);
    } else {
      if (inTable) {
        segments.push({ type: 'table', content: tableLines.join('\n') });
        tableLines = [];
        inTable = false;
      }
      currentText.push(line);
    }
  }

  if (inTable && tableLines.length > 0) {
    segments.push({ type: 'table', content: tableLines.join('\n') });
  } else if (currentText.length > 0) {
    segments.push({ type: 'text', content: currentText.join('\n') });
  }

  const hasBacktest = parsedPayloads.some(p =>
    ['strategy_backtest', 'strategy_draft', 'historical_chart', 'live_stock_chart', 'market_movers', 'portfolio_allocation', 'order_panel', 'order_history', 'pending_stoploss', 'agent_create_form', 'agent_list', 'agent_activity'].includes(p.status)
  );

  const renderedSegments = segments.map((seg, i) => {
    if (seg.type === 'table') {
      const parsed = parseMarkdownTable(seg.content);
      if (parsed) {
        return <BeautifulTable key={i} headers={parsed.headers} rows={parsed.rows} />;
      }
    }
    return (
      <div key={i} className="aegis-msg-ai-text"
        dangerouslySetInnerHTML={{ __html: renderMarkdownText(seg.content) }} />
    );
  });

  const renderedPayloads = (
    <>
      {/* Grouped Trade Executions */}
      {(() => {
        const orderStatuses = ['trade_executed', 'order_pending', 'order_failed', 'order_rejected', 'order_cancelled', 'order_uncertain'];
        const executed = parsedPayloads.filter(p => orderStatuses.includes(p.status));
        if (executed.length > 1) {
          return <MultiTradeResultCard payloads={executed} />;
        }
        return null;
      })()}

      {/* Render Single Trades & Other Payloads */}
      {parsedPayloads.filter(p => {
        const orderStatuses = ['trade_executed', 'order_pending', 'order_failed', 'order_rejected', 'order_cancelled', 'order_uncertain'];
        return !orderStatuses.includes(p.status) || parsedPayloads.filter(x => orderStatuses.includes(x.status)).length === 1;
      }).map((payload, idx) => (
        <div key={`payload-${idx}`}>
          {payload.status === 'pending_confirmation' && <TradeConfirmCard payload={payload} />}
          {['trade_executed', 'order_pending', 'order_failed', 'order_rejected', 'order_cancelled', 'order_uncertain'].includes(payload.status) && <TradeResultCard payload={payload} />}
          {payload.status === 'order_panel' && <OrderPanelCard payload={payload} />}
          {payload.status === 'order_history' && <OrderHistoryCard payload={payload} onAction={onAction} />}
          {payload.status === 'pending_stoploss' && <PendingStoplossCard payload={payload} />}
          {payload.status === 'portfolio_allocation' && <PortfolioAllocationCard payload={payload} onAction={onAction} />}
          {payload.status === 'strategy_backtest' && <StrategyBacktestCard payload={payload} />}
          {payload.status === 'strategy_draft' && <StrategyDraftCard payload={payload} onAction={onAction} />}
          {payload.status === 'risk_profile' && <RiskRadarCard payload={payload} />}
          {payload.status === 'historical_chart' && <HistoricalChartCard payload={payload} />}
          {payload.status === 'live_stock_chart' && <StockChartCard symbol={payload.symbol} initialQuote={payload.quote} />}
          {payload.status === 'market_movers' && <MarketMoversCard payload={payload} onAction={onAction} />}
          {payload.status === 'financial_snapshot' && <FinancialSnapshotCard payload={payload} />}
          {payload.status === 'news_sentiment' && <NewsCarouselCard payload={payload} onAction={onAction} />}
          {payload.status === 'monitor_created' && <MonitorActiveCard payload={payload} />}
          {payload.status === 'agent_create_form' && <CreateAgentCard defaults={payload.defaults} onAction={onAction} />}
          {payload.status === 'agent_list' && <AgentDashboardCard agents={payload.agents} onAction={onAction} />}
          {payload.status === 'agent_activity' && <AgentActivityCard agent={payload.agent} activity={payload.activity} approvals={payload.approvals} onAction={onAction} />}
        </div>
      ))}
    </>
  );

  return hasBacktest ? (
    <>
      {renderedPayloads}
      {renderedSegments}
    </>
  ) : (
    <>
      {renderedSegments}
      {renderedPayloads}
    </>
  );
}



/* ─── Stock Chart Card (exact Stock page StockHeader + TimeframeBar + StockChartIndia/StockChart) ─── */
export function StockChartCard({ symbol, initialQuote }: { symbol: string; initialQuote?: QuoteData | null }) {
  const [lineData, setLineData] = useState<LinePoint[]>([]);
  const [candlesData, setCandlesData] = useState<any[]>([]);
  const [quote, setQuote] = useState<any>(initialQuote || null);
  const [timeframe, setTimeframe] = useState("1D");
  const [chartType, setChartType] = useState<"line" | "candle">("line");
  const [candleInterval, setCandleInterval] = useState<"1m" | "5m">("1m");
  const [loading, setLoading] = useState(true);

  const { lastMessage, subscribe, unsubscribe } = useWebSocket();

  const timeframeToDays: Record<string, number> = {
    "1D": 1, "1W": 7, "1M": 30, "3M": 90, "6M": 180, "1Y": 365, "5Y": 1825, "ALL": 3650,
  };

  useEffect(() => {
    if (timeframe !== "1D") return;
    subscribe("STOCK_LIVE", { symbol, interval: candleInterval });
    return () => {
      unsubscribe("STOCK_LIVE", { symbol, interval: candleInterval });
    };
  }, [symbol, timeframe, candleInterval]);

  useEffect(() => {
    if (!lastMessage) return;
    const symClean = symbol.replace(/\.(NS|BO)$/i, "").toUpperCase();
    const msgSymClean = (lastMessage.symbol || "").replace(/\.(NS|BO)$/i, "").toUpperCase();
    const isIndex = symbol.startsWith("^") || ["NIFTY", "SENSEX", "BANKNIFTY", "FINNIFTY"].includes(symClean);

    if (lastMessage.type === "INDICES_UPDATE" && isIndex && Array.isArray(lastMessage.data)) {
      const entry = lastMessage.data.find((e: any) => {
        const es = (e.symbol || "").replace(/\.(NS|BO)$/i, "").toUpperCase();
        return es === symClean || (symClean === "^NSEI" && ["NIFTY", "NIFTY 50", "^NSEI"].includes(es)) || (symClean === "^BSESN" && ["SENSEX", "^BSESN"].includes(es)) || (symClean === "^NSEBANK" && ["BANKNIFTY", "^NSEBANK"].includes(es));
      });
      if (entry && entry.price != null) {
        setLoading(false);
        setLineData((prev) => {
          if (!prev || prev.length === 0) return [{ x: Date.now() + 5.5 * 3600 * 1000, y: entry.price }];
          const updated = [...prev];
          updated[updated.length - 1] = { ...updated[updated.length - 1], y: entry.price };
          return updated;
        });
        setQuote((prev: any) => ({
          ...(prev || { symbol }),
          regularMarketPrice: entry.price,
          regularMarketChange: entry.change ?? prev?.regularMarketChange ?? 0,
          regularMarketChangePercent: entry.percent ?? prev?.regularMarketChangePercent ?? 0,
          regularMarketDayHigh: entry.high ?? prev?.regularMarketDayHigh,
          regularMarketDayLow: entry.low ?? prev?.regularMarketDayLow,
          regularMarketOpen: entry.open ?? prev?.regularMarketOpen,
          regularMarketPreviousClose: entry.prev_close ?? prev?.regularMarketPreviousClose,
          marketState: "REGULAR",
        }));
      }
      return;
    }

    if (symClean !== msgSymClean) return;

    if (lastMessage.type === "TICK_PRICE") {
      const { price: newPrice, change: newChange, percent: newPercent, high, low, open, prev_close } = lastMessage.data || {};
      if (newPrice != null) {
        setLoading(false);
        setLineData((prev) => {
          if (!prev || prev.length === 0) return [{ x: Date.now() + 5.5 * 3600 * 1000, y: newPrice }];
          const updated = [...prev];
          updated[updated.length - 1] = { ...updated[updated.length - 1], y: newPrice };
          return updated;
        });
        setCandlesData((prev) => {
          if (!prev || prev.length === 0) return [{ x: Date.now() + 5.5 * 3600 * 1000, o: newPrice, h: newPrice, l: newPrice, c: newPrice }];
          const updated = [...prev];
          const last = updated[updated.length - 1];
          updated[updated.length - 1] = {
            ...last,
            c: newPrice,
            h: Math.max(last.h ?? newPrice, newPrice),
            l: Math.min(last.l ?? newPrice, newPrice),
          };
          return updated;
        });
        setQuote((prev: any) => ({
          ...(prev || { symbol }),
          regularMarketPrice: newPrice,
          regularMarketChange: newChange ?? prev?.regularMarketChange ?? 0,
          regularMarketChangePercent: newPercent ?? prev?.regularMarketChangePercent ?? 0,
          regularMarketDayHigh: high ?? prev?.regularMarketDayHigh,
          regularMarketDayLow: low ?? prev?.regularMarketDayLow,
          regularMarketOpen: open ?? prev?.regularMarketOpen,
          regularMarketPreviousClose: prev_close ?? prev?.regularMarketPreviousClose,
          marketState: "REGULAR",
        }));
      }
    } else if (lastMessage.type === "STOCK_UPDATE") {
      const { candles, quote: newQuote } = lastMessage.data || {};
      if (Array.isArray(candles) && candles.length > 0) {
        const shifted = candles.map((d: any) => ({ ...d, x: d.x + 5.5 * 3600 * 1000 }));
        setCandlesData(shifted);
        setLineData(shifted.map((d: any) => ({ x: d.x, y: d.c })));
        setLoading(false);
      }
      if (newQuote) {
        setQuote((prev: any) => ({ ...(prev || {}), ...newQuote }));
      }
    }
  }, [lastMessage, symbol]);

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const days = timeframeToDays[timeframe] ?? 1;
      const interval = timeframe === "1D" ? candleInterval : "1d";
      const [qRes, hRes] = await Promise.all([
        fetch(`${HOST}/api/stocks/${encodeURIComponent(symbol)}/quote`),
        fetch(`${HOST}/api/stocks/${encodeURIComponent(symbol)}/history?days=${days}&interval=${interval}`),
      ]);
      if (qRes.ok) setQuote(await qRes.json());
      if (hRes.ok) {
        let candles = await hRes.json();
        if ((!Array.isArray(candles) || candles.length === 0) && timeframe === "1D") {
          const fbRes = await fetch(`${HOST}/api/stocks/${encodeURIComponent(symbol)}/history?days=7&interval=1d`);
          if (fbRes.ok) candles = await fbRes.json();
        }
        if (Array.isArray(candles)) {
          const shifted = candles.map((c: any) => ({ ...c, x: c.x + 5.5 * 3600 * 1000 }));
          setCandlesData(shifted);
          setLineData(shifted.map((c: any) => ({ x: c.x, y: c.c })));
        }
      }
    } catch (e) {
      console.error("StockChartCard fetch error:", e);
    } finally {
      setLoading(false);
    }
  }, [symbol, timeframe, candleInterval]);

  useEffect(() => { fetchData(); }, [fetchData]);

  const pct = quote?.regularMarketChangePercent ?? 0;
  const chg = quote?.regularMarketChange ?? 0;
  const name = quote?.longName || quote?.shortName || symbol.replace(".NS", "").replace(".BO", "");
  const price = quote?.regularMarketPrice ?? (lineData[lineData.length - 1]?.y || 0);
  const baseline = quote?.regularMarketPreviousClose ?? (lineData[0]?.y || null);

  const formattedCandles = [...candlesData]
    .filter((v, i, a) => a.findIndex((t) => t.x === v.x) === i)
    .sort((a, b) => a.x - b.x)
    .map((c) => ({
      time: (c.x / 1000) as any,
      open: c.o,
      high: c.h,
      low: c.l,
      close: c.c,
    }));

  return (
    <div style={{ width: '100%', background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '16px 18px', margin: '8px 0 12px' }}>
      <StockHeader
        companyName={name}
        symbol={symbol}
        price={price}
        change={chg}
        percent={pct}
        timeframe={timeframe}
        marketState={quote?.marketState ?? ""}
        quote={quote}
      />

      <div className="chart-controls">
        <TimeframeBar active={timeframe} onChange={setTimeframe} />

        <div className="chart-type-toggle">
          <button
            className={chartType === "line" ? "active" : ""}
            onClick={() => setChartType("line")}
          >
            Line
          </button>
          <button
            className={chartType === "candle" ? "active" : ""}
            onClick={() => setChartType("candle")}
          >
            Candles
          </button>
          {chartType === "candle" && timeframe === "1D" && (
            <>
              <div style={{ width: 1, backgroundColor: '#e2e8f0', margin: '0 4px', height: '16px' }} />
              <button className={candleInterval === "1m" ? "active" : ""} onClick={() => setCandleInterval("1m")}>1m</button>
              <button className={candleInterval === "5m" ? "active" : ""} onClick={() => setCandleInterval("5m")}>5m</button>
            </>
          )}
        </div>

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

      {loading && <GraphSkeleton />}

      {!loading && (
        <div className="main-chart-container" style={{ height: "340px", width: "100%", position: "relative" }}>
          {chartType === "line" ? (
            <StockChartIndia
              lineData={lineData}
              timeframe={timeframe}
              referencePrice={baseline}
              marketState={quote?.marketState ?? ""}
              trades={[]}
              percent={String(pct)}
              pendingSL={[]}
            />
          ) : (
            <StockChart data={formattedCandles} />
          )}
        </div>
      )}
    </div>
  );
}


const HERO_PROMPTS = [
  "What would you like |to explore today?",
  "Which stock |should we analyze next?",
  "Let's backtest |a new trading strategy.",
  "Want to learn about |technical indicators?",
  "How can I help you |understand the market?",
  "Ready to review |your portfolio risk?",
  "Let's dive into |some financial data.",
  "Curious about |candlestick patterns?"
];

function TypewriterQuote({ activeConvId }: { activeConvId: string | null }) {
  const [fullText, setFullText] = useState("");

  useEffect(() => {
    const quote = HERO_PROMPTS[Math.floor(Math.random() * HERO_PROMPTS.length)];
    setFullText(quote);
  }, [activeConvId]);

  // Find split point: pipe marks where accent color starts
  const pipeIdx = fullText.indexOf("|");
  const plainText = fullText.replace("|", "");
  const part1End = pipeIdx >= 0 ? pipeIdx : plainText.length;
  
  const text1 = plainText.slice(0, part1End);
  const text2 = plainText.slice(part1End);

  return (
    <h1 className="aegis-hero-heading">
      <span className="aegis-hero-heading-white">{text1}</span><span className="aegis-hero-heading-gold">{text2}</span>
    </h1>
  );
}



/* ═══════════════════════════════════════════
   MAIN AEGIS PAGE
═══════════════════════════════════════════ */
const ChatMessageBody = memo(SmartMessage);

export default function AegisPage() {
  const { user } = useContext(AuthContext);

  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const urlChatId = searchParams.get('chat');

  const [activeConvId, setActiveConvId] = useState<string | null>(() => {
    return urlChatId || localStorage.getItem('aegis-active-conv') || crypto.randomUUID();
  });
  const [serverConvs, setServerConvs] = useState<ConvMeta[]>([]);
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  const [isDark, setIsDark] = useState<boolean>(() => localStorage.getItem('aegis-theme') !== 'light');
  const [isLoadingConv, setIsLoadingConv] = useState(false);
  const [isLoadingSidebar, setIsLoadingSidebar] = useState(true);
  const [agentMode] = useState<"fast" | "deep">("deep");
  const [selectedModel, setSelectedModel] = useState<string>(() => {
    return localStorage.getItem("aegis-selected-model") || "gemini-3.5-flash-lite";
  });
  const [isModelDropdownOpen, setIsModelDropdownOpen] = useState(false);
  const modelDropdownRef = useRef<HTMLDivElement>(null);

  /* ── Sidebar Autonomous Agents State ── */
  const [showAgentsPanel, setShowAgentsPanel] = useState(false);
  const [sidebarAgents, setSidebarAgents] = useState<any[]>([]);
  const [selectedAgent, setSelectedAgent] = useState<any | null>(null);

  /* ── User Preferences (ChatGPT-style Custom Instructions & Mode) ── */
  type AegisPreferences = {
    executionMode: "confirm" | "autonomous";
    responseStyle: "report" | "concise" | "detailed";
    riskProfile: "conservative" | "moderate" | "aggressive";
    customInstructions: string;
  };
  const DEFAULT_PREFERENCES: AegisPreferences = {
    executionMode: "confirm",
    responseStyle: "report",
    riskProfile: "moderate",
    customInstructions: "",
  };
  const prefStorageKey = `aegis-preferences-${user?.uid || "guest"}`;
  const [preferences, setPreferences] = useState<AegisPreferences>(() => {
    try {
      const raw = localStorage.getItem(`aegis-preferences-${user?.uid || "guest"}`);
      return raw ? { ...DEFAULT_PREFERENCES, ...JSON.parse(raw) } : DEFAULT_PREFERENCES;
    } catch {
      return DEFAULT_PREFERENCES;
    }
  });
  const [showPreferencesModal, setShowPreferencesModal] = useState(false);
  const [draftPreferences, setDraftPreferences] = useState<AegisPreferences>(preferences);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(prefStorageKey);
      const loaded = raw ? { ...DEFAULT_PREFERENCES, ...JSON.parse(raw) } : DEFAULT_PREFERENCES;
      setPreferences(loaded);
      setDraftPreferences(loaded);
    } catch {
      setPreferences(DEFAULT_PREFERENCES);
      setDraftPreferences(DEFAULT_PREFERENCES);
    }
  }, [prefStorageKey]);

  const savePreferences = (next: AegisPreferences) => {
    setPreferences(next);
    setDraftPreferences(next);
    try {
      localStorage.setItem(prefStorageKey, JSON.stringify(next));
    } catch { /* ignore */ }
    setShowPreferencesModal(false);
  };

  const fetchSidebarAgents = useCallback(async () => {
    try {
      const res = await fetch(`${HOST}/api/agents`, { credentials: "include" });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.agents)) {
          setSidebarAgents(data.agents);
          setSelectedAgent((prev: any) =>
            prev ? data.agents.find((a: any) => a.id === prev.id) || null : null
          );
        }
      }
    } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    if (user) fetchSidebarAgents();
  }, [user, fetchSidebarAgents]);

  /* Close model dropdown on click outside */
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (modelDropdownRef.current && !modelDropdownRef.current.contains(e.target as Node)) {
        setIsModelDropdownOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);


  const messagesEndRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const titleRequestedRef = useRef<Set<string>>(new Set());

  /* Sync states to localStorage */
  useEffect(() => {
    localStorage.setItem('aegis-theme', isDark ? 'dark' : 'light');
  }, [isDark]);

  useEffect(() => {
    if (activeConvId) {
      localStorage.setItem('aegis-active-conv', activeConvId);
      if (searchParams.get('chat') !== activeConvId) {
        setSearchParams({ chat: activeConvId }, { replace: true });
      }
    } else {
      localStorage.removeItem('aegis-active-conv');
      if (searchParams.has('chat')) {
        setSearchParams({}, { replace: true });
      }
    }
  }, [activeConvId, searchParams, setSearchParams]);


  
  /* Initial load if activeConvId exists */
  useEffect(() => {
    if (activeConvId && messages.length === 0) {
      loadConversation(activeConvId);
    }
    const promptParam = searchParams.get('prompt');
    if (promptParam) {
      setInput(promptParam);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const greet = () => {
    const h = new Date().getHours();
    return h < 12 ? "Morning" : h < 17 ? "Afternoon" : "Evening";
  };

  const firstName = user?.displayName?.split(" ")[0] ?? "there";
  const initials = (user?.displayName?.[0] ?? user?.email?.[0] ?? "S").toUpperCase();

  /* Scroll to bottom ONLY when user sends a new message (not for AI response stream) */
  const prevMsgCountRef = useRef(messages.length);
  useEffect(() => {
    const isNewUserMsg = messages.length > prevMsgCountRef.current && 
      messages[messages.length - 1]?.role === "ai" && 
      messages[messages.length - 2]?.role === "user";

    if (isNewUserMsg && messagesEndRef.current && messagesEndRef.current.parentElement) {
      messagesEndRef.current.parentElement.scrollTo({
        top: messagesEndRef.current.parentElement.scrollHeight,
        behavior: "smooth"
      });
    }
    prevMsgCountRef.current = messages.length;
  }, [messages]);

  /* Load conversation list from backend */
  useEffect(() => {
    if (!user) return;
    setIsLoadingSidebar(true);
    fetch(`${HOST}/api/ai/aegis/conversations`, { credentials: "include" })
      .then(r => r.ok ? r.json() : [])
      .then(data => {
        setServerConvs(data);
        setIsLoadingSidebar(false);
      })
      .catch(() => {
        setIsLoadingSidebar(false);
      });
  }, [user]);

  /* Save conversation to backend whenever messages change */
  useEffect(() => {
    if (!user || messages.length === 0 || !activeConvId) return;
    const existingTitle = serverConvs.find(c => c.id === activeConvId)?.title;
    const title = existingTitle || messages.find(m => m.role === "user")?.content?.slice(0, 50) || "New chat";

    // Only send isNew=true once per conversation to prevent redundant backend LLM requests during streaming
    const isNew = !existingTitle && !titleRequestedRef.current.has(activeConvId);
    if (isNew) {
      titleRequestedRef.current.add(activeConvId);
    }

    fetch(`${HOST}/api/ai/aegis/conversations`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: activeConvId, title, messages, isNew }),
    })
      .then(res => res.json())
      .then(data => {
        if (data.generatedTitle && data.generatedTitle !== existingTitle) {
          setServerConvs(prev => {
            const exists = prev.find(c => c.id === activeConvId);
            if (exists) {
              return prev.map(c => c.id === activeConvId ? { ...c, title: data.generatedTitle } : c);
            } else {
              return [{ id: activeConvId, title: data.generatedTitle, updatedAt: new Date().toISOString() }, ...prev];
            }
          });
        }
      })
      .catch(() => { });
  }, [messages, activeConvId]);

  /* Load a single conversation */
  const loadConversation = async (id: string) => {
    setSelectedAgent(null);
    if (streaming) return;
    if (id === activeConvId && messages.length > 0) return;
    
    // Immediate UI feedback
    setActiveConvId(id);
    setMessages([]); 
    setIsLoadingConv(true);

    try {
      const res = await fetch(`${HOST}/api/ai/aegis/conversations/${id}`, { credentials: "include" });
      if (!res.ok) return;
      const conv = await res.json();
      
      // Force isStreaming to false for loaded messages so they aren't stuck "thinking"
      const loadedMessages = (conv.messages || []).map((m: any) => ({ 
        ...m, 
        isStreaming: false 
      }));
      setMessages(loadedMessages);
    } catch { 
      /* silent */ 
    } finally {
      setIsLoadingConv(false);
    }
  };

  /* New chat */
  const newChat = () => {
    setSelectedAgent(null);
    if (messages.length === 0) return; // Already in a new/empty chat
    
    if (abortRef.current) abortRef.current.abort();
    setMessages([]);
    setActiveConvId(crypto.randomUUID());
    setInput("");
    setStreaming(false);
  };

  /* Immediate Stop Handler */
  const handleStop = useCallback(() => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    setStreaming(false);
    setMessages(prev => prev.map(m => m.isStreaming ? { ...m, isStreaming: false } : m));
  }, []);

  /* Send message */
  const handleSend = useCallback(async (forcedText?: string) => {
    const text = (forcedText || input).trim();
    if (!text || streaming) return;

    const convId = activeConvId || crypto.randomUUID();
    if (!activeConvId) {
      setActiveConvId(convId);
    }
    
    // Eagerly add to sidebar so it reflects immediately for new chats
    setServerConvs(prev => {
      if (prev.some(c => c.id === convId)) return prev;
      return [{ 
        id: convId, 
        title: text.length > 30 ? text.slice(0, 30) + "..." : text, 
        updatedAt: new Date().toISOString() 
      }, ...prev];
    });

    const now = new Date().toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });

    const userMsg: Message = { id: crypto.randomUUID(), role: "user", content: text, time: now };
    const aiMsg: Message = { id: crypto.randomUUID(), role: "ai", content: "", time: now, isStreaming: true, model: selectedModel };

    setMessages(prev => [...prev, userMsg, aiMsg]);
    setInput("");
    setStreaming(true);

    const history = [...messages, userMsg].map((m, idx, arr) => {
      const isLast = idx === arr.length - 1;
      const content =
        isLast && selectedAgent
          ? `[Target Autonomous Agent: "${selectedAgent.name}" (id: ${selectedAgent.id})] ${m.content}`
          : m.content;
      return { id: m.id, role: m.role === "ai" ? "assistant" : m.role, content };
    });

    abortRef.current = new AbortController();

    try {
      const res = await fetch(`${HOST}/api/ai/aegis/chat`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ 
          messages: history, 
          thread_id: activeConvId,
          uid: user?.uid, // Pass UID for portfolio/trading tools
          displayName: user?.displayName, // Pass display name for personalization
          preferences,
          mode: agentMode,
          model: selectedModel,
        }),
        signal: abortRef.current.signal,
      });

      if (!res.ok || !res.body) {
        setMessages(prev => prev.map(m => m.id === aiMsg.id ? { ...m, content: "⚠️ Failed to reach AEGIS. Please try again.", isStreaming: false } : m));
        setStreaming(false);
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      let firstDataReceived = false;

      // Update AI message by id
      const updateAI = (updater: (prev: string) => string, extra?: Partial<Message>) =>
        setMessages(prev => prev.map(m => m.id === aiMsg.id ? { ...m, content: updater(m.content), ...extra } : m));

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
              setMessages(prev => prev.map(m => {
                if (m.id === aiMsg.id) {
                  return {
                    ...m,
                    statuses: [...(m.statuses || []), evt.text]
                  };
                }
                return m;
              }));
              firstDataReceived = true;
            } else if (evt.type === "token") {
              setMessages(prev => prev.map(m => {
                if (m.id === aiMsg.id) {
                  return {
                    ...m,
                    content: firstDataReceived ? m.content + evt.text : evt.text
                  };
                }
                return m;
              }));
              firstDataReceived = true;
            } else if (evt.type === "model") {
              updateAI(p => p, { model: evt.model });
            } else if (evt.type === "symbol") {
              updateAI(p => p, { symbol: evt.symbol });
            } else if (evt.type === "done") {
              updateAI(p => p, { isStreaming: false });
            } else if (evt.type === "error") {
              updateAI(_ => `⚠️ ${evt.text}`, { isStreaming: false });
            }
          } catch { /* partial */ }
        }
      }

      updateAI(p => p, { isStreaming: false });
    } catch (err: any) {
      if (err.name === "AbortError") {
        setMessages(prev => prev.map(m => m.id === aiMsg.id ? { ...m, isStreaming: false } : m));
      } else {
        setMessages(prev => prev.map(m => m.id === aiMsg.id ? { ...m, content: "⚠️ Connection lost. Please try again.", isStreaming: false } : m));
      }
    } finally {
      setStreaming(false);
      fetchSidebarAgents();
    }
  }, [input, streaming, messages, activeConvId, selectedModel, agentMode, selectedAgent, fetchSidebarAgents]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); handleSend(); }
  };

  const quickActions = [
    { icon: <I.ChartLine />, label: "Analyze a stock" },
    { icon: <I.ListBullet />, label: "Build a watchlist" },
    { icon: <I.Shield />, label: "Check portfolio risk" },
    { icon: <I.Activity />, label: "Market summary" },
    { icon: <I.Backtest />, label: "Backtest a strategy" },
  ];

  /* const allConvs = [
    ...serverConvs.map(c => ({ id: c.id, label: c.title, server: true })),
    ...Object.entries(CONVERSATIONS_STATIC).flatMap(([, items]) => items.map(i => ({ id: i, label: i, server: false }))),
  ]; */

  /* Quick action triggered from child components */
  const latestSend = useRef(handleSend);
  useLayoutEffect(() => { latestSend.current = handleSend; }, [handleSend]);
  const onQuickAction = useCallback((text: string) => {
    setSelectedAgent(null);
    latestSend.current(text);
  }, []);

  const showHero = messages.length === 0 && !isLoadingConv;

  return (
    <div className={`aegis-shell${isDark ? ' dark' : ' light'}`}>
      {/* ── LEFT SIDEBAR ── */}
      <aside className={`aegis-sidebar ${isSidebarOpen ? "" : "collapsed"}`}>
        <div className="aegis-brand">
          <div className="aegis-brand-row">
            <div className="aegis-brand-logo" onClick={() => setIsSidebarOpen(!isSidebarOpen)} style={{ cursor: 'pointer' }}>
              <img src={aegisLogo} alt="AEGIS" className="aegis-brand-img" />
              <span className="aegis-brand-name">AEGIS</span>
            </div>
          </div>
        </div>
        <div className="aegis-brand-tagline">Intelligent Insights. Smarter Trades.</div>

        <button className="aegis-new-chat-btn" onClick={newChat}>
          <I.Plus /> <span className="aegis-new-chat-btn-text">New Chat</span>
        </button>

        <button 
          className="aegis-theme-btn" 
          onClick={() => setIsDark(d => !d)}
          title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
        >
          {isDark ? <I.Sun /> : <I.Moon />} 
          <span className="aegis-theme-btn-text">{isDark ? 'Light Mode' : 'Dark Mode'}</span>
        </button>

        <button
          className="aegis-theme-btn"
          onClick={() => {
            setShowAgentsPanel(p => !p);
            fetchSidebarAgents();
          }}
          title="Show & select autonomous agents"
          style={{ marginTop: "6px", justifyContent: "space-between" }}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: "8px" }}>
            <I.Trading />
            <span className="aegis-theme-btn-text">Show Agents</span>
          </span>
          {sidebarAgents.length > 0 && (
            <span style={{ fontSize: "10px", fontWeight: 700, padding: "1px 6px", borderRadius: "999px", background: "rgba(16, 185, 129, 0.16)", color: "#10b981" }}>
              {sidebarAgents.length}
            </span>
          )}
        </button>

        <button
          className="aegis-theme-btn"
          onClick={() => {
            setDraftPreferences(preferences);
            setShowPreferencesModal(true);
          }}
          title="Customize how Aegis works and responds"
          style={{ marginTop: "6px", justifyContent: "space-between" }}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: "8px" }}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/>
              <circle cx="12" cy="12" r="3"/>
            </svg>
            <span className="aegis-theme-btn-text">Preferences</span>
          </span>
          <span style={{ fontSize: "10px", fontWeight: 700, padding: "1px 6px", borderRadius: "999px", background: "rgba(99, 102, 241, 0.14)", color: "#6366f1", textTransform: "capitalize" }}>
            {preferences.executionMode === "autonomous" ? "Auto" : preferences.responseStyle}
          </span>
        </button>

        {showAgentsPanel && isSidebarOpen && (
          <div style={{ margin: "6px 10px 4px", padding: "8px", borderRadius: "10px", border: "1px solid var(--border-light, rgba(148,163,184,0.22))", background: "rgba(15, 23, 42, 0.04)", display: "flex", flexDirection: "column", gap: "6px" }}>
            <div style={{ display: "flex", gap: "6px" }}>
              <button
                type="button"
                onClick={() => onQuickAction("show my agents")}
                style={{ flex: 1, padding: "5px 6px", borderRadius: "6px", border: "1px solid var(--border-light, rgba(148,163,184,0.25))", background: "transparent", color: "inherit", fontSize: "11px", fontWeight: 600, cursor: "pointer" }}
              >
                Dashboard
              </button>
              <button
                type="button"
                onClick={() => onQuickAction("create an autonomous agent")}
                style={{ flex: 1, padding: "5px 6px", borderRadius: "6px", border: "none", background: "#0f172a", color: "#fff", fontSize: "11px", fontWeight: 600, cursor: "pointer" }}
              >
                + Create
              </button>
            </div>

            {sidebarAgents.length === 0 ? (
              <div style={{ fontSize: "11px", color: "#64748b", padding: "4px 2px" }}>
                No agents yet. Click + Create.
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: "4px", maxHeight: "170px", overflowY: "auto" }}>
                {sidebarAgents.map((ag) => {
                  const isSel = selectedAgent?.id === ag.id;
                  const dotColor = ag.status === "running" ? "#10b981" : ag.status === "paused" ? "#f59e0b" : ag.status === "monitoring" ? "#3b82f6" : "#ef4444";
                  return (
                    <button
                      key={ag.id}
                      type="button"
                      onClick={() => setSelectedAgent(isSel ? null : ag)}
                      title="Click to select & modify with chat prompts"
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        padding: "6px 8px",
                        borderRadius: "7px",
                        border: isSel ? "1px solid #10b981" : "1px solid transparent",
                        background: isSel ? "rgba(16, 185, 129, 0.14)" : "transparent",
                        color: "inherit",
                        fontSize: "12px",
                        cursor: "pointer",
                        textAlign: "left",
                      }}
                    >
                      <span style={{ display: "inline-flex", alignItems: "center", gap: "6px", overflow: "hidden" }}>
                        <span style={{ width: "7px", height: "7px", borderRadius: "50%", background: dotColor, flexShrink: 0 }} />
                        <span style={{ fontWeight: isSel ? 700 : 500, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                          {ag.name}
                        </span>
                      </span>
                      <span style={{ fontSize: "10.5px", fontWeight: 600, color: Number(ag.pnlPercent || 0) >= 0 ? "#10b981" : "#ef4444" }}>
                        {Number(ag.pnlPercent || 0) >= 0 ? "+" : ""}{Number(ag.pnlPercent || 0).toFixed(1)}%
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}




        <div className="aegis-conv-section">
          {isLoadingSidebar ? (
            <>
              <div className="aegis-conv-group-label">Saved Conversations</div>
              <div className="aegis-conv-list">
                {[1, 2, 3].map(i => (
                  <div key={i} className="aegis-conv-item" style={{ height: '36px', background: 'var(--s-bg-light)', borderRadius: '6px', marginBottom: '8px', opacity: 0.5, animation: 'pulse 2s cubic-bezier(0.4, 0, 0.6, 1) infinite' }}></div>
                ))}
              </div>
            </>
          ) : serverConvs.length > 0 && (
            <>
              <div className="aegis-conv-group-label">Saved Conversations</div>
              <div className="aegis-conv-list">
                {serverConvs.map(c => (
                  <div key={c.id} className={`aegis-conv-item${activeConvId === c.id ? " active" : ""}`}
                    onClick={() => loadConversation(c.id)}>
                    <div className="aegis-conv-item-content">
                      <div className="aegis-conv-item-title">
                        <span className="aegis-conv-title-text">{c.title}</span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>

      </aside>

      {/* ── MAIN CHAT ── */}
      <main className="aegis-main">
        {showPreferencesModal && (
          <div className="aegis-pref-overlay" onClick={() => setShowPreferencesModal(false)}>
            <div className="aegis-pref-modal" onClick={(e) => e.stopPropagation()}>
              <div className="aegis-pref-header">
                <div>
                  <h3 className="aegis-pref-title">Aegis Preferences</h3>
                  <p className="aegis-pref-subtitle">Customize how Aegis analyzes markets, formats reports, and handles trades.</p>
                </div>
                <button type="button" className="aegis-pref-close" onClick={() => setShowPreferencesModal(false)} aria-label="Close preferences">×</button>
              </div>

              <div className="aegis-pref-body">
                <div className="aegis-pref-group">
                  <label className="aegis-pref-label">Working Mode</label>
                  <div className="aegis-pref-options">
                    {[
                      { id: "confirm", title: "Ask Before Trading", desc: "Always confirm orders & actions with you first" },
                      { id: "autonomous", title: "Autonomous", desc: "Act proactively & propose/execute agent workflows" },
                    ].map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        className={`aegis-pref-opt${draftPreferences.executionMode === opt.id ? " active" : ""}`}
                        onClick={() => setDraftPreferences(p => ({ ...p, executionMode: opt.id as "confirm" | "autonomous" }))}
                      >
                        <span className="aegis-pref-opt-title">{opt.title}</span>
                        <span className="aegis-pref-opt-desc">{opt.desc}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="aegis-pref-group">
                  <label className="aegis-pref-label">Response Format</label>
                  <div className="aegis-pref-options aegis-pref-options-3">
                    {[
                      { id: "report", title: "Research Report", desc: "Structured analyst report" },
                      { id: "concise", title: "Concise", desc: "Short bullet highlights" },
                      { id: "detailed", title: "Deep Dive", desc: "Thorough institutional detail" },
                    ].map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        className={`aegis-pref-opt${draftPreferences.responseStyle === opt.id ? " active" : ""}`}
                        onClick={() => setDraftPreferences(p => ({ ...p, responseStyle: opt.id as "report" | "concise" | "detailed" }))}
                      >
                        <span className="aegis-pref-opt-title">{opt.title}</span>
                        <span className="aegis-pref-opt-desc">{opt.desc}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="aegis-pref-group">
                  <label className="aegis-pref-label">Risk Profile</label>
                  <div className="aegis-pref-options aegis-pref-options-3">
                    {(["conservative", "moderate", "aggressive"] as const).map((rp) => (
                      <button
                        key={rp}
                        type="button"
                        className={`aegis-pref-opt${draftPreferences.riskProfile === rp ? " active" : ""}`}
                        onClick={() => setDraftPreferences(p => ({ ...p, riskProfile: rp }))}
                      >
                        <span className="aegis-pref-opt-title" style={{ textTransform: "capitalize" }}>{rp}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="aegis-pref-group">
                  <label className="aegis-pref-label" htmlFor="aegis-custom-inst">Custom Instructions</label>
                  <textarea
                    id="aegis-custom-inst"
                    className="aegis-pref-textarea"
                    rows={3}
                    placeholder="e.g., Focus on NSE swing trades, always highlight stop-loss levels and risk-reward ratios..."
                    value={draftPreferences.customInstructions}
                    onChange={(e) => setDraftPreferences(p => ({ ...p, customInstructions: e.target.value }))}
                  />
                </div>
              </div>

              <div className="aegis-pref-footer">
                <button
                  type="button"
                  className="aegis-pref-btn-secondary"
                  onClick={() => setDraftPreferences(DEFAULT_PREFERENCES)}
                >
                  Reset
                </button>
                <div style={{ display: "flex", gap: "8px" }}>
                  <button
                    type="button"
                    className="aegis-pref-btn-secondary"
                    onClick={() => setShowPreferencesModal(false)}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="aegis-pref-btn-primary"
                    onClick={() => savePreferences(draftPreferences)}
                  >
                    Save Preferences
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
        {/* Cinematic background */}
        <div className="aegis-bg-canvas" aria-hidden="true">
          {/* Glowing planet orb — top-left (hidden in light mode via CSS) */}
          <div className="aegis-orb" />
          
          {/* Elegant zoomed-out flowing lines for both themes */}
          <svg className="aegis-elegant-waves" viewBox="0 0 1600 900" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }}>
            <g fill="none" strokeLinecap="round">
              <path d="M -200 1100 Q 500 200 900 550 T 1900 -200" stroke="var(--elegant-wave-1, #e0ece4)" strokeWidth="6" className="aegis-wave-path" />
              <path d="M -150 1200 Q 600 300 1000 650 T 2000 -100" stroke="var(--elegant-wave-2, #ebf2ee)" strokeWidth="10" className="aegis-wave-path" />
            </g>
          </svg>
        </div>
        {selectedAgent ? (
          <AgentWorkspaceView
            agentId={selectedAgent.id}
            onBackToChat={() => setSelectedAgent(null)}
            onAgentsChanged={fetchSidebarAgents}
          />
        ) : (
        <>
        {showHero && (
          <div className="aegis-hero-container">
            <div className="aegis-hero">
              <div className="aegis-hero-logo-wrap">
                <img src={aegisLogo} alt="AEGIS AI" className="aegis-hero-logo" />
              </div>
              <div className="aegis-hero-eyebrow">Good {greet()}, {firstName}</div>
              <TypewriterQuote activeConvId={activeConvId} />
              <p className="aegis-hero-sub">Get real-time insights, research, analysis and more — all in one place.</p>
            </div>
            <div className="aegis-quick-actions">
              {quickActions.map(({ icon, label }) => (
                <button key={label} className="aegis-chip" onClick={() => setInput(label)}>
                  {icon}{label}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Loading Indicator (Skeleton) */}
        {isLoadingConv && (
          <div className="aegis-messages" style={{ overflowY: 'hidden' }}>
            {/* Mock User Message */}
            <div className="aegis-msg-user" style={{ opacity: 0.7 }}>
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', width: '100%' }}>
                <div className="aegis-skeleton-bubble" style={{ width: '40%', height: '40px', borderTopRightRadius: 4 }}></div>
              </div>
              <div className="aegis-skeleton-avatar"></div>
            </div>
            
            {/* Mock AI Message */}
            <div className="aegis-msg-ai" style={{ opacity: 0.7, marginTop: '24px' }}>
              <div className="aegis-skeleton-avatar"></div>
              <div style={{ display: 'flex', flexDirection: 'column', width: '100%', gap: '12px', marginTop: '8px' }}>
                <div className="aegis-skeleton-bubble" style={{ width: '85%', height: '18px' }}></div>
                <div className="aegis-skeleton-bubble" style={{ width: '95%', height: '18px' }}></div>
                <div className="aegis-skeleton-bubble" style={{ width: '60%', height: '18px' }}></div>
              </div>
            </div>
          </div>
        )}

        {/* Messages */}
        {!showHero && !isLoadingConv && (
          <div className="aegis-messages">
            {messages.map(msg =>
              msg.role === "user" ? (
                <div key={msg.id} className="aegis-msg-user">
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end' }}>
                    <div className="aegis-msg-user-bubble">{msg.content}</div>
                    <div className="aegis-msg-user-time">{msg.time}</div>
                  </div>
                  <div className="aegis-msg-user-avatar">
                    {user?.photoURL ? (
                      <img src={user.photoURL} alt={firstName} style={{ width: '100%', height: '100%', borderRadius: '50%', objectFit: 'cover' }} />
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
                        // Only display actionable tool execution statuses (e.g. Fetching balance...), not internal reasoning or synthesis steps
                        const isThinkingOrSynthesis = /synthesiz|analyzing query|reasoning|thinking|structuring|planning/i.test(activeStatus);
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
                      <ChatMessageBody
                        content={msg.content}
                        onAction={onQuickAction}
                      />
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

                    {/* Live chart card when a symbol was detected (skip if payload already rendered a chart) */}
                    {msg.symbol && !msg.isStreaming && !/live_stock_chart|historical_chart|strategy_backtest/.test(msg.content || '') && (
                      <StockChartCard symbol={msg.symbol} />
                    )}

                    {!msg.isStreaming && msg.content && (
                      <div className="aegis-msg-ai-actions" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <button className="aegis-msg-ai-action-btn" title="Copy"
                          onClick={() => navigator.clipboard.writeText(msg.content)}>
                          <I.Copy />
                        </button>
                        <button className="aegis-msg-ai-action-btn" title="Helpful"><I.ThumbUp /></button>
                        <button className="aegis-msg-ai-action-btn" title="Not helpful"><I.ThumbDown /></button>
                      </div>
                    )}
                  </div>
                </div>
              )
            )}
            <div ref={messagesEndRef} />
          </div>
        )}

        {/* Input Bar */}
        <div className="aegis-input-bar">
          <div className="aegis-input-inner">
            <button className="aegis-input-attach-btn"><I.Paperclip /></button>
            <textarea
              id="aegis-chat-input"
              className="aegis-input-field"
              rows={1}
              placeholder="Ask AEGIS a follow-up question…"
              value={input}
              onChange={e => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={streaming}
            />

            {/* ── Custom Styled Model Selector Dropdown ── */}
            <div className="aegis-custom-select-container" ref={modelDropdownRef}>
              <button
                type="button"
                className={`aegis-custom-select-trigger ${isModelDropdownOpen ? "open" : ""}`}
                onClick={() => !streaming && setIsModelDropdownOpen(prev => !prev)}
                title="Switch AI Model"
              >
                <span className="aegis-model-dot" />
                <span className="aegis-model-label">
                  {selectedModel.replace("gemini-", "Gemini ").replace("meta-llama/", "").replace("openai/", "").replace("qwen/", "")}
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
                      {selectedModel === m.id && <span className="aegis-item-check"><I.CheckCircle2 size={13} color="#10b981" /></span>}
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
                      {selectedModel === m.id && <span className="aegis-item-check"><I.CheckCircle2 size={13} color="#10b981" /></span>}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <button className="aegis-send-btn" onClick={streaming ? handleStop : () => handleSend()}
              title={streaming ? "Stop" : "Send"}
              style={streaming ? { background: "#dc2626" } : {}}>
              {streaming ? <I.Loader /> : <I.Send />}
            </button>
          </div>
          <div className="aegis-input-disclaimer">
            AEGIS provides educational insights, not financial advice. Always do your own research.
          </div>
        </div>
        </>
        )}
      </main>


      <style>{`
        /* ── Custom Styled Model Selector Dropdown ── */
        .aegis-custom-select-container {
          position: relative;
          display: inline-flex;
          align-items: center;
          margin-right: 8px;
          flex-shrink: 0;
          user-select: none;
        }
        .aegis-custom-select-trigger {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          height: 30px;
          padding: 4px 10px;
          background: var(--bg-card, #121822);
          border: 1px solid var(--border-light, rgba(255, 255, 255, 0.12));
          border-radius: 15px;
          color: var(--text-primary, #ffffff);
          cursor: pointer;
          font-family: inherit;
          transition: all 0.2s cubic-bezier(0.4, 0, 0.2, 1);
          box-shadow: 0 1px 3px rgba(0, 0, 0, 0.1);
        }
        .aegis-custom-select-trigger:hover,
        .aegis-custom-select-trigger.open {
          border-color: #6366f1;
          box-shadow: 0 0 10px rgba(99, 102, 241, 0.22);
          background: var(--bg-hover, #1E293B);
        }
        .aegis-model-dot {
          width: 6px;
          height: 6px;
          border-radius: 50%;
          background: #10b981;
          box-shadow: 0 0 6px #10b981;
          flex-shrink: 0;
        }
        .aegis-model-label {
          font-size: 11.5px;
          font-weight: 600;
          letter-spacing: 0.01em;
          white-space: nowrap;
          max-width: 140px;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .aegis-select-arrow {
          display: flex;
          align-items: center;
          color: var(--text-secondary, #94a3b8);
          transition: transform 0.2s ease;
        }
        .aegis-select-arrow.open {
          transform: rotate(180deg);
        }

        /* ── Dropdown Popup Menu ── */
        .aegis-custom-dropdown-menu {
          position: absolute;
          bottom: calc(100% + 8px);
          right: 0;
          width: 250px;
          max-height: 360px;
          overflow-y: auto;
          background: var(--bg-card, #121822);
          border: 1px solid var(--border-light, rgba(255, 255, 255, 0.15));
          border-radius: 12px;
          box-shadow: 0 12px 30px -4px rgba(0, 0, 0, 0.45), 0 4px 12px -2px rgba(0, 0, 0, 0.25);
          padding: 6px;
          z-index: 1000;
          backdrop-filter: blur(12px);
          animation: aegis-dropdown-pop 0.18s cubic-bezier(0.16, 1, 0.3, 1) forwards;
        }

        @keyframes aegis-dropdown-pop {
          from {
            opacity: 0;
            transform: translateY(6px) scale(0.97);
          }
          to {
            opacity: 1;
            transform: translateY(0) scale(1);
          }
        }

        .aegis-dropdown-group-header {
          padding: 6px 8px 4px;
        }
        .aegis-dropdown-group-header.groq {
          margin-top: 6px;
          border-top: 1px solid var(--border-light, rgba(255, 255, 255, 0.08));
          padding-top: 8px;
        }
        .aegis-group-tag {
          font-size: 10px;
          font-weight: 800;
          text-transform: uppercase;
          letter-spacing: 0.06em;
          padding: 2px 6px;
          border-radius: 4px;
        }
        .aegis-group-tag.gemini {
          color: #818cf8;
          background: rgba(99, 102, 241, 0.12);
        }
        .aegis-group-tag.groq {
          color: #f97316;
          background: rgba(249, 115, 22, 0.12);
        }

        .aegis-dropdown-item {
          display: flex;
          align-items: center;
          justify-content: space-between;
          width: 100%;
          padding: 7px 9px;
          background: transparent;
          border: none;
          border-radius: 7px;
          cursor: pointer;
          color: var(--text-primary, #ffffff);
          font-family: inherit;
          text-align: left;
          transition: background 0.15s ease;
        }
        .aegis-dropdown-item:hover {
          background: var(--bg-hover, rgba(255, 255, 255, 0.07));
        }
        .aegis-dropdown-item.active {
          background: rgba(99, 102, 241, 0.14);
          font-weight: 600;
        }
        .aegis-item-info {
          display: flex;
          align-items: center;
          gap: 6px;
          overflow: hidden;
        }
        .aegis-item-name {
          font-size: 11.5px;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .aegis-item-tag {
          font-size: 9.5px;
          font-weight: 700;
          padding: 1px 5px;
          border-radius: 3px;
          background: rgba(99, 102, 241, 0.15);
          color: #818cf8;
        }
        .aegis-item-tag.groq {
          background: rgba(249, 115, 22, 0.15);
          color: #fb923c;
        }
        .aegis-item-check {
          display: flex;
          align-items: center;
          margin-left: 6px;
          flex-shrink: 0;
        }

        @keyframes aegis-spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
        .aegis-spin { animation: aegis-spin 1s linear infinite; }

        /* ── Status pill ── */
        @keyframes aegis-pill-in {
          from { opacity: 0; transform: translateY(3px); }
          to   { opacity: 1; transform: translateY(0); }
        }
        @keyframes aegis-sweep {
          0%   { width: 0%; opacity: 1; }
          85%  { width: 90%; opacity: 1; }
          100% { width: 90%; opacity: 0.4; }
        }
        @keyframes aegis-tick-pulse {
          0%, 100% { opacity: 0.5; transform: scale(0.9); }
          50%      { opacity: 1;   transform: scale(1.15); }
        }

        .aegis-status-pill {
          display: inline-flex; flex-direction: column; gap: 5px;
          margin-bottom: 10px; animation: aegis-pill-in 0.18s ease both;
        }
        .aegis-status-row { display: flex; align-items: center; gap: 7px; }
        .aegis-status-dot {
          font-size: 9px; font-weight: 800; color: #10b981;
          flex-shrink: 0; animation: aegis-tick-pulse 1.4s ease-in-out infinite; line-height: 1;
        }
        .aegis-status-text {
          font-size: 12px; font-weight: 500;
          color: var(--status-text);
          letter-spacing: 0.01em; font-family: 'Inter', sans-serif;
        }
        .aegis-status-bar-track {
          height: 2px; background: var(--status-track);
          border-radius: 2px; overflow: hidden; width: 140px;
        }
        .aegis-status-bar-fill {
          height: 100%;
          background: linear-gradient(90deg, #10b981, #6366f1);
          border-radius: 2px;
          animation: aegis-sweep 2.4s cubic-bezier(0.4, 0, 0.2, 1) infinite;
        }

      `}</style>
    </div>
  );
}
