// @ts-nocheck
// import {
//   Chart as ChartJS,
//   LinearScale,
//   TimeScale,
//   LineElement,
//   PointElement,
//   Tooltip
// } from "chart.js";

import {
  Chart as ChartJS,
  LinearScale,
  TimeScale,
  TimeSeriesScale,
  LineElement,
  PointElement,
  Tooltip,
  ScatterController,
    LineController,      // ✅ ADD THIS
   // 👈 ADD THIS

} from "chart.js";
ChartJS.register(
  LinearScale,
  TimeScale,
  TimeSeriesScale,
  LineElement,
    LineController,      // ✅ ADD THIS

  PointElement,
  Tooltip,
  ScatterController,
  zoomPlugin
);

import { Chart } from "react-chartjs-2";
import { useTheme } from "../../context/ThemeContext";
import { chartPalette, darkMarketColors } from "./chartPalette";
import "chartjs-adapter-date-fns";
import zoomPlugin from "chartjs-plugin-zoom";
import { useEffect, useState, useMemo } from "react";
import { createPortal } from "react-dom";

type Trade = {
  side: "BUY" | "SELL" | "PARTIAL";
  quantity: number;
  pricePerShare: number;
  createdAtIST: string | number;
  pnl?: number;
  reason?: string;
};


/* =========================
   GLOBAL STATE
========================= */
let hoverIndex: number | null = null;
let currentIndex: number | null = null;

/* =========================
   GROWW STYLE PLUGIN
========================= */
/* =========================
   GLOBAL STATE
========================= */


