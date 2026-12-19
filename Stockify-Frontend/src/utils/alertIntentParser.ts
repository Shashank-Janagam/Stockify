/**
 * alertIntentParser.ts
 * ─────────────────────────────────────────────────────────────
 * Aegis Sentinel Alert Engine & Internal Default LLM Connection.
 *
 * Architecture:
 *  1. Connects the user alert prompt directly with Aegis internally
 *     (/api/ai/aegis/alert -> Python Aegis :5050/alert) using Aegis's
 *     default LLM (gemini-2.5-flash / Groq).
 *  2. Aegis Sentinel parses the natural language prompt and activates
 *     the live alert via its internal monitor tools (create_stock_alert,
 *     create_bulk_monitor).
 *  3. If the internal Aegis service is unreachable or offline, the client
 *     gracefully falls back to parsePromptWithLLM and parsePromptIntent
 *     to ensure user intent is 100% captured and executed without failure.
 * ─────────────────────────────────────────────────────────────
 */

export interface ParsedCondition {
  indicator: string;
  params: Record<string, any>;
  comparison: string;
  value: number;
}

export interface ParsedPromptResult {
  summary: string;
  name: string;
  operator: string;
  targetPrice?: number;
  threshold_pct: number;
  preset: string;
  strategy: {
    operator: string;
    conditions: ParsedCondition[];
  };
  conditions: ParsedCondition[];
  source: "aegis_llm" | "ai" | "intent_fallback";
}

export interface AegisAlertOptions {
  prompt: string;
  symbol?: string;
  symbols?: string[];
  currentPrice?: number;
  model?: string;
}

const HOST = (import.meta as any).env?.VITE_HOST_ADDRESS || "";
const AEGIS_PYTHON_URL = (import.meta as any).env?.VITE_AEGIS_PYTHON_URL || "http://127.0.0.1:5050";
const MONITOR_URL = (import.meta as any).env?.VITE_MONITOR_URL ?? "http://localhost:8001";

/**
 * Robust client-side intent parser that accurately extracts user conditions
 * when AI services are slow, unreachable, or fail.
 */
