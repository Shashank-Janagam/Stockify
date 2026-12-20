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
    ScatterController, // 👈 ADD THIS

);

import { Chart } from "react-chartjs-2";
import { chartPalette, darkMarketColors } from "./chartPalette";
import "chartjs-adapter-date-fns";
import { useTheme } from "../../context/ThemeContext";

type Trade = {
  side: "BUY" | "SELL";
  quantity: number;
  pricePerShare: number;
  createdAtIST: string;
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
  id: "growwPlugin",

  beforeDestroy(chart: any) {
    (chart as any)._liveSignalDestroyed = true;
    (chart as any)._liveSignalRafRunning = false;
    if ((chart as any)._liveSignalRaf) {
      cancelAnimationFrame((chart as any)._liveSignalRaf);
    }
  },

  beforeUnmount(chart: any) {
    (chart as any)._liveSignalDestroyed = true;
    (chart as any)._liveSignalRafRunning = false;
    if ((chart as any)._liveSignalRaf) {
      cancelAnimationFrame((chart as any)._liveSignalRaf);
    }
  },

  afterEvent(chart: any, args: any) {
    if (!chart.options.plugins?.growwPlugin || !chart.options.plugins.growwPlugin.timeframe) return;
    const event = args.event;

    // Save mouse position for horizontal/marker hover detection
    chart.options.plugins.growwPlugin.mx = event.x;
    chart.options.plugins.growwPlugin.my = event.y;

    if (event.type === "mousemove") {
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
      chart.options.plugins.growwPlugin.mx = null;
      chart.options.plugins.growwPlugin.my = null;
      chart.draw();
    }
  },

  afterDraw(chart: any) {
    if (!chart.options.plugins?.growwPlugin || !chart.options.plugins.growwPlugin.timeframe) return;
    const ctx = chart.ctx;
    const meta = chart.getDatasetMeta(0);
    if (!meta?.data?.length) return;
    const palette = chartPalette();

    ctx.save();

    const { left, right, top, bottom } = chart.chartArea;

    /* =====================
       BASELINE (PREVIOUS CLOSE)
    ===================== */
    const refPrice = chart.options.plugins?.growwPlugin?.referencePrice;
    if (refPrice != null && chart.scales.y) {
      const y = chart.scales.y.getPixelForValue(refPrice);
      ctx.save();
      ctx.setLineDash([8, 6]);
      ctx.beginPath();
      ctx.moveTo(left, y);
      ctx.lineTo(right, y);
      ctx.strokeStyle = "rgba(156, 163, 175, 0.45)"; // Soft grey
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.restore();
    }

    /* =====================
       STOPLOSS LINES
    ===================== */
    const mx = chart.options.plugins?.growwPlugin?.mx;
    const my = chart.options.plugins?.growwPlugin?.my;
    const slOrders = chart.options.plugins?.growwPlugin?.pendingSL ?? [];
    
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
          ctx.fillRect(left, y - bandHeight/2, right - left, bandHeight);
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
          ctx.lineTo(right, y);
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
          ctx.lineTo(right, y);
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
          ctx.lineTo(right, y);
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
       CURRENT PRICE — LIVE SIGNAL WAVE DOT
       Always remains fixed at the latest price point (currentIndex).
       Does NOT move with the mouse or disappear on hover!
    ===================== */
    if (currentIndex !== null) {
      const p = meta.data[currentIndex];
      if (p) {
        const timeframe = chart.options.plugins?.growwPlugin?.timeframe ?? "1D";
        const isLive = timeframe === "1D" || chart.options.plugins?.growwPlugin?.isMarketOpen === true;
        const color = chart.options.plugins?.growwPlugin?.dotColor ?? "#00b386";

        if (isLive) {
          // Continuously running animation loop — never cancelled by mouse hover
          if (!(chart as any)._liveSignalRafRunning && !(chart as any)._liveSignalDestroyed) {
            (chart as any)._liveSignalRafRunning = true;
            const loop = (ts: number) => {
              if ((chart as any)._liveSignalDestroyed || !(chart as any)._liveSignalRafRunning) return;
              (chart as any)._liveSignalT = ts;
              chart.draw();
              (chart as any)._liveSignalRaf = requestAnimationFrame(loop);
            };
            (chart as any)._liveSignalRaf = requestAnimationFrame(loop);
          }

          const nowSec = ((chart as any)._liveSignalT ?? performance.now()) / 1000;
          ctx.save();

          // Single recurring wave with filled area
          const cycleDuration = 1.8; // seconds per wave cycle
          const phase = (nowSec / cycleDuration) % 1; // 0.0 to 1.0
          const minR = 4.5;
          const maxR = 20;
          const currentR = minR + phase * (maxR - minR);

          // 1. Expanding filled area (fades out as it expands)
          const fillAlpha = (1 - phase) * 0.35;
          ctx.beginPath();
          ctx.arc(p.x, p.y, currentR, 0, Math.PI * 2);
          ctx.fillStyle = color;
          ctx.globalAlpha = Math.max(0, fillAlpha);
          ctx.fill();

          // 2. Wave boundary edge (subtle stroke)
          const strokeAlpha = (1 - phase) * 0.6;
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.2;
          ctx.globalAlpha = Math.max(0, strokeAlpha);
          ctx.stroke();

          // 3. Solid Core Dot
          ctx.beginPath();
          ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2);
          ctx.fillStyle = color;
          ctx.globalAlpha = 1;
          ctx.shadowBlur = 8;
          ctx.shadowColor = color;
          ctx.fill();

          ctx.restore();
        } else {
          // Static dot for non-live / historical timeframes (1W, 1M, 1Y, etc.)
          ctx.save();
          ctx.beginPath();
          ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2);
          ctx.fillStyle = color;
          ctx.fill();
          ctx.restore();
        }
      }
    }

    /* =====================
       HOVER LINE + LABEL (DOES NOT MOVE THE LIVE SIGNAL DOT)
    ===================== */
    if (hoverIndex !== null) {
      const p = meta.data[hoverIndex];
      const point = chart.data.datasets[0].data[hoverIndex] as any;
      if (!p || !point) return;

      /* --- THIN VERTICAL CURSOR LINE --- */
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(p.x, top);
      ctx.lineTo(p.x, bottom);
      ctx.strokeStyle = "rgba(107, 114, 128, 0.45)";
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.stroke();
      ctx.restore();

      /* --- SUBTLE HOVER CURSOR POINT (ONLY FOR HISTORICAL POINTS) --- */
      // If hovering over an earlier point, show a small clean cursor ring
      // so the user sees which candle they are inspecting,
      // while the LIVE SIGNAL DOT remains pulsing at the end of the line!
      if (hoverIndex !== currentIndex) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(p.x, p.y, 3.5, 0, Math.PI * 2);
        ctx.fillStyle = "#ffffff";
        ctx.strokeStyle = chart.options.plugins?.growwPlugin?.dotColor ?? "#00b386";
        ctx.lineWidth = 2;
        ctx.shadowBlur = 4;
        ctx.shadowColor = "rgba(0,0,0,0.2)";
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }

      /* label text */
      const priceText = `₹${Number(point.y).toFixed(2)}`;
      const timeframe =
  chart.options.plugins?.growwPlugin?.timeframe ?? "1D";

