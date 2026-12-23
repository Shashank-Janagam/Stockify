import { UNIVERSE_STOCKS } from "./agentUniverses.js";

export const statuses = ["running", "paused", "monitoring", "stopped"];
const choices = {
  riskTolerance: ["conservative", "moderate", "aggressive"],
  autonomyLevel: ["shadow", "research_only", "user_approval", "autonomous"],
  agentType: [
    "momentum",
    "fundamental",
    "news_sentiment",
    "quant",
    "portfolio",
    "risk",
    "adaptive",
    "intraday",
    "swing",
  ],
  marketUniverse: [...Object.keys(UNIVERSE_STOCKS), "MY HOLDINGS", "HOLDINGS", "CUSTOM"],
  entryFilter: ["any", "emaBullish", "emaBearish", "rsiBelow", "rsiAbove"],
  newsMode: ["default", "on", "off"],
};
const ranges = {
  virtualCapital: [1000, 1e10],
  dailyLossLimitPct: [0.5, 20],
  maxOpenPositions: [1, 25, true],
  maxOrderAmount: [0, 1e10],
  maxExposurePct: [1, 35],
  stopLossPct: [0.01, 99],
  takeProfitPct: [0.01, 1000],
  trailingPct: [0, 99],
  maxLosses: [0, 50, true],
  cooldownMinutes: [0, 375, true],
  intervalMinutes: [1, 60, true],
  confirmationBars: [1, 5, true],
  rsiLevel: [1, 99],
};
export const policyDefaults = {
  agentType: "adaptive",
  virtualCapital: 100000,
  objective: "Capital growth within approved risk limits",
  riskTolerance: "moderate",
  marketUniverse: "NIFTY 50",
  dailyLossLimitPct: 2,
  maxOpenPositions: 5,
  autonomyLevel: "user_approval",
  maxOrderAmount: 0,
  maxExposurePct: 35,
  stopLossPct: 2,
  takeProfitPct: 1.5,
  trailingPct: 0,
  maxLosses: 0,
  cooldownMinutes: 0,
  intervalMinutes: 1,
  startTime: "",
  endTime: "",
  entryFilter: "any",
  rsiLevel: 50,
  confirmationBars: 1,
  newsMode: "default",
  symbols: "",
  strategyId: "",
};
export function policyOf(doc) {
  const out = {
    ...policyDefaults,
    name: doc.name,
    stopLossPct: doc.dailyLossLimitPct ?? 2,
    takeProfitPct: doc.riskTolerance === "aggressive" ? 0.8 : 1.5,
  };
  for (const k of Object.keys(out)) if (doc[k] != null) out[k] = doc[k];
  return out;
}
export function validatePolicy(base, patch) {
  const next = { ...base };
  for (let [k, v] of Object.entries(patch)) {
    if (!Object.hasOwn(base, k)) throw Error("Unknown setting: " + k);
    if (Object.hasOwn(ranges, k)) {
      const [min, max, whole] = ranges[k];
      if (typeof v === "string" && v.trim()) v = Number(v);
      if (!Number.isFinite(v) || v < min || v > max || (whole && !Number.isInteger(v)))
        throw Error(k + " must be " + (whole ? "a whole number " : "") + "between " + min + " and " + max);
    } else {
      if (typeof v !== "string") throw Error("Invalid " + k);
      v = v.trim();
      if (k === "marketUniverse") v = v.toUpperCase();
      if (k === "strategyId" && v && !/^[a-f\d]{24}$/i.test(v)) throw Error("Invalid saved strategy ID.");
      if (Object.hasOwn(choices, k) && !choices[k].includes(v)) throw Error("Unsupported " + k);
      if ((k === "name" || k === "objective") && (!v || v.length > (k === "name" ? 80 : 1000)))
        throw Error("Invalid " + k);
      if (k === "symbols") {
        const items = [
          ...new Set(
            v
              .toUpperCase()
              .split(/[\s,]+/)
              .filter(Boolean)
              .map((s) => s.replace(/\.NS$/, "")),
          ),
        ];
        if (items.length > 50 || items.some((s) => !/^[A-Z0-9&-]{1,30}$/.test(s)))
          throw Error("Choose up to 50 NSE symbols.");
        v = items.join(", ");
      }
    }
    next[k] = v;
  }
  if (next.marketUniverse === "CUSTOM" && !next.symbols) throw Error("Enter NSE symbols.");
  if (
    (next.startTime || next.endTime) &&
    (![next.startTime, next.endTime].every((s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(s)) ||
      next.startTime >= next.endTime)
  )
    throw Error("Choose both times in IST, start before end.");
  return next;
}
export function exitSettings(doc) {
  const { stopLossPct, takeProfitPct, trailingPct } = policyOf(doc);
  return { stopLossPct, takeProfitPct, trailingPct };
}
export function policyChange(doc, patch, scope, status) {
  if (!["run", "default"].includes(scope)) throw Error("Choose this run or saved defaults.");
  if (status !== undefined && !statuses.includes(status)) throw Error("Invalid status.");
  const before = policyOf(doc);
  const editing = Object.keys(patch).length > 0;
  const stopping = status === "stopped";
  if (editing && stopping) throw Error("Stop separately from configuration edits.");
  if (scope === "run" && (doc.status !== "running" || (status && status !== "running")))
    throw Error("Run edits require a running agent.");
  if (editing && doc.pendingOrder) throw Error("Wait for the pending order before editing limits.");
  const saved = doc.savedPolicy || before;
  const next = editing ? validatePolicy(before, patch) : before;
  const active = stopping ? saved : next;
  if (scope === "run" && saved.autonomyLevel === "shadow" && active.autonomyLevel !== "shadow")
    throw Error("Save a new default permission before leaving shadow mode.");
  const now = new Date(Math.max(Date.now(), +new Date(doc.updatedAt || 0) + 1));
  const set = {
    ...active,
    updatedAt: now,
    status: status || doc.status,
    policyVersion: (doc.policyVersion || 0) + 1,
    savedPolicy:
      stopping || (editing && scope === "default") ? null : scope === "run" ? saved : doc.savedPolicy || null,
  };
  // Keep the cost of existing positions and realized P&L invariant across budget changes.
  set.cashBalance = Number(
    (
      Number(doc.cashBalance ?? before.virtualCapital) +
      active.virtualCapital -
      before.virtualCapital
    ).toFixed(2),
  );
  if (editing && set.cashBalance < 0 && active.virtualCapital < before.virtualCapital)
    throw Error("Budget is below committed capital.");
  if (editing && doc.positions?.some((p) => !p.exitPolicy))
    set.positions = doc.positions.map((p) => ({ ...p, exitPolicy: p.exitPolicy || exitSettings(doc) }));
  if (active.autonomyLevel === "shadow" && doc.positions?.length && !stopping)
    throw Error("Close paper positions before switching to shadow testing.");
  if (active.autonomyLevel === "shadow" && (before.autonomyLevel !== "shadow" ||
      active.virtualCapital !== before.virtualCapital)) set.shadow = null;
  if (stopping) set.entriesPaused = false;
  if (editing || status !== undefined) {
    set.lastDecision = stopping ? "STOPPED" : "WAIT";
    set.lastReason = stopping
      ? "Automatic activity stopped."
      : set.status === "running"
        ? "Waiting for the next check."
        : "Automatic activity suspended.";
  }
  const history = {
    at: now,
    before,
    scope: stopping ? "stop" : scope,
    version: set.policyVersion,
    fields: Object.keys(active).filter((k) => active[k] !== before[k]),
  };
  return { $set: set, $push: { policyHistory: { $each: [history], $position: 0, $slice: 25 } } };
}
export function ist(now = Date.now()) {
  const local = new Date(now + 19800000).toISOString();
  return { day: local.slice(0, 10), clock: local.slice(11, 16) };
}
export function marketOpen(now = Date.now()) {
  const local = new Date(now + 19800000);
  const minutes = local.getUTCHours() * 60 + local.getUTCMinutes();
  return local.getUTCDay() !== 0 && local.getUTCDay() !== 6 && minutes >= 555 && minutes < 930;
}
export function entryBlock(agent, now = Date.now()) {
  if (!marketOpen(now)) return "Market closed. Agent resumes at 09:15 IST on the next trading day.";
  if (agent.entriesPaused) return "New entries paused.";
  const { day, clock } = ist(now);
  if (agent.startTime && (clock < agent.startTime || clock >= agent.endTime))
    return "Outside entry hours (IST).";
  if (agent.maxLosses && agent.lossDay === day && agent.lossStreak >= agent.maxLosses)
    return "Consecutive loss limit reached for today.";
  if (agent.cooldownMinutes && now - Number(new Date(agent.lastFillAt)) < 60000 * agent.cooldownMinutes)
    return "Cooling down after a fill.";
  return "";
}
export function entryEvidence(agent, evidence) {
  if (!agent.entryFilter || agent.entryFilter === "any") return true;
  const n = agent.confirmationBars || 1;
  if (!Array.isArray(evidence) || evidence.length < n) return false;
  return evidence.slice(-n).every((bar) => {
    if (agent.entryFilter === "rsiBelow" || agent.entryFilter === "rsiAbove")
      return (
        Number.isFinite(bar?.rsi14) &&
        (agent.entryFilter === "rsiBelow" ? bar.rsi14 < agent.rsiLevel : bar.rsi14 > agent.rsiLevel)
      );
    return (
      Number.isFinite(bar?.ema9) &&
      Number.isFinite(bar?.ema21) &&
      (agent.entryFilter === "emaBullish" ? bar.ema9 > bar.ema21 : bar.ema9 < bar.ema21)
    );
  });
}
export function approvalFilter(doc, now = new Date()) {
  return {
    agentId: String(doc._id),
    userId: doc.userId,
    policyVersion: doc.policyVersion || 0,
    expiresAt: { $gt: now },
  };
}

export function parseCommand(text) {
  const lower = String(text || "")
    .toLowerCase()
    .trim()
    .replace(/(\d),(?=\d)/g, "$1");
  if (!lower || /\b(don't|not|never|instead|except)\b/.test(lower))
    throw Error("Use a direct instruction, e.g. set max order to ₹5,000.");
  const patch = {};
  if (/^(goal|objective)\s*(to|as|:|=)\s*.+/.test(lower))
    return { objective: lower.replace(/^(goal|objective)\s*(to|as|:|=)\s*/, "") };
  const formats = [
    ["maxOrderAmount", /max(?:imum)? (?:order|buy)(?: amount| size)?|per (?:buy|order)/],
    ["virtualCapital", /budget|capital|funds/],
    ["maxOpenPositions", /max(?:imum)? (?:open )?positions?/],
    ["trailingPct", /trailing(?: stop(?:[ -]?loss)?)?/],
    ["stopLossPct", /stop[ -]?loss|\bsl\b/],
    ["takeProfitPct", /take[ -]?profit|target/],
    ["dailyLossLimitPct", /(?:daily )?loss limit|drawdown/],
    ["cooldownMinutes", /cooldown/],
    ["maxLosses", /consecutive losses/],
    ["maxExposurePct", /(?:max(?:imum)? )?exposure/],
    ["intervalMinutes", /interval/],
  ];
  for (const part of lower.split(/\s+and\s+|[,;]/)) {
    let matched = false;
    for (const [key, re] of formats) {
      if (!re.test(part)) continue;
      if ((part.match(/\d+(?:\.\d+)?/g) || []).length > 1 || (part.includes("%") && !key.endsWith("Pct")))
        throw Error("Separate each setting with ‘and’ and specify the correct unit.");
      const m =
        part.match(/(\d+(?:\.\d+)?)\s*(k|lac|lakh|l)?\b/) || part.match(/\b(one|two|three|four|five)\b/);
      if (!m || /-\s*\d/.test(part)) throw Error("Specify a positive value for " + key);
      const amount = /^\d/.test(m[1])
        ? Number(m[1])
        : ["zero", "one", "two", "three", "four", "five"].indexOf(m[1]);
      patch[key] = amount * (m[2] === "k" ? 1000 : m[2] ? 100000 : 1);
      matched = true;
      break;
    }
    if (!matched) {
      for (const key of ["autonomyLevel", "riskTolerance", "marketUniverse", "agentType"]) {
        const value = choices[key].find((v) => part.includes(v.toLowerCase().replaceAll("_", " ")));
        if (value) {
          patch[key] = value;
          matched = true;
          break;
        }
      }
    }
    if (!matched && /\bapproval\b/.test(part)) {
      patch.autonomyLevel = "user_approval";
      matched = true;
    }
    if (!matched) throw Error("Could not interpret “" + part.trim() + "”. Use Edit limits for this change.");
  }
  return patch;
}
