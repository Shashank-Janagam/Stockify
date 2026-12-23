import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as settle, setTimeout as wait } from "node:timers/promises";
import { createHoldingStream } from "../modules/OrderExecution/holdingStream.js";
import { valueHoldings } from "../modules/OrderExecution/holdingSnapshots.js";
// Run with node --experimental-strip-types --test Stockify-Backend/tests/holdingStream.mjs
import { applyHoldingTicks } from "../../Stockify-Frontend/src/context/holdings.ts";

function position(symbol, quantity, avg_price, net_qty = 0, net_cost = 0) {
  return {symbol, quantity, avg_price, net_qty, net_cost, allocated_qty: 0};
}

function mockFeed() {
  const quotes = new Map();
  const subscribed = new Set();
  let listener;
  return {
    quotes, subscribed,
    getTick: key => quotes.get(key.replace(/\.NS$/, "")),
    isMarketLive: () => true,
    onTick(fn) { listener = fn; return () => { listener = undefined; }; },
    subscribe(symbols) {
      for (const symbol of symbols) {
        assert.ok(!subscribed.has(symbol));
        subscribed.add(symbol);
      }
    },
    unsubscribe(symbols) { for (const symbol of symbols) subscribed.delete(symbol); },
    fetchYahooPrices: async () => {},
    tick(symbol, price, prev_close, timestamp = 1) {
      const tick = {symbol, price, prev_close, timestamp};
      quotes.set(symbol, tick);
      listener?.(tick);
    }
  };
}

test("user snapshots, tab sharing, targeted ticks and fills", async () => {
  const feed = mockFeed();
  feed.tick("ABC", 100, 95);
  feed.tick("DEF", 200, 198);
  const calls = [];
  const positions = {1: [position("ABC.NS", 3, 90)], 2: [position("DEF.NS", 2, 180)]};
  const db = { async query(sql, [id]) { calls.push(id); return {rows: positions[id]}; } };
  const stream = createHoldingStream(db, feed);
  const first = [], second = [], third = [];
  const off = [first, second, third].map((messages, index) =>
    stream.subscribe(index === 2 ? 2 : 1, (type, data) => messages.push({type, data})));
  await settle();
  await stream.get(1);
  assert.deepEqual(calls, ["1", "2"]);
  assert.equal(first[0].data.summary.currentValue, 300);
  assert.equal(third[0].data.summary.currentValue, 400);
  for (let i = 1; i <= 1000; i++) feed.tick("ABC", 100 + i / 100, 95, i);
  await wait(240);
  assert.equal(first.length, 2);
  assert.equal(first[1].type, "HOLDINGS_TICKS");
  assert.equal(first[1].data.length, 1);
  assert.equal(first[1].data[0].price, 110);
  assert.deepEqual(first, second);
  assert.equal(third.length, 1);
  assert.equal(calls.length, 2);
  off[0]();
  positions[1] = [position("DEF.NS", 1, 190, 1, 190)];
  stream.invalidate(1);
  await settle();
  assert.deepEqual(calls, ["1", "2", "1"]);
  assert.equal(second[2].data.holdings[0].quantity, 1);
  assert.equal(first.length, 2);
  assert.deepEqual([...feed.subscribed], ["DEF"]);
  off[1]();
  assert.ok(feed.subscribed.has("DEF"));
  off[2]();
  assert.equal(feed.subscribed.size, 0);
});

test("a query started before a fill cannot overwrite the new quantity", async () => {
  const feed = mockFeed();
  const pending = [];
  const db = {query: () => new Promise(resolve => pending.push(resolve))};
  const stream = createHoldingStream(db, feed);
  const quantities = [];
  const off = stream.subscribe(1, (_, data) => quantities.push(data.holdings[0].quantity));
  stream.invalidate(1);
  pending[1]({rows: [position("DEF.NS", 2, 50)]});
  await settle();
  pending[0]({rows: [position("DEF.NS", 1, 50)]});
  await settle();
  assert.deepEqual(quantities, [2]);
  assert.equal((await stream.get(1))[0].quantity, 2);
  off();
});

test("browser and backend agree on partial exits, closed trades, missing quotes and stale ticks", () => {
  const feed = mockFeed();
  const rows = [position("ABC.NS", 2, 90, -1, -105), position("DEF.NS", 1, 200, 1, 200),
    position("GHI.NS", 0, null, -2, -220)];
  feed.tick("ABC", 100, 100);
  feed.tick("GHI", 120, 100);
  const snapshot = valueHoldings(rows, feed);
  assert.equal(snapshot.closedDayReturns, 20);
  assert.equal(snapshot.summary.totalReturns, 20);
  assert.equal(snapshot.summary.currentValue, 200);
  assert.equal(snapshot.summary.missingPriceCount, 1);
  assert.equal(snapshot.summary.investedValue, 380);
  feed.tick("ABC", 110, 100, 3);
  feed.tick("DEF", 210, 195, 3);
  const updated = applyHoldingTicks(snapshot, [
    {symbol:"ABC", price:110, previousClose:100, timestamp:3},
    {symbol:"DEF", price:210, previousClose:195, timestamp:3}
  ]);
  assert.equal(updated.summary.dayReturns, 55);
  assert.equal(updated.summary.totalReturns, 50);
  assert.deepEqual(updated, valueHoldings(rows, feed));
  assert.equal(applyHoldingTicks(updated, [{symbol:"ABC",price:5,timestamp:2}]), updated);
});

test("fully sold shares recover today's P&L when the previous close arrives", async () => {
  const feed = mockFeed();
  const db = {query: async () => ({rows: [position("ABC.NS", 0, null, -2, -220)]})};
  const stream = createHoldingStream(db, feed);
  const events = [];
  const off = stream.subscribe(1, (type, data) => events.push({type, data}));
  await settle();
  assert.equal(events[0].data.summary.dayReturns, null);
  feed.tick("ABC", 120, 100);
  await wait(240);
  assert.equal(events[1].data.summary.dayReturns, 20);
  assert.equal(events[1].data.holdings.length, 0);
  assert.equal(feed.subscribed.size, 0);
  off();
});