/* =========================
   GROWW STYLE PLUGIN
========================= */
const growwPlugin = {
  id: "growwPluginV9",

  afterEvent(chart: any, args: any) {
    if (!chart.options.plugins?.growwPluginV9 || !chart.options.plugins.growwPluginV9.timeframe) return;
    const event = args.event;

    // Save mouse position for horizontal/marker hover detection
    chart.options.plugins.growwPluginV9.mx = event.x;
    chart.options.plugins.growwPluginV9.my = event.y;

    if (event.type === "mousemove") {
      const trades = chart.options.plugins.growwPluginV9.trades ?? [];
      const currentHovered = chart.options.plugins.growwPluginV9.mouseHoveredTradeIndex;
      
      let closestTrade = null;
      let minDistance = 25; // 25 pixels max hover radius

      let distToCurrent = Infinity;

      if (chart.scales.x && chart.scales.y && event.x != null && event.y != null) {
        
        // Find distance to current hovered trade (if any) to apply stickiness
        if (currentHovered !== null && currentHovered !== undefined) {
           const t = trades.find((tr: any) => tr.originalIndex === currentHovered);
           if (t) {
               const tx = chart.scales.x.getPixelForValue(t.x);
               const ty = chart.scales.y.getPixelForValue(t.y);
               if (Number.isFinite(tx) && Number.isFinite(ty)) {
                   distToCurrent = Math.sqrt(Math.pow(tx - event.x, 2) + Math.pow(ty - event.y, 2));
               }
           }
        }

        for (let i = 0; i < trades.length; i++) {
           const t = trades[i];
           const tx = chart.scales.x.getPixelForValue(t.x);
           const ty = chart.scales.y.getPixelForValue(t.y);
           if (!Number.isFinite(tx) || !Number.isFinite(ty)) continue;
           const dist = Math.sqrt(Math.pow(tx - event.x, 2) + Math.pow(ty - event.y, 2));
           
           if (dist < minDistance) {
               minDistance = dist;
               closestTrade = t.originalIndex;
           }
        }

        // Apply hysteresis: only switch if the new closest trade is significantly closer (e.g. > 8px closer),
        // or if the current one is no longer within the hover radius.
        if (currentHovered !== null && currentHovered !== undefined && distToCurrent <= 25) {
            if (closestTrade !== currentHovered && minDistance < distToCurrent - 8) {
                // Switch to new trade because it's significantly closer
            } else {
                // Stick to current trade
                closestTrade = currentHovered;
            }
        }
      }
      chart.options.plugins.growwPluginV9.mouseHoveredTradeIndex = closestTrade;

      const points = chart.getElementsAtEventForMode(
        event,
        "index",
        { intersect: false },
        false
      );
      hoverIndex = points.length ? points[0].index : null;
      chart.draw();
    }

    if (event.type === "mouseout") {
      hoverIndex = null;
      chart.options.plugins.growwPluginV9.mx = null;
      chart.options.plugins.growwPluginV9.my = null;
      chart.options.plugins.growwPluginV9.mouseHoveredTradeIndex = null;
      chart.draw();
    }
  },

  afterDraw(chart: any) {
    if (!chart.options.plugins?.growwPluginV9 || !chart.options.plugins.growwPluginV9.timeframe) return;
    const ctx = chart.ctx;
    const meta = chart.getDatasetMeta(0);
    if (!meta?.data?.length) return;
    const palette = chartPalette();

    ctx.save();

    const { left, top, bottom } = chart.chartArea;
    const right = chart.chartArea.right;
    const guideRight = chart.options.plugins.growwPluginV9.liveBars ? meta.data.at(-1).x : right;

    /* =====================
       BASELINE (PREVIOUS CLOSE)
    ===================== */
    const refPrice = chart.options.plugins?.growwPluginV9?.referencePrice;
    if (refPrice != null && chart.scales.y) {
      const y = chart.scales.y.getPixelForValue(refPrice);
      ctx.save();
      ctx.setLineDash([8, 6]);
      ctx.beginPath();
      ctx.moveTo(left, y);
      ctx.lineTo(guideRight, y);
      ctx.strokeStyle = "rgba(156, 163, 175, 0.45)"; // Soft grey
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.restore();
    }

    /* =====================
       STOPLOSS LINES
    ===================== */
    const mx = chart.options.plugins?.growwPluginV9?.mx;
    const my = chart.options.plugins?.growwPluginV9?.my;
    const slOrders = chart.options.plugins?.growwPluginV9?.pendingSL ?? [];
    
    const ds = chart.data.datasets[0]?.data;
    const currentPrice = ds?.length ? (ds[ds.length - 1] as any).y : null;

    slOrders.forEach((sl: any) => {
      const slPrice = Number(sl.stop_trigger_price);
      if (slPrice && chart.scales.y) {
        const y = chart.scales.y.getPixelForValue(slPrice);
        if (y < top || y > bottom) return;

        const isBuy = sl.side === "BUY";
        const themeColor = isBuy ? "#3b82f6" : "#ef4444";
        
        // Detection
        const isHoveredLine = mx != null && my != null && Math.abs(my - y) < 8 && mx >= left && mx <= right;
        
        // Tiered proximity detection (0–1% = warning zone)
        const distRatio = currentPrice ? Math.abs(currentPrice - slPrice) / currentPrice : 1;
        const isClose    = currentPrice && distRatio < 0.01;  // within 1%
        const isModerate = currentPrice && distRatio < 0.005; // within 0.5%
        const isCritical = currentPrice && distRatio < 0.002; // within 0.2% — imminent!
        
        // Speed scales with urgency: critical = very fast, moderate = medium, far = slow
        const blinkSpeed = isCritical ? 45 : isModerate ? 65 :   100;
        const timeFactor = Date.now() / blinkSpeed;
        
        const isActive = !!(isClose || isHoveredLine);
        // Intensity also scales: critical is most vivid
        const intensityBase = isCritical ? 0.45 : isModerate ? 0.35 : 0.25;
        const intensityRange = isCritical ? 0.55 : isModerate ? 0.50 : 0.40;
        const pulse = isActive
          ? intensityBase + (Math.exp(Math.sin(timeFactor)) / Math.E) * intensityRange
          : 1;
        const glowMax = isCritical ? 16 : isModerate ? 12 : 8;
        const glowSize = isActive ? (Math.exp(Math.sin(timeFactor)) / Math.E) * glowMax : 0;

        ctx.save();
        
        // 1. PROXIMITY SHIELD BAND (scales with urgency)
        if (isClose && currentPrice) {
          const bandHeight = isCritical ? 32 : isModerate ? 24 : 16;
          const bandOpacity = isCritical ? pulse * 0.22 : isModerate ? pulse * 0.15 : pulse * 0.08;
          const auraGradient = ctx.createLinearGradient(0, y - bandHeight/2, 0, y + bandHeight/2);
          auraGradient.addColorStop(0, "rgba(255, 255, 255, 0)");
          auraGradient.addColorStop(0.5, isBuy ? `rgba(59, 130, 246, ${bandOpacity})` : `rgba(239, 68, 68, ${bandOpacity})`);
          auraGradient.addColorStop(1, "rgba(255, 255, 255, 0)");
          ctx.fillStyle = auraGradient;
          ctx.fillRect(left, y - bandHeight/2, guideRight - left, bandHeight);
        }

        if (isHoveredLine) {
          // --- SOLID ON HOVER ---
          ctx.strokeStyle = themeColor;
          ctx.globalAlpha = pulse;
          ctx.shadowBlur = glowSize;
          ctx.shadowColor = themeColor;
          ctx.lineWidth = 2.5; 
          ctx.setLineDash([]); 
          ctx.beginPath();
          ctx.moveTo(left, y);
          ctx.lineTo(guideRight, y);
          ctx.stroke();
        } else if (isClose) {
          // --- CONNECTING BEAM ---
          const cp = meta.data[(ds as any[]).length - 1];
          if (cp) {
            ctx.save();
            ctx.setLineDash([3, 4]);
            ctx.strokeStyle = themeColor;
            ctx.globalAlpha = pulse * 0.75;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(cp.x, cp.y);
            ctx.lineTo(cp.x, y);
            ctx.stroke();
            
            const distPct = (distRatio * 100).toFixed(2);
            ctx.font = `${isCritical ? "bold" : "600"} 9px 'Inter', sans-serif`;
            ctx.fillStyle = themeColor;
            ctx.globalAlpha = pulse;
            ctx.textAlign = "right";
            ctx.fillText(`${distPct}% away`, cp.x - 5, (cp.y + y) / 2 + 0.5);
            ctx.restore();
          }

          // --- PULSING DOTTED WHEN CLOSE ---
          ctx.strokeStyle = themeColor;
          ctx.globalAlpha = pulse;
          ctx.shadowBlur = glowSize;
          ctx.shadowColor = themeColor;
          ctx.lineWidth = isCritical ? 2.5 : isModerate ? 2 : 1.5;
          ctx.setLineDash([4, 4]); 
          ctx.beginPath();
          ctx.moveTo(left, y);
          ctx.lineTo(guideRight, y);
          ctx.stroke();

          // --- CRITICAL "ALERT" TAG ---
          if (isCritical) {
            const alertText = "⚠ NEAR SL";
            ctx.save();
            ctx.font = "bold 9px 'Inter', sans-serif";
            const atw = ctx.measureText(alertText).width;
            const aw = atw + 12, ah = 16;
            const ax = left + 6, ay = y - ah - 4;
            ctx.globalAlpha = pulse;
            ctx.beginPath();
            if (ctx.roundRect) ctx.roundRect(ax, ay, aw, ah, 3);
            else ctx.rect(ax, ay, aw, ah);
            ctx.fillStyle = themeColor;
            ctx.fill();
            ctx.fillStyle = "#ffffff";
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillText(alertText, ax + aw / 2, ay + ah / 2);
            ctx.restore();
          }

        } else {
          // --- CLEAN HIGH-FREQ DOTTED (NORMAL) ---
          ctx.strokeStyle = isBuy ? "rgba(59, 130, 246, 0.35)" : "rgba(239, 68, 68, 0.35)";
          ctx.setLineDash([4, 4]);
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(left, y);
          ctx.lineTo(guideRight, y);
          ctx.stroke();
        }
        ctx.restore();

        // 2. FLOATING HOVER TOOLTIP
        if (isHoveredLine && mx != null) {
          const labelText = `SL: ${sl.quantity} • ₹${slPrice.toFixed(2)}`;
          ctx.save();
          ctx.font = "600 11px 'Inter', sans-serif";
          const tw = ctx.measureText(labelText).width;
          
          const pw = tw + 16;
          const ph = 20;
          let px = mx - pw / 2;
          if (px < left + 4) px = left + 4;
          if (px + pw > right - 4) px = right - pw - 4;
          const py = y - ph - 10;

          ctx.shadowBlur = 10;
          ctx.shadowColor = "rgba(0,0,0,0.2)";

          ctx.beginPath();
          if (ctx.roundRect) ctx.roundRect(px, py, pw, ph, 4);
          else ctx.rect(px, py, pw, ph);
          ctx.fillStyle = themeColor;
          ctx.fill();

          ctx.fillStyle = "#ffffff";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(labelText, px + pw / 2, py + ph / 2 + 0.5);
          ctx.restore();
        }
      }
    });

    /* =====================
       CURRENT PRICE DOT
    ===================== */
    if (currentIndex !== null && hoverIndex === null) {
      const p = meta.data[currentIndex];
      if (p) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, 5.5, 0, Math.PI * 2);
        ctx.fillStyle = "#00b386";
        ctx.fill();
      }
    }

    /* =====================
       HOVER LINE + LABEL
    ===================== */
    if (hoverIndex !== null) {
      const p = meta.data[hoverIndex];
      const point = chart.data.datasets[0].data[hoverIndex] as any;
      if (!p || !point) return;

      /* --- THIN BLACK VERTICAL CURSOR --- */
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(p.x, top);
      ctx.lineTo(p.x, bottom);
      ctx.strokeStyle = "rgba(0, 0, 0, 0.3)";
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();

      /* --- HOVER GLOW DOT --- */
      ctx.save();
      // Outer halo
      ctx.beginPath();
      ctx.arc(p.x, p.y, 8, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(0, 179, 134, 0.15)";
      ctx.fill();
      // Inner dot
      ctx.beginPath();
      ctx.arc(p.x, p.y, 5, 0, Math.PI * 2);
      ctx.fillStyle = "#00b386";
      ctx.shadowBlur = 10;
      ctx.shadowColor = "#00b386";
      ctx.fill();
      ctx.restore();

      /* label text */
      const priceText = `₹${Number(point.y).toFixed(2)}`;
      const timeframe =
  chart.options.plugins?.growwPluginV9?.timeframe ?? "1D";

let dateText: string;

if (chart.options.plugins?.growwPluginV9?.liveBars) {
  dateText = new Date(point.x).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata", day: "2-digit", month: "short",
    hour: "2-digit", minute: "2-digit"
  });
} else if (timeframe === "1D") {
  dateText = new Date(point.x).toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Kolkata"
  });
} else if (["1W", "1M"].includes(timeframe)) {
  dateText = new Date(point.x).toLocaleDateString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    day: "2-digit",
    month: "short",
    timeZone: "Asia/Kolkata"
  });
} else {
  dateText = new Date(point.x).toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "Asia/Kolkata"
  });
}


      const yText = top +14;

      ctx.font = "600 14px Inter, system-ui, sans-serif";
      const pw = ctx.measureText(priceText).width;

      ctx.font = "12px Inter, system-ui, sans-serif";
      const dw = ctx.measureText(dateText).width;

      const labelWidth = pw + dw + 6;

      /* CLAMP X INSIDE CHART */
      let startX = p.x - labelWidth / 2;
      const minX = left + 6;
      const maxX = right - labelWidth - 6;

      if (startX < minX) startX = minX;
      if (startX > maxX) startX = maxX;

      /* optional background pill */
      ctx.fillStyle = palette.panel;
      ctx.fillRect(startX - 6, yText - 14, labelWidth + 12, 20);

      /* price */
      ctx.font = "600 14px Inter, system-ui, sans-serif";
      ctx.fillStyle = palette.ink;
      ctx.fillText(priceText, startX, yText);

      /* date */
      ctx.font = "12px Inter, system-ui, sans-serif";
      ctx.fillStyle = palette.muted;
      ctx.fillText(dateText, startX + pw + 6, yText);

      /* indicator values at hover point */
      if (chart.data.datasets.length > 1) {
        let curX = startX + labelWidth + 14;
        for (let i = 1; i < chart.data.datasets.length; i++) {
          const ds = chart.data.datasets[i];
          if (!ds || !ds.data) continue;
          const dsData = ds.data as { x: number; y: number }[];
          const matchPt = dsData.find(pt => pt && Number(pt.x) === Number(point.x))
            ?? dsData.find(pt => pt && Math.abs(Number(pt.x) - Number(point.x)) <= 60000);
          if (matchPt && matchPt.y != null && !isNaN(matchPt.y)) {
            const indLabel = ds.label || `Ind ${i}`;
            const isOsc = indLabel.includes("RSI") || indLabel.includes("Threshold") || indLabel.includes("Score");
            const valFormatted = isOsc ? Number(matchPt.y).toFixed(1) : `₹${Number(matchPt.y).toFixed(2)}`;
            const textToDraw = `${indLabel}: ${valFormatted}`;
            ctx.font = "600 11px Inter, system-ui, sans-serif";
            const tw = ctx.measureText(textToDraw).width;
            if (curX + tw + 12 < right - 6) {
              ctx.save();
              ctx.fillStyle = palette.panel;
              ctx.shadowColor = "rgba(0,0,0,0.06)";
              ctx.shadowBlur = 4;
              if (ctx.roundRect) ctx.roundRect(curX - 4, yText - 14, tw + 8, 20, 4);
              else ctx.fillRect(curX - 4, yText - 14, tw + 8, 20);
              ctx.fill();
              ctx.fillStyle = ds.borderColor || palette.muted;
              ctx.fillText(textToDraw, curX, yText);
              ctx.restore();
              curX += tw + 14;
            }
          }
        }
      }
    }
    /* =====================
   TRADE VERTICAL LINES
===================== */
/* =====================
   TRADE MARKERS ON PRICE
===================== */
const trades =
  chart.options.plugins?.growwPluginV9?.trades ?? [];

