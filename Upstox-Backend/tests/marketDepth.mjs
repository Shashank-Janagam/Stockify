import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { fileURLToPath } from "node:url";
import { mock } from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import protobuf from "protobufjs";
import { marketDepth } from "../services/upstox-feed/marketDepth.js";

// Exercise the real V3 decoder and subscription messages with local transports.
const registry = {"NSE_EQ|TEST": ["prices"]};
const published = [], messages = [];
let socket;
class Socket extends EventEmitter {
  static OPEN = 1;
  readyState = 1;
  constructor() { super(); socket = this; }
  send(value) { messages.push(JSON.parse(value.toString())); }
}
mock.module("ws", {defaultExport: Socket});
mock.module("axios", {defaultExport: {get: async () => ({data: {data: {authorizedRedirectUri: "fixture"}}})}});
mock.module("../services/upstox-feed/symbolRegistry.js", {namedExports: {
  getAllActiveKeys: async () => Object.keys(registry),
  getSubscriptionRegistry: async () => structuredClone(registry)
}});
mock.module("../services/upstox-feed/redisPublisher.js", {namedExports: {
  publishTick: async (key, tick) => published.push({key, tick})
}});
const feed = await import("../services/upstox-feed/upstoxClient.js");
await feed.initProtobuf();
feed.setStockMap(new Map([["NSE_EQ|TEST", {symbol:"TEST",name:"Test stock"}]]));
await feed.startUpstoxFeed();
socket.emit("open");
await settle();
assert.equal(messages[0].method, "sub");
assert.equal(messages[0].data.mode, "ltpc");
registry["NSE_EQ|TEST"].push("stockify-backend:depth");
await feed.subscribeKeys(["NSE_EQ|TEST"]);
assert.equal(messages[1].method, "change_mode");
assert.equal(messages[1].data.mode, "full");
await feed.subscribeKeys(["NSE_EQ|TEST"]);
assert.equal(messages.length, 2, "shared viewers must not resubscribe upstream");

const root = await protobuf.load(fileURLToPath(new URL("../MarketDataFeedV3.proto", import.meta.url)));
const Response = root.lookupType("com.upstox.marketdatafeederv3udapi.rpc.proto.FeedResponse");
const now = Date.now();
const emit = data => socket.emit("message", Response.encode(Response.fromObject(data)).finish());
emit({currentTs: now, feeds: {"NSE_EQ|TEST": {ltpc: {ltp:100,cp:99}}}});
assert.equal(published[0].tick.ltp, 100);
assert.equal(published[0].tick.depth, null);
const bidAskQuote = Array.from({length:5}, (_, i) => ({
  bidP:99.95-i*.05, bidQ:String(3_000_000_000+i), askP:100.05+i*.05, askQ:String(200+i)
}));
emit({currentTs: now, feeds: {"NSE_EQ|TEST": {fullFeed: {marketFF: {
  ltpc: {ltp:100,cp:99}, marketLevel: {bidAskQuote}, tbq:20_000_000_000, tsq:5000,
  marketOHLC: {ohlc:[{interval:"I1",open:101},{interval:"1d",open:98,high:105,low:95,close:100}]}
}}}}});
const full = published[1].tick;
assert.equal(full.depth.bids.length,5);
assert.equal(full.depth.bids[0].quantity,3_000_000_000);
assert.equal(full.depth.totalBuyQuantity,20_000_000_000);
assert.equal(full.depth.totalSellQuantity,5000);
assert.equal(full.depth.source,"upstox");
assert.equal(full.timestamp,new Date(now).toISOString());
assert.equal(full.open,98);
assert.equal(full.depth.bids[0].price,99.95);
assert.equal(full.depth.asks[0].price,100.05);
assert.deepEqual(marketDepth({marketLevel:{bidAskQuote:[]},tbq:0,tsq:0},"x").bids, []);
assert.equal(marketDepth({},"x"),null);

registry["NSE_EQ|TEST"] = ["prices"];
await feed.subscribeKeys(["NSE_EQ|TEST"]);
assert.equal(messages.at(-1).method,"change_mode");
assert.equal(messages.at(-1).data.mode,"ltpc");
registry["NSE_EQ|TEST"].push("other:depth");
await feed.startUpstoxFeed();
socket.emit("open");
await settle();
assert.equal(messages.at(-1).method,"sub");
assert.equal(messages.at(-1).data.mode,"full");
delete registry["NSE_EQ|TEST"];
await feed.unsubscribeKeys(["NSE_EQ|TEST"]);
assert.equal(messages.at(-1).method,"unsub");
console.log("V3 prices, five-level depth, 64-bit quantities, totals, shared subscriptions, downgrade and reconnect passed");
