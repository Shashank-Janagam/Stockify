const indicators = {
  RSI: ["period"], EMA: ["period"], SMA: ["period"], CLOSE: [], OBI: [],
  MACD: ["fast", "slow", "signal", "column"], BOLLINGER: ["period", "std_dev", "column"],
};
function requireField(ok, message) {
  if (!ok) throw new TypeError(message);
}
function indicator(node) {
  requireField(node && typeof node.indicator === "string", "Indicator required");
  const key = node.indicator.toUpperCase(), params = node.params || {};
  requireField(key in indicators && typeof params === "object" && !Array.isArray(params), "Invalid indicator");
  requireField(Object.keys(params).every(k => indicators[key].includes(k)), "Unknown indicator parameter");
  for (const name of ["period", "fast", "slow", "signal"]) {
    if (params[name] !== undefined) requireField(Number.isInteger(params[name]) && params[name] > 0, "Invalid indicator period");
  }
  if (["RSI", "EMA", "SMA"].includes(key)) requireField(params.period > 0, "Indicator period required");
  if (key === "MACD") {
    requireField(["macd","macd_signal","macd_hist","signal"].includes(params.column), "MACD component required");
    requireField((params.fast ?? 12) < (params.slow ?? 26), "Invalid MACD periods");
  }
  if (key === "BOLLINGER") requireField(["upper","mid","middle","lower","upper_band","middle_band","lower_band"].includes(params.column), "Bollinger component required");
  if (params.std_dev !== undefined) requireField(Number.isFinite(params.std_dev) && params.std_dev > 0, "Invalid standard deviation");
}
function rules(raw, depth = 0) {
  const root = typeof raw === "string" ? JSON.parse(raw) : raw;
  requireField(depth < 12 && root && ["AND","OR"].includes(root.operator) &&
    Array.isArray(root.conditions) && root.conditions.length > 0, "Nonempty AND/OR rules required");
  for (const child of root.conditions) {
    if (child?.operator) rules(child, depth+1);
    else {
      indicator(child);
      requireField([">","<",">=","<=","==","!=","crosses_above","crosses_below"].includes(child.comparison), "Invalid comparison");
      if (typeof child.value === "object" && child.value) indicator(child.value);
      else requireField(Number.isFinite(child.value), "Numeric or indicator value required");
    }
  }
  return JSON.stringify(root);
}
export function validateStoredStrategy(input) {
  requireField(input && typeof input === "object" && !Array.isArray(input), "Strategy object required");
  const {name,capital,tickers,timeframe,stopLossPct,stopLossType} = input;
  requireField(typeof name === "string" && name.trim().length > 0 && name.trim().length <= 150, "Strategy name required");
  requireField(Number.isFinite(capital) && capital > 0, "Positive capital required");
  requireField(Array.isArray(tickers) && tickers.length > 0 && tickers.every(
    t => typeof t === "string" && /^(?:\^[A-Z0-9]+|[A-Z0-9&-]+\.(?:NS|BO))$/.test(t)), "Valid tickers required");
  requireField(["1m","5m","15m","1h","1D","1W"].includes(timeframe), "Invalid timeframe");
  requireField(["none","fixed","trailing"].includes(stopLossType) && Number.isFinite(stopLossPct) &&
    stopLossPct >= 0 && stopLossPct <= 100 && (stopLossType === "none" || stopLossPct > 0), "Invalid stop loss");
  const result = {name:name.trim(),capital,tickers:[...new Set(tickers)],timeframe,
    stopLossPct:stopLossType === "none" ? 0 : stopLossPct,stopLossType,
    buyDsl:rules(input.buyDsl),sellDsl:rules(input.sellDsl)};
  for (const key of ["startDate","endDate"]) {
    if (input[key]) {
      requireField(/^\d{4}-\d{2}-\d{2}$/.test(input[key]) && new Date(input[key]).toISOString().slice(0,10) === input[key], "Invalid strategy date");
      result[key] = input[key];
    }
  }
  requireField(!result.startDate || !result.endDate || result.startDate <= result.endDate, "Invalid date range");
  for (const key of ["startTime","endTime"]) {
    if (input[key]) {
      requireField(/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(input[key]), "Invalid time");
      result[key] = input[key];
    }
  }
  return result;
}
const initialized = new WeakMap();
export function ensureStrategyIndex(collection) {
  let ready = initialized.get(collection);
  if (!ready) {
    ready = collection.createIndex({userId:1,name:1},{unique:true,name:"strategy_user_name_unique",
      collation:{locale:"en",strength:2}});
    initialized.set(collection, ready);
    ready.catch(()=>initialized.delete(collection));
  }
  return ready;
}
