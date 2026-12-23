import test from "node:test";
import assert from "node:assert/strict";
import { StopBook } from "./stopBook.js";
import { advanceTrail } from "./trailing.js";

const quote = n => new Date(n * 1000).toISOString();
const row = (orderId, side, stopLoss, trailing, symbol = "INFY.NS") =>
  ({ orderId, side, stopLoss, trailing, symbol, quantity: 5 });
const ids = rows => rows.map(r => r.orderId);
const unexpected = () => assert.fail("Unexpected raise");

test("stop direction, equal prices, cancellations, edits, symbols and single dispatch", () => {
  const book = new StopBook();
  for (const order of [row(2, "BUY", 105), row(1, "BUY", 105), row(3, "SELL", 95),
    row(4, "BUY", 112), row(5, "SELL", 90), row(6, "BUY", 103, null, "TCS"),
    row(7, "SELL", 96), row(8, "BUY", 110)]) book.add(order);
  book.update(4, 104, 2);
  book.delete("8");
  book.update(7, 88);
  const matches = book.take("infy", 105, quote(1), unexpected);
  assert.deepEqual(ids(matches), [4, 1, 2]);
  assert.equal(matches[0].quantity, 2);
  assert.deepEqual(book.take("INFY.NS", 120, quote(2), unexpected), []);
  assert.deepEqual(ids(book.take("INFY", 90, quote(3), unexpected)), [3, 5]);
  book.update(7, NaN, 0);
  assert.deepEqual([...book.symbols.keys()], ["TCS.NS"]);
  assert.deepEqual(ids(book.take("TCS", 103, quote(4), unexpected)), [6]);
  assert.equal(book.symbols.size, 0);
});

test("recovered trails tighten only, cancellation removes both handles and stale ticks are ignored", () => {
  const book = new StopBook();
  const trail = {unit:"INR", value:5};
  book.add(row(1, "SELL", 95, trail));
  book.add(row(2, "SELL", 94, trail));
  book.delete(2);
  book.add(row(1, "SELL", 100, trail));
  book.add(row(1, "SELL", 98, trail));
  book.update(1, 80, 2);
  const raised = [];
  book.take("INFY", 105, quote(2), unexpected);
  book.take("INFY", 110, quote(3), order => raised.push(order.stopLoss));
  assert.deepEqual(raised, [105]);
  assert.deepEqual(book.take("INFY", 100, quote(2), unexpected), []);
  assert.equal(book.take("INFY", 105, quote(4), unexpected)[0].quantity, 2);
  assert.equal(book.trails.size, 0);
  assert.equal(book.symbols.size, 0);
});

test("100,000 resting orders and 10,000 quiet ticks inspect just three heap roots per tick", () => {
  const book = new StopBook();
  for (let i = 1; i <= 100000; i++) {
    book.add(i % 2 ? row(i, "BUY", 101 + i % 10) :
      row(i, "SELL", 95, i % 4 ? {unit:"PERCENT",value:5} : null));
  }
  const stock = book.symbols.get("INFY.NS");
  let reads = 0;
  for (const heap of [stock.BUY, stock.SELL, stock.raises]) {
    for (const entry of heap.rows) {
      const price = entry.price;
      Object.defineProperty(entry, "price", {get() { reads++; return price; }});
    }
  }
  for (let i = 1; i <= 10000; i++) {
    assert.equal(book.take("INFY", 100, quote(i), unexpected).length, 0);
  }
  assert.equal(reads, 30000);
});

test("mixed orders match full scan, including paise rounding and partial trailing moves", () => {
  const book = new StopBook();
  const reference = new Map();
  const sorted = numbers => numbers.sort((a,b) => a-b);
  let seed = 17;
  const random = max => (seed = (seed * 16807) % 2147483647) % max;
  let id = 0;
  for (let i = 1; i <= 500; i++) {
    for (let j = 0; j < 6; j++) {
      const side = random(4) ? "SELL" : "BUY";
      const trail = side === "SELL" && random(3) ?
        { unit: random(2) ? "INR" : "PERCENT", value: (1 + random(900)) / 100 } : null;
      const order = row(++id, side, (9000 + random(2000)) / 100, trail);
      book.add(order);
      reference.set(id, order);
    }
    const price = (10000 + random(200) - 100) / 100;
    const matches = [], raises = [], actualRaises = [];
    for (const [key, order] of reference) {
      if (order.trailing && advanceTrail(order, price, quote(i)) === "raise") raises.push(key);
      if (order.side === "SELL" ? price <= order.stopLoss : price >= order.stopLoss) {
        matches.push(key);
        reference.delete(key);
      }
    }
    const actual = book.take("INFY", price, quote(i), order => actualRaises.push(order.orderId));
    assert.deepEqual(sorted(ids(actual)), matches);
    assert.deepEqual(sorted(actualRaises), raises);
    assert.equal(book.orders.size, reference.size);
  }
});
