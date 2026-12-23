// V3 quotes carry 64-bit quantities as strings after protobuf decoding.
export function marketDepth(market, timestamp) {
  if (!market?.marketLevel) return null;
  const levels = (market.marketLevel.bidAskQuote ?? []).slice(0, 5);
  const side = (priceKey, quantityKey, direction) => levels
    .map(row => ({price: Number(row[priceKey]), quantity: Number(row[quantityKey] ?? 0)}))
    .filter(row => row.price > 0 && Number.isFinite(row.price) &&
      Number.isSafeInteger(row.quantity) && row.quantity >= 0)
    .sort((a, b) => direction * (a.price - b.price));
  const total = value => value != null && Number.isFinite(Number(value)) && Number(value) >= 0
    ? Number(value) : null;
  return {
    bids: side("bidP", "bidQ", -1),
    asks: side("askP", "askQ", 1),
    totalBuyQuantity: total(market.tbq),
    totalSellQuantity: total(market.tsq),
    source: "upstox",
    timestamp
  };
}

// Depth viewers register a separate service ID ending in :depth so ordinary
// price consumers keep their own references during mode changes and cleanup.
export function subscriptionMode(services) {
  return services.some(service => service.endsWith(":depth")) ? "full" : "ltpc";
}
