import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { LimitBook } from "../services/limitBook.js";
import { createLimitFeed } from "../services/limitFeed.js";
import { startLimitMatcher } from "../services/limitMatcher.js";

const order = (id, side, price, placed_ms = 1, symbol = "TEST.NS") =>
  ({ id, side, price, placed_ms, symbol });

test("100,000 resting orders and 10,000 non-crossing ticks read exactly 20,000 prices", () => {
  const book = new LimitBook();
  for (let i = 1; i <= 50000; i++) {
    book.add(order(i, "BUY", 99 - i % 50));
    book.add(order(i + 50000, "SELL", 101 + i % 50));
  }
  let reads = 0;
  for (const side of ["BUY", "SELL"]) {
    for (const entry of book.symbols.get("TEST")[side].rows) {
      const price = entry.price;
      Object.defineProperty(entry, "price", { get() { reads++; return price; } });
    }
  }
  for (let i = 0; i < 10000; i++) assert.equal(book.take("TEST", 100, 2).length, 0);
  assert.equal(reads, 20000);
  assert.equal(book.take("TEST", 99, 2).length, 1000);
  assert.equal(book.take("TEST", 101, 2).length, 1000);
});

test("price priority, placement time, equal limits, rearming and deletion", () => {
  const book = new LimitBook();
  for (const row of [order(3,"BUY",100,2), order(2,"BUY",100,2), order(1,"BUY",100,3),
    order(4,"BUY",101,4), order(5,"BUY",102,9), order(6,"SELL",100)]) book.add(row);
  const ids = time => book.take("TEST",100,time).map(entry => entry.id);
  assert.deepEqual(ids(5), ["4","2","3","1","6"]);
  assert.deepEqual(ids(5), []);
  book.rearm(2);
  book.rearm(2);
  assert.deepEqual(ids(9), ["5","2"]);
  for (let i=1; i<=6; i++) book.delete(i);
  assert.equal(book.symbols.size, 0);
});

test("indexed matching agrees with exhaustive matching through mixed adds, cancellations and ticks", () => {
  let seed = 37;
  const random = n => (seed = seed * 16807 % 2147483647) % n;
  const book = new LimitBook(), open = new Map();
  for (let i=1; i<=5000; i++) {
    const symbol = random(2) ? "TEST" : "OTHER";
    const row = order(i, random(2) ? "BUY" : "SELL", 50 + random(100), i, symbol);
    book.add(row);
    open.set(i, row);
    if (i % 3 === 0) {
      const id = i - random(25);
      book.delete(id);
      open.delete(id);
    }
    if (i % 17 !== 0) continue;
    const price = 80 + random(40), time = i - random(10);
    const expected = [...open.values()].filter(r => r.symbol === symbol && r.placed_ms <= time &&
      (r.side === "BUY" ? price <= r.price : price >= r.price));
    const actual = book.take(symbol,price,time).map(e => e.row.id);
    assert.deepEqual(actual.sort(), expected.map(r=>r.id).sort());
    for (const id of actual) {
      book.delete(id);
      open.delete(id);
    }
  }
});

test("feed scopes subscriptions, drops duplicate or older quotes, and recovers on reconnect", async () => {
  const subscriber = new EventEmitter(), topics = new Set(), received = [], changes = [];
  let recovered = 0;
  subscriber.subscribe = async (...names) => names.forEach(s => topics.add(s));
  subscriber.unsubscribe = async (...names) => names.forEach(s => topics.delete(s));
  subscriber.disconnect = () => {};
  const redis = {publish: async()=>{}, hmget: async(_, ...names)=>names.map(()=>null)};
  const feed = createLimitFeed({redis, subscriber, instruments:[{symbol:"TEST",instrument_key:"NSE_EQ|abc"}],
    onChange:id=>changes.push(id), onReconnect:()=>recovered++});
  try {
    await feed.start();
    feed.onTick(tick => received.push(tick));
    feed.subscribe(["TEST"]);
    assert.deepEqual([...topics].filter(s=>s.startsWith("ticks:")), ["ticks:TEST","ticks:NSE_EQ|abc"]);
    const send = (topic, data) => subscriber.emit("message",topic,JSON.stringify(data));
    const tick = {symbol:"TEST.NS",ltp:100,timestamp:Date.now()-10};
    send("ticks:NSE_EQ|abc",tick);
    send("ticks:TEST",tick);
    send("ticks:TEST",{...tick,ltp:101,timestamp:tick.timestamp-1});
    send("ticks:OTHER",tick);
    send("LIMIT_CHANGED",{orderId:1});
    send("ORDER_EXECUTED",{orderId:2,orderType:"Market"});
    send("ORDER_FAILED",{orderId:3,orderType:"Limit"});
    assert.deepEqual(changes,[1,3]);
    subscriber.emit("ready");
    assert.equal(recovered,1);
    feed.unsubscribe(["TEST"]);
    assert.equal(feed.getTick("TEST"),undefined);
    assert.ok(![...topics].some(s=>s.startsWith("ticks:")));
    send("ticks:TEST",tick);
    assert.equal(received.length,1);
  } finally {
    await feed.close();
  }
});

test("changes are batched by order ID and ticks make no database calls", async () => {
  const calls = [], sent = [], removed = [];
  let listener;
  const rows = [order(1,"BUY",99)];
  const db = {async query(sql, args) {
    calls.push(args);
    return {rows:args ? rows.filter(r=>args[0].includes(String(r.id))) : rows};
  }};
  const feed = {onTick(fn){listener=fn;return ()=>{};},subscribe(){},getTick(){},
    unsubscribe(symbols){removed.push(...symbols);}};
  const matcher = startLimitMatcher({db,feed,publish:async msg=>sent.push(msg.orderId)});
  try {
    await matcher.ready;
    rows.push(order(2,"SELL",101));
    matcher.change(2);
    matcher.change(2);
    await matcher.refresh(false);
    assert.deepEqual(calls.at(-1),[["2"]]);
    const count = calls.length;
    for (const ltp of [100,99,98,101,102]) listener({symbol:"TEST",ltp,timestamp:Date.now()});
    assert.deepEqual(sent,[1,2]);
    assert.equal(calls.length,count);
    rows.length=0;
    matcher.change(1);
    matcher.change(2);
    await matcher.refresh(false);
    assert.deepEqual(removed,["TEST"]);
  } finally {
    await matcher.stop();
  }
});