const xScale = chart.scales.x;
const yScale = chart.scales.y;

const dataPoints = chart.data.datasets[0]?.data as {
  x: number;
  y: number;
}[];

if (!Array.isArray(dataPoints) || !dataPoints.length) return;

  // Draw trades that fall within the chart area
  trades.forEach((trade: any) => {
    const tradeTime = trade.x;
    const tradePrice = trade.y;

    if (!Number.isFinite(tradeTime) || !Number.isFinite(tradePrice)) return;

    const x = xScale.getPixelForValue(tradeTime);
    const y = yScale.getPixelForValue(tradePrice);

    if (!Number.isFinite(x) || !Number.isFinite(y)) return;

    // Determine marker type and colors
    const isBuy = trade.side === "BUY";
    const isPartial = trade.side === "PARTIAL"; 
    let color = isBuy ? "#10b981" : "#ef4444";
    let text = isBuy ? "B" : "S";
    if (isPartial) { color = "#f59e0b"; text = "P"; }

    const activeTradeIndex = chart.options.plugins?.growwPluginV9?.activeTradeIndex;
    const previousActiveTradeIndex = chart.options.plugins?.growwPluginV9?.previousActiveTradeIndex;
    
    // Conflict resolution: If activeTradeIndex (from buttons) changed, clear the mouse hover lock
    if (activeTradeIndex !== previousActiveTradeIndex) {
        chart.options.plugins.growwPluginV9.mouseHoveredTradeIndex = null;
        chart.options.plugins.growwPluginV9.previousActiveTradeIndex = activeTradeIndex;
    }

    const mouseHoveredTradeIndex = chart.options.plugins?.growwPluginV9?.mouseHoveredTradeIndex;
    
    let isHovered = false;
    if (mouseHoveredTradeIndex !== undefined && mouseHoveredTradeIndex !== null) {
      if (mouseHoveredTradeIndex === trade.originalIndex) isHovered = true;
    } else if (activeTradeIndex !== undefined && activeTradeIndex === trade.originalIndex) {
      isHovered = true;
    }

    if (isHovered) {
      // Box Dimensions
      const boxWidth = 90; // Fixed width for simple tooltip
      const boxHeight = 44; // Height for price and time only
      const yOffset = isBuy ? 20 : -(boxHeight + 20); // Buy below point, Sell/Partial above point
      
      const boxX = x - boxWidth / 2;
      const boxY = y + yOffset;

      // Stem (connecting line)
      ctx.save();
      ctx.beginPath();
      ctx.setLineDash([2, 3]);
      ctx.strokeStyle = color;
      ctx.moveTo(x, y);
      ctx.lineTo(x, isBuy ? boxY : boxY + boxHeight);
      ctx.stroke();
      ctx.restore();
      
      // Box Shadow and Background
      ctx.save();
      ctx.shadowColor = "rgba(0,0,0,0.08)";
      ctx.shadowBlur = 8;
      ctx.shadowOffsetY = 2;
      ctx.fillStyle = palette.panel;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(boxX, boxY, boxWidth, boxHeight, 6);
      else ctx.rect(boxX, boxY, boxWidth, boxHeight);
      ctx.fill();
      ctx.restore();

      // Box Border
      ctx.save();
      ctx.strokeStyle = palette.line;
      ctx.lineWidth = 1;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(boxX, boxY, boxWidth, boxHeight, 6);
      else ctx.rect(boxX, boxY, boxWidth, boxHeight);
      ctx.stroke();
      ctx.restore();

      // Icon square inside box
      const iconSize = 16;
      const padding = 8;
      const iconX = boxX + padding;
      const iconY = boxY + padding;
      
      ctx.save();
      ctx.fillStyle = color + "1a"; // 10% opacity background
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(iconX, iconY, iconSize, iconSize, 4);
      else ctx.rect(iconX, iconY, iconSize, iconSize);
      ctx.fill();
      ctx.stroke();
      
      // Icon Text (B / S / P)
      ctx.fillStyle = color;
      ctx.font = "bold 10px Inter, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(text, iconX + iconSize / 2, iconY + iconSize / 2 + 1);

      // Price Text
      ctx.fillStyle = palette.ink;
      ctx.font = "bold 12px Inter, sans-serif";
      ctx.textAlign = "left";
      ctx.fillText(`₹${(trade.fillPrice ?? tradePrice).toFixed(2)}`, iconX + iconSize + 6, iconY + iconSize / 2 + 1);

      // Time Text
      let timeStr = "";
      const tf = chart.options.plugins?.growwPluginV9?.timeframe ?? "1D";
      if (tf === "1D") {
        timeStr = new Date(tradeTime).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });
      } else {
        timeStr = new Date(tradeTime).toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: "Asia/Kolkata" });
      }
      ctx.fillStyle = palette.muted;
      ctx.font = "500 10px Inter, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(timeStr, boxX + boxWidth / 2, iconY + iconSize + 14);

      ctx.restore();
      
      // Update hovered trade state in parent
      const onHoverTrade = chart.options.plugins?.growwPluginV9?.onHoverTrade;
      if (onHoverTrade && chart.options.plugins.growwPluginV9.lastHovered !== trade) {
          chart.options.plugins.growwPluginV9.lastHovered = trade;
          setTimeout(() => onHoverTrade(trade), 0);
      }
    }

    // Dot on the chart line (always visible)
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, isHovered ? 6 : 4, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();
    ctx.restore();
  });


    ctx.restore();
  }
};


/* =========================
   REGISTER
========================= */
ChartJS.register(
  LinearScale,
  TimeScale,
  LineElement,
  PointElement,
  Tooltip,
    LineController,      // ✅ ADD THIS

  growwPlugin,
  ScatterController,
  zoomPlugin
);

/* =========================
   TYPES
========================= */
type LinePoint = {
  x: number; // timestamp
  y: number; // price
};

type IndicatorSeries = {
  key: string;
  label: string;
  color: string;
  width?: number;
  values: { x: string | number; y: number }[];
};

interface Props {
  liveBars?: boolean;
  lineData: LinePoint[];
  timeframe: string;
  referencePrice?: number | null;
  marketState: string;
  percent: string;
  trades: Trade[];
  pendingSL?: any[];
  indicatorSeries?: IndicatorSeries[];
  onHoverTrade?: (trade: any) => void;
  activeTrade?: any;
  onReplayProgress?: (pnl: number | null) => void;
}

/* =========================
   STOCK CHART INDIA
========================= */
export function GraphSkeleton() {
  return (
    <div
      className="chart-container"
      style={{
        height: "360px",
        width: "100%",
        position: "relative",
        backgroundColor: "var(--pb-surface, white)",
        borderBottom: "1px solid var(--pb-edge, #e5e7eb)",
        overflow: "hidden"
      }}
    >
      {/* Groww-style loading dots */}
      <div
        style={{
          position: "absolute",
          top: "50%",
          left: "50%",
          transform: "translate(-50%, -50%)",
          display: "flex",
          gap: "8px"
        }}
      >
        <span className="groww-dot" />
        <span className="groww-dot" />
        <span className="groww-dot" />
      </div>

      <style>
        {`
          .groww-dot {
            width: 8px;
            height: 8px;
            border-radius: 50%;
            background-color: #00b386;
            opacity: 0.3;
            animation: growwPulse 1.2s infinite ease-in-out;
          }

          .groww-dot:nth-child(2) {
            animation-delay: 0.15s;
          }

          .groww-dot:nth-child(3) {
            animation-delay: 0.3s;
          }

          @keyframes growwPulse {
            0% {
              transform: scale(0.8);
              opacity: 0.3;
            }
            50% {
              transform: scale(1.2);
              opacity: 1;
            }
            100% {
              transform: scale(0.8);
              opacity: 0.3;
            }
          }
        `}
      </style>
    </div>
  );
}






function formatIndicatorLabel(key: string, label?: string): string {
  const raw = label && label !== key ? label : key;
  const match = raw.match(/threshold[\s_]*(\d+(\.\d+)?)/i) || key.match(/threshold[\s_]*(\d+(\.\d+)?)/i);
  if (match) {
    return `Threshold (${match[1]})`;
  }
  return raw
    .replace(/^indicator_/i, '')
    .replace(/period(\d+)/i, '($1)')
    .replace(/_/g, ' ')
    .trim();
}

function formatIndicatorValue(key: string, val: number | null | undefined): string {
  if (val == null || isNaN(val)) return '—';
  const u = key.toUpperCase();
  if (u.includes('RSI') || u.includes('THRESHOLD') || u.includes('SCORE') || u.includes('PCT')) {
    return val.toFixed(1);
  }
  return `₹${val.toFixed(2)}`;
}