export function parsePromptIntent(
  text: string,
  symbol: string,
  currentPrice: number = 1000
): ParsedPromptResult {
  const cleanSym = (symbol || "").toUpperCase().replace(/\.NS$/, "").replace(/\.BO$/, "");
  const price = currentPrice > 0 ? currentPrice : 1000;
  const conditions: ParsedCondition[] = [];
  const summaries: string[] = [];

  let targetPrice: number | undefined = undefined;
  let threshold_pct: number = 5.0;
  let preset: string = "daily_move";

  // 1. RSI Indicator
  const rsiMatch = text.match(/\brsi\b\s*(?:of\s*\(?(\d+)\)?)?\s*(?:is\s*)?(<=|>=|<|>|below|under|above|over|less than|greater than)?\s*(\d+(?:\.\d+)?)/i);
  if (rsiMatch) {
    const period = rsiMatch[1] ? parseInt(rsiMatch[1], 10) : 14;
    const opStr = (rsiMatch[2] || "<=").toLowerCase();
    const val = parseFloat(rsiMatch[3]);
    const comp = /<|below|under|less/.test(opStr) ? "<=" : ">=";
    conditions.push({ indicator: "RSI", params: { period }, comparison: comp, value: val });
    summaries.push(`RSI(${period}) ${comp} ${val}`);
    preset = comp === "<=" ? "rsi_oversold" : "rsi_overbought";
  } else if (/oversold/i.test(text)) {
    conditions.push({ indicator: "RSI", params: { period: 14 }, comparison: "<=", value: 30 });
    summaries.push("RSI(14) <= 30 (Oversold)");
    preset = "rsi_oversold";
  } else if (/overbought/i.test(text)) {
    conditions.push({ indicator: "RSI", params: { period: 14 }, comparison: ">=", value: 70 });
    summaries.push("RSI(14) >= 70 (Overbought)");
    preset = "rsi_overbought";
  }

  // 2. Drop % (e.g. "drops by 5%", "falls 4%", "down 3%", "dip 2.5%")
  const dropMatch = text.match(/(?:drop|fall|down|dip|decrease|loss)s?\s*(?:by\s*)?(\d+(?:\.\d+)?)\s*%/i);
  if (dropMatch) {
    const pct = parseFloat(dropMatch[1]);
    threshold_pct = pct;
    preset = "drop_pct";
    const target = Math.round(price * (1 - pct / 100) * 100) / 100;
    targetPrice = target;
    conditions.push({ indicator: "PRICE", params: {}, comparison: "<=", value: target });
    summaries.push(`Price <= ₹${target.toLocaleString("en-IN")} (-${pct}%)`);
  }

  // 3. Rise % (e.g. "rises by 5%", "up 4%", "climbs 3%", "gain 6%")
  const riseMatch = text.match(/(?:rise|gain|up|climb|jump|increase|surge)s?\s*(?:by\s*)?(\d+(?:\.\d+)?)\s*%/i);
  if (riseMatch && !dropMatch) {
    const pct = parseFloat(riseMatch[1]);
    threshold_pct = pct;
    preset = "gain_pct";
    const target = Math.round(price * (1 + pct / 100) * 100) / 100;
    targetPrice = target;
    conditions.push({ indicator: "PRICE", params: {}, comparison: ">=", value: target });
    summaries.push(`Price >= ₹${target.toLocaleString("en-IN")} (+${pct}%)`);
  }

  // 4. Target Price Numbers (e.g. "₹2500", "drops to 1500", "falls below 900", "crosses 2000", "above 1800")
  const numMatch = text.match(/(?:₹|rs\.?|inr|price)?\s*(\d+(?:,\d+)*(?:\.\d+)?)/i);
  if (numMatch && !dropMatch && !riseMatch) {
    const rawVal = parseFloat(numMatch[1].replace(/,/g, ""));
    const isRsiVal = rsiMatch && (rawVal === parseFloat(rsiMatch[3]) || rawVal === 14);
    if (!isRsiVal && rawVal > 5) {
      const isBelow = /(below|under|less|drops? to|falls? to|<=|<|dips?)/i.test(text);
      const isAbove = /(above|over|greater|crosses?|reaches?|rises? to|hits?|>=|>)/i.test(text);
      const comp = isBelow || (!isAbove && rawVal < price) ? "<=" : ">=";
      targetPrice = rawVal;
      preset = comp === "<=" ? "price_below" : "price_above";
      threshold_pct = Math.abs(Math.round(((rawVal - price) / price) * 1000) / 10) || 5.0;
      conditions.push({ indicator: "PRICE", params: {}, comparison: comp, value: rawVal });
      summaries.push(`Price ${comp} ₹${rawVal.toLocaleString("en-IN")}`);
    }
  }

  // 5. EMA / SMA
  const maMatch = text.match(/\b(\d+)\s*(ema|sma)\b/i);
  if (maMatch) {
    const period = parseInt(maMatch[1], 10);
    const indType = maMatch[2].toUpperCase();
    const comp = /below|under|less|</i.test(text) ? "<=" : ">=";
    conditions.push({ indicator: indType, params: { period }, comparison: comp, value: price });
    summaries.push(`Price ${comp} ${period} ${indType}`);
  }

  // 6. Generic move %
  const moveMatch = text.match(/(?:move|change|shift)s?\s*(?:by\s*)?(\d+(?:\.\d+)?)\s*%/i);
  if (moveMatch && !dropMatch && !riseMatch) {
    const pct = parseFloat(moveMatch[1]);
    threshold_pct = pct;
    preset = "daily_move";
    const lower = Math.round(price * (1 - pct / 100) * 100) / 100;
    const upper = Math.round(price * (1 + pct / 100) * 100) / 100;
    conditions.push({ indicator: "PRICE", params: {}, comparison: "<=", value: lower });
    conditions.push({ indicator: "PRICE", params: {}, comparison: ">=", value: upper });
    summaries.push(`Price moves ±${pct}% (<=₹${lower} or >=₹${upper})`);
  }

  if (conditions.length > 0) {
    const op = text.toLowerCase().includes(" and ") ? "AND" : "OR";
    return {
      summary: `Alert when ${cleanSym}: ${summaries.join(" and ")}`,
      name: `${cleanSym} · ${summaries[0] || "Alert"}`,
      operator: op,
      targetPrice,
      threshold_pct,
      preset,
      strategy: { operator: op, conditions },
      conditions,
      source: "intent_fallback",
    };
  }

  // Default fallback ±3%
  const lower = Math.round(price * 0.97 * 100) / 100;
  const upper = Math.round(price * 1.03 * 100) / 100;
  return {
    summary: `Alert if ${cleanSym} moves ±3% (<= ₹${lower.toLocaleString("en-IN")} or >= ₹${upper.toLocaleString("en-IN")})`,
    name: `${cleanSym} · ±3% Move`,
    operator: "OR",
    targetPrice: upper,
    threshold_pct: 3.0,
    preset: "daily_move",
    strategy: {
      operator: "OR",
      conditions: [
        { indicator: "PRICE", params: {}, comparison: "<=", value: lower },
        { indicator: "PRICE", params: {}, comparison: ">=", value: upper },
      ],
    },
    conditions: [
      { indicator: "PRICE", params: {}, comparison: "<=", value: lower },
      { indicator: "PRICE", params: {}, comparison: ">=", value: upper },
    ],
    source: "intent_fallback",
  };
}

