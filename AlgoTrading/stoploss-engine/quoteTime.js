// Execution requires a source timestamp, never the time the request completed.
export function freshQuoteTime(value, now = Date.now()) {
  if (value == null || typeof value === "boolean") return null;
  const time = typeof value === "number" && value < 1e12 ? value * 1000 : new Date(value).getTime();
  return time <= now && now - time < 60000 ? new Date(time).toISOString() : null;
}
