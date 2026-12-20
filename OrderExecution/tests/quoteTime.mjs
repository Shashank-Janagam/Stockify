import assert from "node:assert/strict";
import { freshQuoteTime } from "../services/quoteTime.js";

import { freshQuoteTime as stopTime } from "../../AlgoTrading/stoploss-engine/quoteTime.js";

const now = Date.parse("2026-12-17T05:00:00Z");
for (const value of [undefined, null, "invalid", now + 1, now - 60000]) {
  assert.equal(stopTime(value, now), freshQuoteTime(value, now));
  assert.equal(freshQuoteTime(value, now), null);
}
for (const value of [new Date(now), now, now / 1000, new Date(now).toISOString()]) {
  assert.equal(stopTime(value, now), freshQuoteTime(value, now));
  assert.equal(freshQuoteTime(value, now), new Date(now).toISOString());
}
