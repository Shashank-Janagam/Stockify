import assert from "node:assert/strict";
import test from "node:test";
import { advanceTrail, persistTrail } from "./trailing.js";

for (const [unit, expected] of [["INR", 115], ["PERCENT", 114]]) {
  test(unit + " follows highs, ignores older ticks, persists and triggers", async () => {
    const order = { orderId: 17, stopLoss: 95, trailing: { unit, value: 5 } };
    const tick = (n, price) => advanceTrail(order, price, new Date(n * 1000).toISOString());
    const writes = [];
    const db = { query: async (_, params) => writes.push(params) };
    assert.equal(tick(2, 110), "raise");
    const pending = persistTrail(db, order);
    assert.equal(tick(3, 120), "raise");
    await pending;
    assert.deepEqual(writes.at(-1), [expected, 17]);
    assert.equal(tick(1, 90), "ignore");
    assert.equal(tick(4, 119), "wait");
    assert.equal(order.stopLoss, expected);
    assert.equal(tick(5, expected), "trigger");
  });
}