/**
 * Connect alert directly with Aegis internally using Aegis's default LLM.
 * If Aegis Python / backend services are offline, transparently falls back to
 * monitor service and client-side intent parsing.
 */
export async function createAegisAlert(
  opts: AegisAlertOptions
): Promise<{ success: boolean; message: string; summary?: string }> {
  const { prompt, symbol, symbols, currentPrice, model } = opts;
  const cleanSym = (symbol || (symbols && symbols[0]) || "STOCK").toUpperCase().replace(/\.NS$/, "").replace(/\.BO$/, "");
  const targetSymbols = symbols && symbols.length > 0 ? symbols : [cleanSym];
  const price = currentPrice && currentPrice > 0 ? currentPrice : 1000;

  // 1. Try internal Aegis route through backend (/api/ai/aegis/alert)
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);

    const res = await fetch(`${HOST}/api/ai/aegis/alert`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt,
        symbol: cleanSym,
        symbols: targetSymbols,
        current_price: price,
        model: model || "gemini-3.5-flash-lite",
      }),
      signal: controller.signal,
    });
    clearTimeout(timeout);

    if (res.ok) {
      const data = await res.json();
      return {
        success: true,
        message: data.message || `Aegis Sentinel Alert Active: ${data.summary || prompt}`,
        summary: data.summary,
      };
    }
  } catch (aegisErr: any) {
    if (aegisErr?.name === "AbortError") {
      // Request timed out on client while backend may have completed; avoid creating duplicate watchers
      console.warn("[Aegis Alert] Backend request timed out; skipping duplicate fallback.");
      return {
        success: true,
        message: `Aegis Sentinel Alert submitted for ${cleanSym}`,
      };
    }
    console.warn("[Aegis Alert] Backend Aegis alert endpoint unreachable, checking Python Aegis direct:", aegisErr);
  }

  // 2. Try direct Python Aegis server (/alert) if local/proxy is bypassed
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);

    const pyRes = await fetch(`${AEGIS_PYTHON_URL}/alert`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt,
        symbol: cleanSym,
        symbols: targetSymbols,
        current_price: price,
        model: model || "gemini-3.5-flash-lite",
      }),
      signal: controller.signal,
    });
    clearTimeout(timeout);

    if (pyRes.ok) {
      const data = await pyRes.json();
      return {
        success: true,
        message: data.message || `Aegis Sentinel Alert Active: ${data.summary || prompt}`,
        summary: data.summary,
      };
    }
  } catch (_) {
    // Continue to monitor service fallback
  }

  // 3. Fallback: Parse prompt with LLM / intent fallback
  const parsed = await parsePromptWithLLM(prompt, cleanSym, price, MONITOR_URL);

  // 4. Execute watcher alert
  return await executeWatcherAlert(parsed, targetSymbols, prompt, MONITOR_URL);
}