let dateText: string;

if (timeframe === "1D") {
  // Intraday — x is already IST-shifted as UTC, so read as UTC to avoid double +5:30
  dateText = new Date(point.x).toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC"
  });
} else if (["1W", "1M"].includes(timeframe)) {
  // Short range — same: x is IST-as-UTC, read as UTC
  dateText = new Date(point.x).toLocaleDateString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    day: "2-digit",
    month: "short",
    timeZone: "UTC"
  });
} else {
  // 1Y, 3Y, 5Y, ALL — same: x is IST-as-UTC, read as UTC
  dateText = new Date(point.x).toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "UTC"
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
    }
    /* =====================
   TRADE VERTICAL LINES
===================== */
/* =====================
   TRADE MARKERS ON PRICE
===================== */
const trades =
  chart.options.plugins?.growwPlugin?.trades ?? [];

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

    let x = xScale.getPixelForValue(tradeTime);
    const y = yScale.getPixelForValue(tradePrice);

    if (!Number.isFinite(x)) {
      // Fallback for timeseries scale where exact timestamp might not be plotted
      const closest = dataPoints.reduce((prev, curr) =>
        Math.abs(curr.x - tradeTime) < Math.abs(prev.x - tradeTime) ? curr : prev
      );
      x = xScale.getPixelForValue(closest.x);
    }

    if (!Number.isFinite(x) || !Number.isFinite(y)) return;

    // Determine marker type and colors
    const isBuy = (trade.side || "").toUpperCase() === "BUY";
    const isPartial = (trade.side || "").toUpperCase() === "PARTIAL"; 
    let color = isBuy ? "#10b981" : "#ef4444";
    if (isPartial) { color = "#f59e0b"; }

    // Only render markers within visible chart area
    if (x < left - 6 || x > right + 6) return;

    const mx = chart.options.plugins?.growwPlugin?.mx;
    const my = chart.options.plugins?.growwPlugin?.my;
    const isHovered = mx != null && my != null && Math.abs(mx - x) < 18 && 
      (isBuy ? (my >= y - 6 && my <= y + 22) : (my >= y - 22 && my <= y + 6));

    if (isHovered) {
      // Tooltip Card Dimensions
      const boxWidth = 92;
      const boxHeight = 46;
      const yOffset = isBuy ? 22 : -68; // Buy below point, Sell/Partial above point
      
      const boxX = Math.max(left + 4, Math.min(right - boxWidth - 4, x - boxWidth / 2));
      const boxY = y + yOffset;

      // Stem (connecting line)
      ctx.save();
      ctx.beginPath();
      ctx.setLineDash([2, 3]);
      ctx.strokeStyle = color;
      ctx.moveTo(x, isBuy ? y + 4 : y - 4);
      ctx.lineTo(x, isBuy ? boxY : boxY + boxHeight);
      ctx.stroke();
      ctx.restore();
      
      // Box Shadow and Background
      ctx.save();
      ctx.shadowColor = "rgba(0,0,0,0.12)";
      ctx.shadowBlur = 10;
      ctx.shadowOffsetY = 2;
      ctx.fillStyle = palette.panel;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(boxX, boxY, boxWidth, boxHeight, 7);
      else ctx.rect(boxX, boxY, boxWidth, boxHeight);
      ctx.fill();
      ctx.restore();

      // Box Border
      ctx.save();
      ctx.strokeStyle = palette.line;
      ctx.lineWidth = 1;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(boxX, boxY, boxWidth, boxHeight, 7);
      else ctx.rect(boxX, boxY, boxWidth, boxHeight);
      ctx.stroke();
      ctx.restore();

      // Top row: Pill badge + Qty
      const padding = 7;
      const topRowY = boxY + padding;
      
      ctx.save();
      // Badge (BUY / SELL)
      const badgeText = isBuy ? "BUY" : isPartial ? "PARTIAL" : "SELL";
      ctx.font = "bold 9px Inter, sans-serif";
      const bWidth = ctx.measureText(badgeText).width + 8;
      const bHeight = 14;
      ctx.fillStyle = color + "20"; // 12% opacity tint
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(boxX + padding, topRowY, bWidth, bHeight, 3);
      else ctx.rect(boxX + padding, topRowY, bWidth, bHeight);
      ctx.fill();

      ctx.fillStyle = color;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(badgeText, boxX + padding + bWidth / 2, topRowY + bHeight / 2 + 0.5);

      // Quantity text
      const qtyText = `${trade.quantity || 1} qty`;
      ctx.font = "600 9px Inter, sans-serif";
      ctx.fillStyle = palette.muted;
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.fillText(qtyText, boxX + boxWidth - padding, topRowY + bHeight / 2 + 0.5);

      // Price Text
      ctx.font = "bold 11px Inter, sans-serif";
      ctx.fillStyle = palette.ink;
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText(`₹${tradePrice.toFixed(2)}`, boxX + padding, topRowY + bHeight + 4);

      // Time Text
      const timeStr = new Date(tradeTime).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" });
      ctx.font = "500 9px Inter, sans-serif";
      ctx.fillStyle = "#94a3b8";
      ctx.textAlign = "right";
      ctx.textBaseline = "top";
      ctx.fillText(timeStr, boxX + boxWidth - padding, topRowY + bHeight + 5);
      
      ctx.restore();
    }

    // ── Small Directional Chevron / Arrow Marker (Replaces the big dot!) ──
    ctx.save();

    // 1. Tiny pinpoint tick on the price line (only 1.5px, preserves clean line)
    ctx.beginPath();
    ctx.arc(x, y, 1.5, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();

    // 2. Directional Chevron Pointer
    // Buy: points UP from below the line
    // Sell: points DOWN from above the line
    const w = isHovered ? 6 : 4.5;
    const h = isHovered ? 9.5 : 7.5;
    const notch = isHovered ? 2.8 : 2;
    const gap = 3;

    ctx.beginPath();
    if (isBuy) {
      // Pointing UP at (x, y + gap)
      const tipY = y + gap;
      const baseY = tipY + h;
      ctx.moveTo(x, tipY);
      ctx.lineTo(x + w, baseY);
      ctx.lineTo(x, baseY - notch);
      ctx.lineTo(x - w, baseY);
    } else {
      // Pointing DOWN at (x, y - gap)
      const tipY = y - gap;
      const baseY = tipY - h;
      ctx.moveTo(x, tipY);
      ctx.lineTo(x + w, baseY);
      ctx.lineTo(x, baseY + notch);
      ctx.lineTo(x - w, baseY);
    }
    ctx.closePath();

    ctx.fillStyle = color;
    ctx.shadowBlur = isHovered ? 6 : 3;
    ctx.shadowColor = color;
    ctx.fill();

    // Crisp white border outline for separation
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 1;
    ctx.shadowBlur = 0;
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
    ScatterController, // 👈 ADD THIS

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
  lineData: LinePoint[];
  timeframe: string;
  referencePrice?: number | null;
  marketState: string;
  percent: string;
  trades: Trade[];
  pendingSL?: any[];
  indicatorSeries?: IndicatorSeries[];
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






export function StockChartIndia({
  lineData,
  timeframe,
  marketState,
  referencePrice,
  percent,
  trades,
  pendingSL
}: Props) {
  const { theme } = useTheme();
  if (!lineData.length) return null;

  function getNseMarketWindowIST(anchorTs: number) {
    const d = new Date(anchorTs);

    return {
      marketOpen: Date.UTC(
        d.getUTCFullYear(),
        d.getUTCMonth(),
        d.getUTCDate(),
        9, 15, 0
      ),
      marketClose: Date.UTC(
        d.getUTCFullYear(),
        d.getUTCMonth(),
        d.getUTCDate(),
        15, 30, 0
      )
    };
  }

  const lastCandleTs = lineData.length ? lineData[lineData.length - 1].x : Date.now();
  const IST_OFFSET_MS = 5.5 * 3600 * 1000;

  function toChartTimestamp(rawDate: any, anchorTs: number): number {
    if (!rawDate) return NaN;
    let ts = typeof rawDate === 'number' ? rawDate : new Date(rawDate).getTime();
    if (isNaN(ts)) return NaN;

    // Chart candles (lineData) are shifted by +5.5h into IST-as-UTC space.
    // If rawDate was parsed in real UTC (5.5h behind), shifting it by +5.5h aligns
    // it perfectly with the chart's timeline.
    if (Math.abs((ts + IST_OFFSET_MS) - anchorTs) < Math.abs(ts - anchorTs)) {
      ts += IST_OFFSET_MS;
    }
    return ts;
  }

  const validTradeTimestamps = trades
    .map((t: any) => {
      const rawDate = t.createdAtIST || t.created_at || t.createdAt;
      return toChartTimestamp(rawDate, lastCandleTs);
    })
    .filter((t: number) => !isNaN(t));
  const maxTradeTs = validTradeTimestamps.length ? Math.max(...validTradeTimestamps) : 0;
  const chartMax = Math.max(lastCandleTs, maxTradeTs);

  const { marketOpen, marketClose } = getNseMarketWindowIST(lastCandleTs);
  const finalMarketClose = Math.max(marketClose, chartMax);

  const tradePoints = trades
    .map((t: any) => {
      const rawDate = t.createdAtIST || t.created_at || t.createdAt;
      const ts = toChartTimestamp(rawDate, lastCandleTs);
      const rawPrice = t.pricePerShare ?? t.price_per_share ?? t.price ?? 0;
      return {
        x: isNaN(ts) ? Date.now() : ts,
        y: Number(rawPrice) || 0,
        side: t.side,
        quantity: t.quantity || 1
      };
    })
    .filter((t: any) => !isNaN(t.x) && !isNaN(t.y));

  currentIndex = lineData.length - 1;
  const is1D = timeframe === "1D";

  // Include trade prices in the scale so markers aren't cut off vertically
  const allVisiblePrices: number[] = lineData.map(d => d.y).filter(y => y != null && !isNaN(y));
  trades.forEach((t: any) => {
    const rawDate = t.createdAtIST || t.created_at || t.createdAt;
    const ts = toChartTimestamp(rawDate, lastCandleTs);
    const rawPrice = t.pricePerShare ?? t.price_per_share ?? t.price;
    if (!isNaN(ts) && ts >= marketOpen && ts <= finalMarketClose && rawPrice != null && !isNaN(Number(rawPrice))) {
      allVisiblePrices.push(Number(rawPrice));
    }
  });

  if (!allVisiblePrices.length) allVisiblePrices.push(100);

  const minPriceFinal = Math.min(...allVisiblePrices);
  const maxPriceFinal = Math.max(...allVisiblePrices);
  const pad = (maxPriceFinal - minPriceFinal) * 0.15 || minPriceFinal * 0.01 || 2;
  const isMarketOpen = marketState === "REGULAR" || marketState === "SIMULATION";
  const pct = Number(percent) || 0;
  const colors = theme === "dark" ? darkMarketColors : { gain: "#00b386", loss: "#f76767", flat: "#9ca3af" };
  const lineColor = pct > 0 ? colors.gain : pct < 0 ? colors.loss : colors.flat;

  const chartData = lineData.filter(d => !isNaN(d.x) && !isNaN(d.y));
  currentIndex = chartData.length - 1;

  return (
    <div className="chart-container" style={{ height: "100%", width: "100%", position: "relative" }}>
      {chartData.length ? (
        <Chart
          key={`${timeframe}-${marketState}`}
          type="line"
          data={{
            datasets: [
              {
                data: chartData,
                borderColor: lineColor,
                borderWidth: 3,
                pointRadius: 0,
                tension: 0,
                parsing: false
              }
            ]
          }}
          options={{
            animation: false,
            maintainAspectRatio: false,
            plugins: {
              legend: { display: false },
              tooltip: { enabled: false },
              growwPlugin: { 
                timeframe, 
                referencePrice: referencePrice ?? 0, 
                trades: tradePoints,
                pendingSL: pendingSL || [],
                isMarketOpen,
                dotColor: lineColor || "#00b386",
              }
            } as any,
            interaction: {
              intersect: false,
              mode: "index"
            },
            scales: {
              x: is1D && isMarketOpen ? {
                type: "linear",
                display: false,
                min: marketOpen,
                max: finalMarketClose,
                ticks: {
                  stepSize: 60
                }
              } : {
                type: "timeseries",
                display: false,
                min: undefined,
                max: finalMarketClose > lastCandleTs ? finalMarketClose : undefined,
                time: {
                  unit: is1D ? "minute" : "day",
                  tooltipFormat: is1D ? "HH:mm" : "dd MMM"
                }
              },
              y: {
                display: false,
                min: minPriceFinal - pad,
                max: maxPriceFinal + pad
              }
            }
          }}
        />
      ) : (
        <div className="chart-empty">No data available</div>
      )}
    </div>
  );
}
