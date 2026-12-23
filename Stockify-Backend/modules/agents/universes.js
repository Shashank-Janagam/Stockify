import { UNIVERSE_STOCKS } from "./agentUniverses.js";
export { UNIVERSE_STOCKS };
export async function getHoldingsSymbols(uid, port = process.env.PORT || 4000) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/portfolio/summary`, {
      signal: AbortSignal.timeout(2500),
      headers: {
        "x-user-uid": uid,
        "x-bypass-auth": "true",
      },
    });
    if (!res.ok) return [];
    const data = await res.json();
    const holdings = Array.isArray(data?.holdings) ? data.holdings : [];
    return holdings
      .map((h) =>
        String(h.symbol || "")
          .trim()
          .toUpperCase(),
      )
      .filter(Boolean)
      .map((s) => (s.endsWith(".NS") || s.endsWith(".BO") ? s : `${s}.NS`));
  } catch {
    return [];
  }
}

export async function resolveUniverseSymbols(agent, includePositions = true) {
  const univ = String(agent?.marketUniverse || "NIFTY 50").toUpperCase();

  const isHoldings = univ === "MY HOLDINGS" || univ === "HOLDINGS";

  let list = [];
  if (isHoldings && agent?.userId) {
    list = await getHoldingsSymbols(agent.userId);
  }
  if (univ === "CUSTOM") {
    list = String(agent.symbols || "")
      .split(/[\s,]+/)
      .filter(Boolean)
      .map((s) => s + ".NS");
  } else if (!isHoldings && !list.length && UNIVERSE_STOCKS[univ]) {
    list = [...UNIVERSE_STOCKS[univ]];
  }
  if (univ !== "CUSTOM" && !isHoldings && !list.length) {
    list = [...UNIVERSE_STOCKS["NIFTY 50"]];
  }

  if (!includePositions) return list;
  for (const p of (agent.autonomyLevel === "shadow" ? agent.shadow?.positions : agent.positions) || []) {
    if (p?.symbol) {
      const sym = String(p.symbol).toUpperCase();
      const ns = sym.endsWith(".NS") || sym.endsWith(".BO") ? sym : `${sym}.NS`;
      if (!list.includes(ns)) list.push(ns);
    }
  }
  return list;
}