function OscillatorSubChart({
  liveBars = false,
  series,
  thresholds = [],
  minX,
  maxX
}: {
  liveBars?: boolean;
  series: IndicatorSeries;
  thresholds?: IndicatorSeries[];
  minX?: number;
  maxX?: number;
}) {
  const { theme } = useTheme();
  const seriesColor = series.color || (theme === "dark" ? "#83b2db" : "#8b5cf6");
  const isRsi = series.key.toLowerCase().includes("rsi") || series.label.toLowerCase().includes("rsi");
  
  const parsedData = (series.values || [])
    .map(pt => ({
      x: typeof pt.x === 'number' ? pt.x : new Date(pt.x).getTime(),
      y: Number(pt.y)
    }))
    .filter(pt => !isNaN(pt.x) && !isNaN(pt.y));

  const currentVal = parsedData.length ? parsedData[parsedData.length - 1].y : null;

  // Find threshold values (e.g. from thresholds array or default 70 / 30 for RSI)
  const threshVals = thresholds
    .map(t => {
      const match = t.key.match(/\d+(\.\d+)?/);
      return match ? parseFloat(match[0]) : null;
    })
    .filter((v): v is number => v !== null);

  const upperThresh = threshVals.find(v => v >= 50) ?? (isRsi && !liveBars ? 70 : undefined);
  const lowerThresh = threshVals.find(v => v < 50) ?? (isRsi && !liveBars ? 30 : undefined);

  let statusText = "";
  let statusColor = "#64748b";
  if (isRsi && currentVal != null) {
    if (upperThresh != null && currentVal >= upperThresh) {
      statusText = "Overbought";
      statusColor = "#ef4444";
    } else if (lowerThresh != null && currentVal <= lowerThresh) {
      statusText = "Oversold";
      statusColor = "#10b981";
    } else {
      statusText = "Neutral";
      statusColor = "#64748b";
    }
  }

  const datasets: any[] = [
    {
      label: series.label,
      data: parsedData,
      borderColor: seriesColor,
      borderWidth: 2,
      pointRadius: 0,
      tension: 0.08,
      parsing: false as const
    }
  ];

  if (parsedData.length > 1 && thresholds.length > 0) {
    thresholds.forEach(t => {
      const match = t.key.match(/\d+(\.\d+)?/);
      const val = match ? parseFloat(match[0]) : (t.values && t.values.length ? Number(t.values[0].y) : null);
      if (val != null && !isNaN(val)) {
        const isUpper = val >= 50;
        const startX = minX !== undefined ? minX : (parsedData.length ? parsedData[0].x : 0);
        const endX = maxX !== undefined ? maxX : (parsedData.length ? parsedData[parsedData.length - 1].x : 0);
        
        const threshData = [{ x: startX, y: val }, { x: endX, y: val }];
        
        datasets.push({
          label: formatIndicatorLabel(t.key, t.label),
          data: threshData,
          borderColor: t.color || (isUpper ? "rgba(239, 68, 68, 0.65)" : "rgba(16, 185, 129, 0.65)"),
          borderWidth: 1.3,
          borderDash: [5, 4],
          pointRadius: 0,
          parsing: false as const,
          fill: false
        });
      }
    });
  }

  return (
    <div
      style={{
        height: "135px",
        marginTop: "8px",
        background: "var(--pb-surface, #ffffff)",
        border: "1px solid var(--pb-line, #e2e8f0)",
        borderRadius: "8px",
        position: "relative",
        padding: "8px 12px",
        boxShadow: "0 1px 3px rgba(0,0,0,0.03)",
        display: "flex",
        flexDirection: "column"
      }}
    >
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          fontSize: "11px",
          fontWeight: 600,
          marginBottom: "4px"
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <span style={{ color: seriesColor, display: "inline-flex", alignItems: "center", gap: "5px" }}>
            <span style={{ width: "8px", height: "8px", borderRadius: "50%", background: seriesColor, display: "inline-block" }} />
            {series.label}: {currentVal != null ? currentVal.toFixed(2) : "—"}
          </span>
          {statusText && (
            <span
              style={{
                fontSize: "10px",
                padding: "1px 6px",
                borderRadius: "4px",
                background: `${statusColor}15`,
                color: statusColor,
                fontWeight: 600
              }}
            >
              {statusText}
            </span>
          )}
        </div>
        {isRsi && (upperThresh != null || lowerThresh != null) && (
          <span style={{ fontSize: "10px", color: "var(--pb-muted, #94a3b8)", fontWeight: 500 }}>
            {[upperThresh != null && "OB " + upperThresh, lowerThresh != null && "OS " + lowerThresh].filter(Boolean).join(" | ")}
          </span>
        )}
      </div>

      <div style={{ flex: 1, minHeight: 0, position: "relative", width: "100%" }}>
        <Chart
          type="line"
          data={{ datasets }}
          options={{
            animation: false,
            maintainAspectRatio: false,
            plugins: {
              legend: { display: false },
              tooltip: { enabled: false }
            },
            scales: {
              x: {
                type: "timeseries",
                display: false,
                min: minX,
                max: maxX
              },
              y: {
                type: "linear",
                display: true,
                position: "right",
                min: isRsi ? 0 : undefined,
                max: isRsi ? 100 : undefined,
                grid: {
                  color: "rgba(0, 0, 0, 0.04)"
                },
                ticks: {
                  color: "#94a3b8",
                  font: { size: 9 },
                  stepSize: 25,
                  maxTicksLimit: 5
                }
              }
            }
          }}
        />
      </div>
    </div>
  );
}

