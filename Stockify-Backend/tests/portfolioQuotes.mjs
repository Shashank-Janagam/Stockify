import assert from "node:assert/strict";
import { resolveQuotes } from "../modules/portfolio/quotes.js";

const now = Date.parse("2026-12-17T05:00:00Z");
const tick = symbol => symbol === "TCS" ? { price: 110, prev_close: 120, timestamp: now } : null;
const close = { symbol: "INFY.NS", regularMarketPrice: 100, regularMarketPreviousClose: 95,
  regularMarketTime: new Date(now - 86400000) };
const symbols = ["TCS", "INFY.NS"];
const result = resolveQuotes(symbols, [close], tick, now);
assert.equal(result.asOf, close.regularMarketTime.toISOString());
assert.equal(result.quotes.get("TCS").change, -10);
assert.equal(result.quotes.get("INFY.NS").change, 5);
assert.deepEqual(resolveQuotes(symbols, [], tick, now).missingSymbols, ["INFY.NS"]);
assert.equal(resolveQuotes(symbols, [close], tick, now + 60000).quotes.size, 2);
assert.equal(resolveQuotes([], [], tick, now).quotes.size, 0);

assert.equal(resolveQuotes(["TATAMOTORS.NS"], [{...close, symbol:"TMPV.NS"}], () => null, now).quotes.get("TATAMOTORS.NS").price, 100);