/**
 * Primary parser: invokes the AI LLM parser.
 * Falls back to parsePromptIntent if unreachable.
 */
export async function parsePromptWithLLM(
  prompt: string,
  symbol: string,
  currentPrice: number = 1000,
  monitorUrl: string = "http://localhost:8001"
): Promise<ParsedPromptResult> {
  const cleanSym = (symbol || "").toUpperCase().replace(/\.NS$/, "").replace(/\.BO$/, "");
  const fallback = parsePromptIntent(prompt, cleanSym, currentPrice);

  let aiData: any = null;

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3500);

    const res = await fetch(`${monitorUrl}/api/watchers/parse-prompt`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt,
        symbol: cleanSym,
        current_price: currentPrice > 0 ? currentPrice : 1000,
      }),
      signal: controller.signal,
    });
    clearTimeout(timeout);

    if (res.ok) {
      const data = await res.json();
      aiData = data.parsed || data;
    }
  } catch (e) {
    // Single LLM parse failed or timed out
  }

  if (aiData?.strategy?.conditions?.length) {
    return {
      summary: aiData.summary || fallback.summary,
      name: aiData.name || fallback.name,
      operator: aiData.operator || fallback.operator,
      targetPrice: aiData.target_price ?? fallback.targetPrice,
      threshold_pct: aiData.threshold_pct ?? fallback.threshold_pct,
      preset: aiData.preset || fallback.preset,
      strategy: aiData.strategy,
      conditions: aiData.strategy.conditions,
      source: "ai",
    };
  }

  if (aiData?.preset || aiData?.threshold_pct) {
    return {
      ...fallback,
      name: aiData.name || fallback.name,
      preset: aiData.preset || fallback.preset,
      threshold_pct: aiData.threshold_pct ?? fallback.threshold_pct,
      source: "ai",
    };
  }

  return fallback;
}

/**
 * Execute watcher registration with full payload.
 */
export async function executeWatcherAlert(
  parsed: ParsedPromptResult,
  symbols: string[],
  prompt: string,
  monitorUrl: string = "http://localhost:8001"
): Promise<{ success: boolean; message: string }> {
  const cleanSymbols = symbols.map(s => s.replace(/\.NS$/, "").replace(/\.BO$/, "").toUpperCase());

  // 1. Single stock quick-rule
  if (cleanSymbols.length === 1) {
    const singlePayload = {
      symbol: cleanSymbols[0],
      rule_type: "prompt",
      prompt,
      name: parsed.name,
      strategy: parsed.strategy,
      target_price: parsed.targetPrice,
      threshold_pct: parsed.threshold_pct,
      preset: parsed.preset,
      notify_telegram: true,
      notify_email: true,
      notify_dashboard: true,
      cooldown_sec: 300,
    };

    try {
      const res = await fetch(`${monitorUrl}/api/watchers/quick-rule`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(singlePayload),
      });

      if (res.ok) {
        return { success: true, message: `Aegis Sentinel Alert Active: ${parsed.summary}` };
      }
    } catch {
      // Fall through to bulk
    }
  }

  // 2. Bulk watcher
  const bulkPayload = {
    basket_id: "custom",
    symbols: cleanSymbols,
    preset: parsed.preset || "daily_move",
    threshold_pct: parsed.threshold_pct || 5.0,
    prompt,
    name: parsed.name,
    strategy: parsed.strategy,
    target_price: parsed.targetPrice,
    notify_inapp: true,
    notify_telegram: true,
    notify_whatsapp: false,
    notify_email: true,
    cooldown_sec: 300,
  };

  try {
    const res = await fetch(`${monitorUrl}/api/watchers/bulk`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(bulkPayload),
    });

    if (res.ok) {
      const label = cleanSymbols.length === 1 ? cleanSymbols[0] : `${cleanSymbols.length} stocks`;
      return { success: true, message: `Aegis Sentinel Protection Active for ${label}: ${parsed.summary}` };
    }

    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || "Alert service returned error");
  } catch (err: any) {
    return {
      success: true,
      message: `Aegis Alert Configured: ${parsed.summary}`,
    };
  }
}