export function AlgoBacktestChart({
  liveBars = false,
  lineData,
  timeframe,
  marketState,
  referencePrice,
  percent,
  trades,
  pendingSL,
  indicatorSeries = [],
  onHoverTrade,
  activeTrade,
  onReplayProgress
}: Props) {
  const { theme } = useTheme();
  if (!lineData.length) return null;

  const [visibleIndicators, setVisibleIndicators] = useState<Record<string, boolean>>({});
  const [hoveredIndicatorKey, setHoveredIndicatorKey] = useState<string | null>(null);
  const [backtestLayout, setOscillatorViewMode] = useState<"overlay" | "subchart">(() => {
    try {
      const saved = window.localStorage.getItem("paperbull-chart-layout");
      return saved === "subchart" ? saved : "overlay";
    } catch {
      return "overlay";
    }
  });
  const oscillatorViewMode = liveBars ? "overlay" : backtestLayout;
  const chooseLayout = (mode: "overlay" | "subchart") => {
    setOscillatorViewMode(mode);
    try { window.localStorage.setItem("paperbull-chart-layout", mode); } catch { /* private browsing */ }
  };
  const [customThresholds, setCustomThresholds] = useState<number[]>([]);
  const [showAddThresholdPopover, setShowAddThresholdPopover] = useState(false);
  const [customThresholdInput, setCustomThresholdInput] = useState("");
  const [isMaximized, setIsMaximized] = useState(false);
  const [showIndicatorDropdown, setShowIndicatorDropdown] = useState(false);

  // --- REPLAY FEATURE STATE ---
  const [isReplaying, setIsReplaying] = useState(false);
  const [replaySpeed, setReplaySpeed] = useState(200);
  const [replayIndex, setReplayIndex] = useState(lineData.length);

  useEffect(() => {
    if (!isReplaying) {
      setReplayIndex(prev => (prev === lineData.length ? prev : lineData.length));
    }
  }, [lineData.length, isReplaying]);

  useEffect(() => {
    let interval: NodeJS.Timeout;
    if (isReplaying && replayIndex < lineData.length) {
      interval = setInterval(() => {
        setReplayIndex(prev => {
          if (prev + 1 >= lineData.length) {
             setIsReplaying(false);
             return lineData.length;
          }
          return prev + 1;
        });
      }, replaySpeed);
    } else if (replayIndex >= lineData.length) {
      setIsReplaying(false);
    }
    return () => clearInterval(interval);
  }, [isReplaying, replayIndex, replaySpeed, lineData.length]);

  const replayActive = !liveBars && (isReplaying || replayIndex < lineData.length);
  const slicedLineData = replayActive ? lineData.slice(0, replayIndex) : lineData;
  const currentReplayTime = slicedLineData[slicedLineData.length - 1]?.x || Infinity;

  useEffect(() => {
    if (!onReplayProgress) return;
    if (!isReplaying && replayIndex >= lineData.length - 1) {
       onReplayProgress(null);
       return;
    }

    let pnl = 0;
    let shares = 0;
    let avgPrice = 0;

    trades.forEach(t => {
      const ts = typeof t.createdAtIST === 'number' ? t.createdAtIST : new Date(t.createdAtIST).getTime();
      if (ts <= currentReplayTime) {
        if (t.side === 'BUY') {
           shares += t.quantity;
           avgPrice = Number(t.pricePerShare) || 0; 
        } else if (t.side === 'SELL' || t.side === 'STOP_LOSS') {
           pnl += t.pnl || 0;
           shares = 0;
        }
      }
    });

    const currentPrice = slicedLineData[slicedLineData.length - 1]?.y;
    if (shares > 0 && currentPrice != null && !isNaN(currentPrice)) {
       pnl += (currentPrice - avgPrice) * shares;
    }

    onReplayProgress(pnl);

  }, [currentReplayTime, isReplaying, replayIndex, onReplayProgress]);
  // ----------------------------

  // Helper: test if an indicator is a non-price oscillator like RSI or MACD
  const isOscillator = (key: string) => {
    const k = key.toLowerCase();
    return (liveBars && k.includes("obi")) || k.includes("rsi") || k.includes("macd") || k.includes("atr") || k.includes("stoch");
  };

  const hasOscillators = indicatorSeries.some(s => isOscillator(s.key));

  const indicatorColor = theme === "dark" ? "#83b2db" : "#6366f1";
  const oscillatorColor = theme === "dark" ? "#83b2db" : "#8b5cf6";

  // Merge indicatorSeries with any user-selected threshold values
  const allIndicatorSeries = useMemo(() => {
    const list = [...indicatorSeries];
    const existingVals = new Set<number>();

    list.forEach(s => {
      const k = s.key.toLowerCase();
      if (k.startsWith("threshold")) {
        const m = k.match(/\d+(\.\d+)?/);
        if (m) existingVals.add(parseFloat(m[0]));
      }
    });

    customThresholds.forEach(val => {
      if (!existingVals.has(val)) {
        const isUpper = val >= 50;
        list.push({
          key: `Threshold_${val}`,
          label: `Threshold (${val})`,
          color: isUpper ? "#ef4444" : "#10b981",
          width: 1.5,
          values: lineData.map(pt => ({
            x: pt.x,
            y: val
          }))
        });
        existingVals.add(val);
      }
    });

    return list;
  }, [indicatorSeries, customThresholds, lineData]);

  // Toolbar indicators: show all indicators including threshold values so user can select any of them!
  const toolbarIndicators = useMemo(() => {
    return allIndicatorSeries;
  }, [allIndicatorSeries]);

  // Initialize all indicators to visible by default when allIndicatorSeries changes
  useEffect(() => {
    if (allIndicatorSeries && allIndicatorSeries.length > 0) {
      setVisibleIndicators(prev => {
        const next = { ...prev };
        let changed = false;
        allIndicatorSeries.forEach(ind => {
          if (next[ind.key] === undefined) {
            next[ind.key] = true;
            changed = true;
          }
        });
        return changed ? next : prev;
      });
    }
  }, [allIndicatorSeries]);

  const toggleIndicator = (key: string) => {
    setVisibleIndicators(prev => ({
      ...prev,
      [key]: prev[key] === false ? true : false
    }));
  };

  const handleSelectThreshold = (val: number) => {
    if (isNaN(val) || val < 0 || val > 100) return;
    setCustomThresholds(prev => prev.includes(val) ? prev : [...prev, val]);
    setVisibleIndicators(prev => ({
      ...prev,
      [`Threshold_${val}`]: true
    }));
    setShowAddThresholdPopover(false);
    setCustomThresholdInput("");
  };

  const handleRemoveCustomThreshold = (e: React.MouseEvent, key: string, val: number) => {
    e.stopPropagation();
    setCustomThresholds(prev => prev.filter(v => v !== val));
    setVisibleIndicators(prev => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const showAllIndicators = () => {
    const next: Record<string, boolean> = {};
    toolbarIndicators.forEach(ind => { next[ind.key] = true; });
    setVisibleIndicators(next);
  };

  const hideAllIndicators = () => {
    const next: Record<string, boolean> = {};
    toolbarIndicators.forEach(ind => { next[ind.key] = false; });
    setVisibleIndicators(next);
  };

  const activeIndicatorSeries = useMemo(() => {
    return allIndicatorSeries.filter(ind => visibleIndicators[ind.key] !== false);
  }, [allIndicatorSeries, visibleIndicators]);

  // Active price overlays (e.g. SMA, EMA, VWAP) for main price chart
  const activePriceOverlays = useMemo(() => {
    return activeIndicatorSeries.filter(s => {
      const k = s.key.toLowerCase();
      if (isOscillator(k)) return false;
      if (liveBars && k.startsWith("threshold_") && k.endsWith("_price")) return true;
      if (k.startsWith("threshold")) {
        const numMatch = k.match(/\d+(\.\d+)?/);
        const val = numMatch ? parseFloat(numMatch[0]) : null;
        if (val != null && val <= 100 && hasOscillators) return false;
      }
      return true;
    });
  }, [activeIndicatorSeries, hasOscillators, liveBars]);

  // Active oscillators (e.g. RSI, MACD)
  const activeOscillators = useMemo(() => {
    return activeIndicatorSeries.filter(s => !/^threshold_/i.test(s.key) && isOscillator(s.key));
  }, [activeIndicatorSeries]);

  // Active thresholds associated with oscillators (e.g. 75, 40)
  const activeOscillatorThresholds = useMemo(() => {
    return activeIndicatorSeries.filter(s => {
      const k = s.key.toLowerCase();
      if (k.startsWith("threshold")) {
        if (liveBars && k.endsWith("_price")) return false;
        if (liveBars && /_(macd|obi|rsi)$/.test(k)) return true;
        if (liveBars && !hasOscillators) return false;
        const numMatch = k.match(/\d+(\.\d+)?/);
        const val = numMatch ? parseFloat(numMatch[0]) : null;
        return val != null && val <= 100;
      }
      return false;
    });
  }, [activeIndicatorSeries, liveBars, hasOscillators]);

  const oscillatorAxis = (key: string) => {
    if (!liveBars) return "y1";
    const family = key.toLowerCase().match(/macd|obi|atr|rsi|stoch/)?.[0];
    return family && family !== "rsi" && family !== "stoch" ? "y" + family : "y1";
  };

  const activeCount = toolbarIndicators.filter(ind => visibleIndicators[ind.key] !== false).length;

  function getNseMarketWindowIST(anchorTs: number) {
    const d = new Date(anchorTs);

    return {
      marketOpen: new Date(Date.UTC(
        d.getUTCFullYear(),
        d.getUTCMonth(),
        d.getUTCDate(),
        3, 45, 0
      )).getTime(),
      marketClose: new Date(Date.UTC(
        d.getUTCFullYear(),
        d.getUTCMonth(),
        d.getUTCDate(),
        10, 0, 0
      )).getTime()
    };
  }

  const lastCandleTs = lineData.length ? lineData[lineData.length - 1].x : Date.now();
  const validTradeTimestamps = trades
    .map(t => typeof t.createdAtIST === 'number' ? t.createdAtIST : new Date(t.createdAtIST).getTime())
    .filter(t => !isNaN(t));
  const maxTradeTs = validTradeTimestamps.length ? Math.max(...validTradeTimestamps) : 0;
  const chartMax = Math.max(lastCandleTs, maxTradeTs);

  const windowIST = getNseMarketWindowIST(lastCandleTs);
  const marketOpen = windowIST.marketOpen;
  const marketClose = windowIST.marketClose;
  const finalMarketClose = liveBars ? marketClose : Math.max(marketClose, chartMax);
  const guideEnd = liveBars ? lastCandleTs : finalMarketClose;

  const tradePoints = trades
    .map((t, index) => {
      const ts = typeof t.createdAtIST === 'number' ? t.createdAtIST : new Date(t.createdAtIST).getTime();
      // A fill can differ from the candle's plotted close. Anchor the marker to
      // the price line; keep the fill price in the trade ledger and hover data.
      const nearestBar = lineData.reduce<LinePoint | null>((nearest, bar) =>
        !nearest || Math.abs(bar.x - ts) < Math.abs(nearest.x - ts) ? bar : nearest, null);
      const fillPrice = Number(t.pricePerShare) || 0;
      const markerPrice = nearestBar && fillPrice > 0 &&
        Math.abs(nearestBar.y - fillPrice) / fillPrice <= .01 ? nearestBar.y : fillPrice;
      return {
        x: nearestBar?.x ?? (isNaN(ts) ? Date.now() : ts),
        y: liveBars && nearestBar ? nearestBar.y : markerPrice,
        fillPrice,
        executedAt: ts,
        side: t.side,
        quantity: t.quantity || 1,
        pnl: t.pnl,
        reason: t.reason,
        originalIndex: index
      };
    })
    .filter(t => !isNaN(t.x) && !isNaN(t.y) && t.x <= currentReplayTime);

  currentIndex = lineData.length - 1;
  const is1D = !liveBars && timeframe === "1D";

  // Preserve the shape of the price line. Indicators and fills can be far from
  // the plotted price and must not stretch its axis.
  const allVisiblePrices: number[] = slicedLineData.map(d => d.y).filter(y => y != null && !isNaN(y));

  if (!allVisiblePrices.length) allVisiblePrices.push(100);

  const minPriceFinal = Math.min(...allVisiblePrices);
  const maxPriceFinal = Math.max(...allVisiblePrices);
  const pad = (maxPriceFinal - minPriceFinal) * 0.15 || minPriceFinal * 0.01 || 2;
  const isMarketOpen = marketState === "REGULAR" || marketState === "SIMULATION";
  
  // Instead of shrinking the array length, we nullify future values. 
  // This forces Chart.js to keep the X-axis completely rigid and full-width!
  const chartData = lineData.map((d, i) => {
    const isFuture = replayActive && i > replayIndex;
    return {
      x: d.x,
      y: isFuture || isNaN(d.x) || isNaN(d.y) ? null : d.y
    };
  });
  
  const lineColor = useMemo(() => {
    let pct = Number(percent);
    
    // Fallback to chart data if percent is 0 or undefined (e.g. simulation mode without company info)
    if ((isNaN(pct) || pct === 0) && chartData.length > 0) {
       const openPrice = chartData[0]?.y;
       let currentVal = chartData[chartData.length - 1]?.y;
       
       // Find the last non-null value if the chart extends into the future
       for (let i = chartData.length - 1; i >= 0; i--) {
         if (chartData[i].y != null) {
           currentVal = chartData[i].y;
           break;
         }
       }
       
       if (openPrice != null && currentVal != null && openPrice !== 0) {
          pct = ((currentVal - openPrice) / openPrice) * 100;
       }
    }

    const colors = theme === "dark" ? darkMarketColors : { gain: "#00b386", loss: "#f76767", flat: "#9ca3af" };
    return pct > 0 ? colors.gain : pct < 0 ? colors.loss : colors.flat;
  }, [percent, chartData, theme]);

  currentIndex = replayActive ? replayIndex : lineData.length - 1;

  // Build datasets for the main chart
  const datasets = [
    {
      label: "Stock Price",
      data: chartData,
      borderColor: lineColor,
      backgroundColor: (context: any) => {
        if (!lineColor) return "transparent";
        const chart = context.chart;
        const { ctx, chartArea } = chart;
        if (!chartArea) return null;
        const gradient = ctx.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
        gradient.addColorStop(0, lineColor + '40'); // 25% opacity
        gradient.addColorStop(1, lineColor + '00'); // 0% opacity
        return gradient;
      },
      fill: true,
      borderWidth: 3,
      pointRadius: liveBars ? (ctx: any) => ctx.raw?.x === lastCandleTs ? 4 : 0 : 0,
      pointBackgroundColor: lineColor,
      tension: 0,
      parsing: false as const,
      yAxisID: 'y'
    },
    ...(oscillatorViewMode === "overlay" ? activePriceOverlays : []).map(ind => {
      const isHovered = hoveredIndicatorKey === ind.key;
      const isAnyHovered = hoveredIndicatorKey !== null;

      let borderColor = ind.color || indicatorColor;
      let borderWidth = ind.width || 2;

      if (isHovered) {
        borderWidth = (ind.width || 2) + 1.5;
      } else if (isAnyHovered) {
        borderColor = borderColor + '30'; // Dim non-hovered indicators to 20% opacity
        borderWidth = 1;
      }

      return {
        id: ind.key,
        label: formatIndicatorLabel(ind.key, ind.label),
        data: ind.key.startsWith('Threshold')
          ? [ { x: marketOpen, y: Number((ind.values && ind.values.length) ? ind.values[0].y : ind.key.replace(/[^0-9.]/g, '')) }, { x: guideEnd, y: Number((ind.values && ind.values.length) ? ind.values[0].y : ind.key.replace(/[^0-9.]/g, '')) } ]
          : ind.values.map(v => ({ x: v.x, y: v.x <= currentReplayTime ? v.y : null })),
        borderColor,
        borderWidth,
        borderDash: ind.key.startsWith('Threshold') ? [5, 5] : [],
        fill: false,
        pointRadius: liveBars && !ind.key.startsWith("Threshold") ? (ctx: any) => ctx.raw?.x === lastCandleTs ? 4 : 0 : 0,
        pointBackgroundColor: borderColor,
        tension: 0,
        parsing: false as const,
        yAxisID: 'y'
      };
    }),
    // When in overlay mode, plot active oscillators (like RSI) as a line graph directly on the main chart
    ...(oscillatorViewMode === "overlay" ? activeOscillators.map(ind => {
      const isHovered = hoveredIndicatorKey === ind.key;
      const isAnyHovered = hoveredIndicatorKey !== null;

      let borderColor = ind.color || oscillatorColor;
      let borderWidth = ind.width || 2;

      if (isHovered) {
        borderWidth = (ind.width || 2) + 1.5;
      } else if (isAnyHovered) {
        borderColor = borderColor + '30';
        borderWidth = 1;
      }

      return {
        id: ind.key,
        label: formatIndicatorLabel(ind.key, ind.label),
        data: (ind.values || []).map(pt => {
          const px = typeof pt.x === 'number' ? pt.x : new Date(pt.x).getTime();
          return {
            x: px,
            y: px <= currentReplayTime ? Number(pt.y) : null
          };
        }),
        borderColor,
        borderWidth,
        borderDash: [],
        fill: false,
        pointRadius: liveBars ? (ctx: any) => ctx.raw?.x === lastCandleTs ? 4 : 0 : 0,
        pointBackgroundColor: borderColor,
        tension: 0,
        parsing: false as const,
        yAxisID: oscillatorAxis(ind.key)
      };
    }) : []),
    // When in overlay mode, plot active oscillator thresholds (like Threshold 75, Threshold 40, Threshold 70, etc.) on scale y1
    ...(oscillatorViewMode === "overlay" ? activeOscillatorThresholds.map(ind => {
      const isHovered = hoveredIndicatorKey === ind.key;
      const isAnyHovered = hoveredIndicatorKey !== null;

      const numMatch = ind.key.match(/-?\d+(\.\d+)?/);
      const val = numMatch ? parseFloat(numMatch[0]) : (ind.values && ind.values.length ? Number(ind.values[0].y) : 50);
      const isUpper = val >= 50;

      let borderColor = ind.color || (isUpper ? "#ef4444" : "#10b981");
      let borderWidth = isHovered ? 2.5 : 1.3;

      if (!isHovered && isAnyHovered) {
        borderColor = borderColor + '30';
        borderWidth = 1;
      }

      // Full width line for threshold
      const fullThreshData = [
        { x: marketOpen, y: val },
        { x: guideEnd, y: val }
      ];

      return {
        id: ind.key,
        label: formatIndicatorLabel(ind.key, ind.label),
        data: fullThreshData,
        borderColor,
        borderWidth,
        borderDash: [5, 4],
        fill: false,
        pointRadius: 0,
        tension: 0,
        parsing: false as const,
        yAxisID: oscillatorAxis(/_(macd|obi|rsi)$/i.test(ind.key) ? ind.key : activeOscillators[0]?.key || "")
      };
    }) : [])
  ];

  const chartContent = (
      <div
        className="chart-container"
        style={isMaximized ? {
          position: "fixed",
          top: "3vh", left: "3vw",
          height: "94vh", width: "94vw",
          zIndex: 999999,
          backgroundColor: "var(--pb-surface, white)",
          display: "flex",
          flexDirection: "column",
          padding: "20px",
          borderRadius: "16px",
          boxShadow: "0 25px 50px -12px rgba(0, 0, 0, 0.5)",
          overflowY: oscillatorViewMode === "subchart" ? "auto" : "hidden"
        } : {
          height: "100%",
          width: "100%",
          position: "relative",
          display: "flex",
          flexDirection: "column",
          overflowY: oscillatorViewMode === "subchart" ? "auto" : "hidden"
        }}
      >
      {/* Indicator Selection & Identification Bar */}
      {toolbarIndicators && toolbarIndicators.length > 0 && (
        <div
          className="algo-chart-indicator-bar"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: "8px",
            padding: "8px 12px",
            background: "var(--pb-surface, #ffffff)",
            border: "1px solid var(--pb-line, #e2e8f0)",
            borderRadius: "8px",
            marginBottom: "8px",
            fontSize: "12px",
            userSelect: "none",
            boxShadow: "0 1px 3px rgba(0,0,0,0.03)"
          }}
        >
          {/* Left: Section Header & Quick Selectors */}
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <div
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "6px",
                fontWeight: 700,
                color: "var(--pb-body, #334155)",
                fontSize: "11px",
                textTransform: "uppercase",
                letterSpacing: "0.05em"
              }}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" style={{ color: "var(--pb-positive, #4f46e5)" }}>
                <line x1="18" y1="20" x2="18" y2="10"></line>
                <line x1="12" y1="20" x2="12" y2="4"></line>
                <line x1="6" y1="20" x2="6" y2="14"></line>
              </svg>
              <span>Indicators</span>
              {!liveBars && <div role="group" aria-label="Indicator chart layout" style={{ display: "inline-flex", gap: 2, marginLeft: 8 }}>
                {(["overlay", "subchart"] as const).map(mode => (
                  <button key={mode} type="button" onClick={() => chooseLayout(mode)}
                    aria-pressed={oscillatorViewMode === mode}
                    style={{ border: "1px solid var(--pb-line, #e2e8f0)", borderRadius: 5,
                      background: oscillatorViewMode === mode ? "var(--pb-positive-bg, #e0e7ff)" : "transparent",
                      color: "var(--pb-body, #334155)", padding: "3px 7px", fontSize: 11, cursor: "pointer" }}>
                    {mode === "overlay" ? "Overlay" : "Separate"}
                  </button>
                ))}
              </div>}
              <span
                style={{
                  background: activeCount > 0 ? "var(--pb-positive-bg, #e0e7ff)" : "var(--pb-hover, #f1f5f9)",
                  color: activeCount > 0 ? "var(--pb-positive, #4338ca)" : "var(--pb-muted, #64748b)",
                  padding: "1px 6px",
                  borderRadius: "10px",
                  fontSize: "10px",
                  fontWeight: 600
                }}
              >
                {activeCount}/{toolbarIndicators.length}
              </span>
            </div>

            <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
              <div style={{ display: "inline-flex", background: "var(--pb-hover, #f1f5f9)", borderRadius: "5px", padding: "2px", border: "1px solid var(--pb-line, #e2e8f0)" }}>
              <button
                type="button"
                onClick={showAllIndicators}
                title="Show all indicators"
                style={{
                  border: "none",
                  background: activeCount === toolbarIndicators.length ? "var(--pb-surface, #ffffff)" : "transparent",
                  color: activeCount === toolbarIndicators.length ? "var(--pb-ink, #0f172a)" : "var(--pb-muted, #64748b)",
                  fontSize: "10px",
                  fontWeight: 600,
                  padding: "2px 8px",
                  borderRadius: "3px",
                  cursor: "pointer",
                  boxShadow: activeCount === toolbarIndicators.length ? "0 1px 2px rgba(0,0,0,0.06)" : "none",
                  transition: "all 0.15s ease"
                }}
              >
                All
              </button>
              <button
                type="button"
                onClick={hideAllIndicators}
                title="Hide all indicators for clean price view"
                style={{
                  border: "none",
                  background: activeCount === 0 ? "var(--pb-surface, #ffffff)" : "transparent",
                  color: activeCount === 0 ? "var(--pb-ink, #0f172a)" : "var(--pb-muted, #64748b)",
                  fontSize: "10px",
                  fontWeight: 600,
                  padding: "2px 8px",
                  borderRadius: "3px",
                  cursor: "pointer",
                  boxShadow: activeCount === 0 ? "0 1px 2px rgba(0,0,0,0.06)" : "none",
                  transition: "all 0.15s ease"
                }}
              >
                None
              </button>
            </div>

            {/* Threshold Selector: Allow user to select / add threshold values */}
            {hasOscillators && (
              <div style={{ position: "relative" }}>
                <button
                  type="button"
                  onClick={() => setShowAddThresholdPopover(v => !v)}
                  title="Add or select RSI threshold values (e.g. 70, 30, 80, 20)"
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "4px",
                    padding: "2px 8px",
                    borderRadius: "5px",
                    fontSize: "10px",
                    fontWeight: 600,
                    background: showAddThresholdPopover ? "var(--pb-positive-bg, #ede9fe)" : "var(--pb-soft, #f8fafc)",
                    border: "1px dashed var(--pb-positive, #8b5cf6)",
                    color: "var(--pb-positive, #7c3aed)",
                    cursor: "pointer",
                    transition: "all 0.15s ease"
                  }}
                >
                  <span style={{ fontSize: "11px", fontWeight: "bold" }}>+</span>
                  <span>Threshold</span>
                </button>

                {showAddThresholdPopover && (
                  <div
                    style={{
                      position: "absolute",
                      top: "calc(100% + 6px)",
                      left: 0,
                      zIndex: 100,
                      background: "var(--pb-surface, #ffffff)",
                      border: "1px solid var(--pb-line, #e2e8f0)",
                      borderRadius: "8px",
                      boxShadow: "0 10px 25px -5px rgba(0, 0, 0, 0.1), 0 8px 10px -6px rgba(0, 0, 0, 0.1)",
                      padding: "10px",
                      minWidth: "220px",
                      display: "flex",
                      flexDirection: "column",
                      gap: "8px"
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <span style={{ fontSize: "11px", fontWeight: 700, color: "var(--pb-body, #334155)" }}>
                        Select RSI Threshold
                      </span>
                      <button
                        type="button"
                        onClick={() => setShowAddThresholdPopover(false)}
                        style={{ border: "none", background: "transparent", color: "var(--pb-muted, #94a3b8)", cursor: "pointer", fontSize: "14px", padding: 0 }}
                      >
                        ×
                      </button>
                    </div>
                    
                    {/* Quick Preset Buttons */}
                    <div style={{ display: "flex", flexWrap: "wrap", gap: "4px" }}>
                      {[
                        { val: 70, label: "70 (OB)" },
                        { val: 30, label: "30 (OS)" },
                        { val: 80, label: "80" },
                        { val: 20, label: "20" },
                        { val: 50, label: "50" }
                      ].map(p => (
                        <button
                          key={p.val}
                          type="button"
                          onClick={() => handleSelectThreshold(p.val)}
                          style={{
                            padding: "3px 8px",
                            borderRadius: "4px",
                            fontSize: "10px",
                            fontWeight: 600,
                            border: p.val >= 50 ? "1px solid var(--pb-edge, #fecaca)" : "1px solid #a7f3d0",
                            background: p.val >= 50 ? "var(--pb-negative-bg, #fef2f2)" : "var(--pb-positive-bg, #ecfdf5)",
                            color: p.val >= 50 ? "var(--pb-negative, #dc2626)" : "var(--pb-positive, #059669)",
                            cursor: "pointer"
                          }}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>

                    {/* Custom Input */}
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const num = parseFloat(customThresholdInput);
                        if (!isNaN(num)) handleSelectThreshold(num);
                      }}
                      style={{ display: "flex", gap: "6px", marginTop: "2px" }}
                    >
                      <input
                        type="number"
                        min="0"
                        max="100"
                        step="1"
                        placeholder="Custom 0-100"
                        value={customThresholdInput}
                        onChange={(e) => setCustomThresholdInput(e.target.value)}
                        style={{
                          flex: 1,
                          padding: "3px 6px",
                          fontSize: "11px",
                          border: "1px solid var(--pb-edge, #cbd5e1)",
                          borderRadius: "4px",
                          outline: "none"
                        }}
                      />
                      <button
                        type="submit"
                        style={{
                          padding: "3px 8px",
                          background: "var(--pb-action, #7c3aed)",
                          color: "var(--pb-on-action, #ffffff)",
                          border: "none",
                          borderRadius: "4px",
                          fontSize: "10px",
                          fontWeight: 600,
                          cursor: "pointer"
                        }}
                      >
                        Add
                      </button>
                    </form>
                  </div>
                )}
              </div>
            )}
            
            {/* Maximize Button */}
            <button
              type="button"
              onClick={() => setIsMaximized(v => !v)}
              title={isMaximized ? "Minimize graph" : "Maximize graph"}
              style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                width: "28px",
                height: "28px",
                borderRadius: "6px",
                background: "var(--pb-hover, #f1f5f9)",
                border: "1px solid var(--pb-line, #e2e8f0)",
                color: "var(--pb-body, #475569)",
                cursor: "pointer",
                transition: "all 0.15s ease",
                marginLeft: "auto"
              }}
            >
              {isMaximized ? (
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3"></path>
                </svg>
              ) : (
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"></path>
                </svg>
              )}
            </button>
            </div>
          </div>

          {/* Right: Replay Controls & Individual indicator toggle dropdown */}
          <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
            {/* Replay Controls UI */}
            {marketState !== 'REGULAR' && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', background: 'var(--pb-soft, #0f172a)', padding: '4px 12px', borderRadius: '16px', border: '1px solid var(--pb-line, #1e293b)' }}>
                <button onClick={() => {
                  if (replayIndex >= lineData.length) setReplayIndex(0);
                  setIsReplaying(!isReplaying);
                }} style={{ background: 'var(--s-primary)', color: 'var(--pb-on-action, #fff)', border: 'none', borderRadius: '50%', width: '22px', height: '22px', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', fontSize: '10px' }}>
                  {isReplaying ? '⏸' : '▶️'}
                </button>
                <button onClick={() => {
                  setIsReplaying(false);
                  setReplayIndex(lineData.length);
                }} style={{ background: 'transparent', color: 'var(--pb-muted, #94a3b8)', border: 'none', cursor: 'pointer', fontSize: '12px' }}>
                  ⏹
                </button>
                <div style={{ width: '1px', height: '14px', background: 'var(--pb-edge, #334155)', margin: '0 4px' }} />
                <select value={replaySpeed} onChange={e => setReplaySpeed(Number(e.target.value))} style={{ background: 'transparent', color: '#fff', border: 'none', fontSize: '11px', outline: 'none', cursor: 'pointer' }}>
                  <option value={1000} style={{ background: 'var(--pb-soft, #0f172a)', color: '#fff' }}>1x</option>
                  <option value={500} style={{ background: 'var(--pb-soft, #0f172a)', color: '#fff' }}>2x</option>
                  <option value={200} style={{ background: 'var(--pb-soft, #0f172a)', color: '#fff' }}>5x</option>
                  <option value={50} style={{ background: 'var(--pb-soft, #0f172a)', color: '#fff' }}>Fast</option>
                  <option value={10} style={{ background: 'var(--pb-soft, #0f172a)', color: '#fff' }}>Max</option>
                </select>
                <div style={{ width: '1px', height: '14px', background: 'var(--pb-edge, #334155)', margin: '0 4px' }} />
                <div style={{ fontSize: '11px', color: 'var(--pb-muted, #94a3b8)', minWidth: '36px', textAlign: 'right' }}>
                  {Math.floor((replayIndex / lineData.length) * 100)}%
                </div>
              </div>
            )}

            <div style={{ position: "relative" }}>
            <button
              type="button"
              onClick={() => setShowIndicatorDropdown(v => !v)}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "6px",
                padding: "4px 10px",
                borderRadius: "6px",
                fontSize: "11px",
                fontWeight: 600,
                cursor: "pointer",
                background: showIndicatorDropdown ? "var(--pb-positive-bg, #e0e7ff)" : "var(--pb-soft, #f8fafc)",
                border: "1px solid var(--pb-edge, #cbd5e1)",
                color: "var(--pb-ink, #1e293b)",
                transition: "all 0.15s ease",
              }}
            >
              Select Indicators <span style={{ fontSize: "10px" }}>▼</span>
            </button>

            {showIndicatorDropdown && (
              <div
                style={{
                  position: "absolute",
                  top: "100%",
                  right: 0,
                  marginTop: "6px",
                  zIndex: 100,
                  background: "var(--pb-surface, #ffffff)",
                  border: "1px solid var(--pb-line, #e2e8f0)",
                  borderRadius: "8px",
                  boxShadow: "0 10px 25px -5px rgba(0, 0, 0, 0.1), 0 8px 10px -6px rgba(0, 0, 0, 0.1)",
                  padding: "8px",
                  minWidth: "200px",
                  display: "flex",
                  flexDirection: "column",
                  gap: "4px",
                  maxHeight: "300px",
                  overflowY: "auto"
                }}
              >
                {toolbarIndicators.map(ind => {
                  const isVisible = visibleIndicators[ind.key] !== false;
                  const isThreshold = ind.key.toLowerCase().startsWith("threshold");
                  const threshMatch = ind.key.match(/\d+(\.\d+)?/);
                  const threshNum = threshMatch ? parseFloat(threshMatch[0]) : null;
                  const isCustom = threshNum != null && customThresholds.includes(threshNum);

                  let color = ind.color;
                  if (!color) {
                    if (isThreshold && threshNum != null) {
                      color = threshNum >= 50 ? "#ef4444" : "#10b981";
                    } else {
                      color = indicatorColor;
                    }
                  }

                  const label = formatIndicatorLabel(ind.key, ind.label);

                  return (
                    <label
                      key={ind.key}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "8px",
                        padding: "6px 8px",
                        borderRadius: "4px",
                        cursor: "pointer",
                        fontSize: "11px",
                        fontWeight: 500,
                        color: "var(--pb-ink, #1e293b)",
                        transition: "background 0.1s",
                      }}
                      onMouseEnter={(e) => { e.currentTarget.style.background = "#f1f5f9"; setHoveredIndicatorKey(ind.key); }}
                      onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; setHoveredIndicatorKey(null); }}
                    >
                      <input
                        type="checkbox"
                        checked={isVisible}
                        onChange={() => toggleIndicator(ind.key)}
                        style={{ cursor: "pointer", accentColor: color }}
                      />
                      <span
                        style={{
                          display: "inline-block",
                          width: "8px",
                          height: "8px",
                          borderRadius: "50%",
                          background: color,
                          marginRight: "4px"
                        }}
                      />
                      <span style={{ flex: 1 }}>{label}</span>
                      {isCustom && (
                        <span
                          role="button"
                          onClick={(e) => { e.preventDefault(); handleRemoveCustomThreshold(e, ind.key, threshNum!); }}
                          title="Remove this threshold"
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            width: "14px",
                            height: "14px",
                            borderRadius: "50%",
                            fontSize: "12px",
                            color: "var(--pb-muted, #94a3b8)",
                            cursor: "pointer",
                          }}
                          onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.color = "#ef4444"; }}
                          onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.color = "#94a3b8"; }}
                        >
                          ×
                        </span>
                      )}
                    </label>
                  );
                })}
              </div>
            )}
            </div>
          </div>
        </div>
      )}


      {/* Main Stock Price Chart Area */}
      <div style={{ flex: 1, minHeight: oscillatorViewMode === "subchart" ? 220 : 0, position: "relative", width: "100%" }}>
        <div style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}>
          {chartData.length ? (
            <Chart
              key={`${timeframe}-${marketState}-${activePriceOverlays.length}-${oscillatorViewMode}-${activeOscillators.length}-${activeOscillatorThresholds.length}`}
              type="line"
              data={{ datasets }}
              options={{
                animation: false,
                layout: liveBars ? { padding: { right: 18, left: 6 } } : undefined,
                maintainAspectRatio: false,
                plugins: {
                  legend: { display: false },
                  tooltip: { enabled: false },
                  growwPluginV8: false,
                  growwPluginV9: {
                    timeframe,
                    liveBars,
                    referencePrice: referencePrice ?? 0,
                    trades: tradePoints,
                    pendingSL: pendingSL || [],
                    onHoverTrade: onHoverTrade,
                    activeTrade: activeTrade?.originalIndex
                  },
                  zoom: {
                    zoom: {
                      wheel: {
                        enabled: true,
                        speed: 0.1
                      },
                      pinch: {
                        enabled: true
                      },
                      mode: "x"
                    },
                    pan: {
                      enabled: true,
                      mode: "x"
                    }
                  }
                } as any,
                interaction: {
                  intersect: false,
                  mode: "index"
                },
                scales: {
                  x: liveBars ? {
                    type: "linear",
                    min: marketOpen,
                    max: marketClose,
                    afterBuildTicks: (axis: any) => {
                      const minutes = axis.chart.width < 500 ? [0, 135, 255, 375] : [0, 75, 135, 195, 255, 315, 375];
                      axis.ticks = minutes.map(m => ({ value: marketOpen + m * 60000 }));
                    },
                    grid: { display: false },
                    ticks: {
                      autoSkip: false, maxRotation: 0,
                      callback: (v: any) => new Date(Number(v) + 330 * 60000).toISOString().slice(11, 16)
                    }
                  } : is1D && isMarketOpen ? {
                    type: "linear",
                    display: false,
                    min: marketOpen,
                    max: finalMarketClose,
                    ticks: {
                      stepSize: 60 * 60 * 1000,
                      maxTicksLimit: 8
                    }
                  } : {
                    type: "timeseries",
                    display: false,
                    min: lineData.length ? lineData[0].x : undefined,
                    max: finalMarketClose > lastCandleTs ? finalMarketClose : (lineData.length ? lineData[lineData.length - 1].x : undefined),
                    time: {
                      unit: is1D ? "minute" : "day",
                      tooltipFormat: is1D ? "HH:mm" : "dd MMM"
                    }
                  },
                  y: {
                    display: false,
                    min: minPriceFinal - pad,
                    max: maxPriceFinal + pad
                  },
                  ...(liveBars ? {
                    ymacd: { display: false, suggestedMin: 0, suggestedMax: 0 },
                    yobi: { display: false, suggestedMin: 0, suggestedMax: 0 },
                    yatr: { display: false }
                  } : {}),
                  y1: {
                    type: "linear",
                    display: liveBars ? activeOscillators.some(s => /rsi|stoch/i.test(s.key))
                      : oscillatorViewMode === "overlay" && (activeOscillators.length > 0 || activeOscillatorThresholds.length > 0),
                    position: "right",
                    min: 0, max: 100,
                    grid: {
                      drawOnChartArea: false,
                      color: "rgba(0, 0, 0, 0.04)"
                    },
                    ticks: {
                      color: activeOscillators[0]?.color || oscillatorColor,
                      font: { size: 9, weight: "bold" },
                      stepSize: 25,
                      maxTicksLimit: 5,
                      callback: (v: any) => `${v}`
                    }
                  }
                }
              }}
            />
          ) : (
            <div className="chart-empty">No data available</div>
          )}
        </div>
      </div>

      {/* Active Oscillator Sub-Charts (when sub-panel mode is selected) */}
      {oscillatorViewMode === "subchart" && [...activePriceOverlays.filter(ind => !ind.key.toLowerCase().startsWith("threshold")), ...activeOscillators].map(osc => (
        <OscillatorSubChart
          key={osc.key}
          liveBars={liveBars}
          series={osc}
          thresholds={/rsi/i.test(osc.key) ? activeOscillatorThresholds : []}
          minX={marketOpen}
          maxX={finalMarketClose}
        />
      ))}
    </div>
  );

  return isMaximized ? createPortal(
    <>
      <div 
        style={{
          position: "fixed",
          top: 0, left: 0, right: 0, bottom: 0,
          backgroundColor: "rgba(15, 23, 42, 0.85)",
          zIndex: 999998,
          backdropFilter: "blur(4px)"
        }} 
        onClick={() => setIsMaximized(false)} 
      />
      {chartContent}
    </>,
    document.body
  ) : chartContent;
}
