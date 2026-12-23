export const UNIVERSE_STOCKS = {
  "NIFTY 50": [
    "RELIANCE.NS", "TCS.NS", "HDFCBANK.NS", "ICICIBANK.NS", "INFY.NS",
    "BHARTIARTL.NS", "SBIN.NS", "LICI.NS", "ITC.NS", "LT.NS",
    "HINDUNILVR.NS", "BAJFINANCE.NS", "HCLTECH.NS", "MARUTI.NS", "SUNPHARMA.NS",
    "AXISBANK.NS", "KOTAKBANK.NS", "TITAN.NS", "ONGC.NS", "TMPV.NS",
    "ADANIENT.NS", "NTPC.NS", "ULTRACEMCO.NS", "ASIANPAINT.NS", "POWERGRID.NS",
    "WIPRO.NS", "COALINDIA.NS", "M&M.NS", "BAJAJFINSV.NS", "NESTLEIND.NS",
    "JSWSTEEL.NS", "TATASTEEL.NS", "ADANIPORTS.NS", "TECHM.NS", "HINDALCO.NS",
    "GRASIM.NS", "INDUSINDBK.NS", "CIPLA.NS", "DRREDDY.NS", "SBILIFE.NS",
    "HDFCLIFE.NS", "EICHERMOT.NS", "BRITANNIA.NS", "APOLLOHOSP.NS", "DIVISLAB.NS",
    "BPCL.NS", "HEROMOTOCO.NS", "TATACONSUM.NS", "BAJAJ-AUTO.NS", "SHRIRAMFIN.NS",
  ],
  "BANK NIFTY": [
    "HDFCBANK.NS", "ICICIBANK.NS", "SBIN.NS", "KOTAKBANK.NS", "AXISBANK.NS",
    "INDUSINDBK.NS", "BANKBARODA.NS", "PNB.NS", "FEDERALBNK.NS", "IDFCFIRSTB.NS",
    "AUBANK.NS", "BANDHANBNK.NS",
  ],
  "NIFTY IT": [
    "TCS.NS", "INFY.NS", "HCLTECH.NS", "WIPRO.NS", "TECHM.NS",
    "LTIM.NS", "PERSISTENT.NS", "COFORGE.NS", "MPHASIS.NS", "LTTS.NS",
  ],
  "NIFTY PHARMA": [
    "SUNPHARMA.NS", "CIPLA.NS", "DRREDDY.NS", "DIVISLAB.NS", "APOLLOHOSP.NS",
    "LUPIN.NS", "AUROPHARMA.NS", "TORNTPHARM.NS", "ALKEM.NS", "BIOCON.NS",
  ],
  "NIFTY AUTO": [
    "MARUTI.NS", "TMPV.NS", "M&M.NS", "BAJAJ-AUTO.NS", "EICHERMOT.NS",
    "HEROMOTOCO.NS", "TVSMOTOR.NS", "ASHOKLEY.NS", "BHARATFORG.NS", "MOTHERSON.NS",
  ],
  "NIFTY ENERGY": [
    "RELIANCE.NS", "ONGC.NS", "NTPC.NS", "POWERGRID.NS", "COALINDIA.NS",
    "BPCL.NS", "IOC.NS", "GAIL.NS", "TATAPOWER.NS", "ADANIGREEN.NS",
  ],
  "NIFTY FMCG": [
    "ITC.NS", "HINDUNILVR.NS", "NESTLEIND.NS", "BRITANNIA.NS", "TATACONSUM.NS",
    "GODREJCP.NS", "DABUR.NS", "MARICO.NS", "COLPAL.NS", "VBL.NS",
  ],
  "NIFTY METAL": [
    "TATASTEEL.NS", "JSWSTEEL.NS", "HINDALCO.NS", "VEDL.NS", "COALINDIA.NS",
    "NMDC.NS", "JINDALSTEL.NS", "SAIL.NS", "NATIONALUM.NS", "APLAPOLLO.NS",
  ],
};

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
      .map((h) => String(h.symbol || "").trim().toUpperCase())
      .filter(Boolean)
      .map((s) => (s.endsWith(".NS") || s.endsWith(".BO") ? s : `${s}.NS`));
  } catch {
    return [];
  }
}

export async function resolveUniverseSymbols(agent) {
  const univ = String(agent?.marketUniverse || "NIFTY 50").toUpperCase();
  const objLower = String(agent?.objective || "").toLowerCase();
  const isHoldings =
    univ === "MY HOLDINGS" ||
    univ === "HOLDINGS" ||
    objLower.includes("monitor my holdings") ||
    objLower.includes("my holdings");

  let list = [];
  if (isHoldings && agent?.userId) {
    list = await getHoldingsSymbols(agent.userId);
  }
  if (!isHoldings && !list.length && UNIVERSE_STOCKS[univ]) {
    list = [...UNIVERSE_STOCKS[univ]];
  }
  if (!isHoldings && !list.length) {
    list = [...UNIVERSE_STOCKS["NIFTY 50"]];
  }

  for (const p of agent?.positions || []) {
    if (p?.symbol) {
      const sym = String(p.symbol).toUpperCase();
      const ns = sym.endsWith(".NS") || sym.endsWith(".BO") ? sym : `${sym}.NS`;
      if (!list.includes(ns)) list.push(ns);
    }
  }
  return list;
}
