import assert from "node:assert/strict";
import { mock } from "node:test";
import { setTimeout as wait } from "node:timers/promises";

let callback, subscribes = 0, releases = 0;
const books = new Map([["ABC", {bids:[{price:99,quantity:10}],asks:[{price:101,quantity:20}],source:"simulated"}]]);
const feed = {
  onTick(fn) { callback = fn; return () => { callback = undefined; }; },
  subscribeDepth() { subscribes++; },
  unsubscribeDepth() { releases++; },
  getDepth(symbol) { return books.get(symbol) ?? null; }
};
mock.module("../Middleware/admin.js", {defaultExport:{}});
mock.module("../modules/stocks/yahooIndiaHistory.service.js", {namedExports:{getYahooIndiaHistory:()=>{}}});
mock.module("../modules/stocks/yahooIndiaQuote.service.js", {namedExports:{getYahooIndiaQuote:()=>{}}});
mock.module("../db/mongo.js", {namedExports:{getDb:()=>{}}});
mock.module("../db/sql.js", {namedExports:{db:{}}});
mock.module("../modules/stocks/multiCurrentMovers.js", {namedExports:{
  getNSETopGainers:()=>{},getNSETopLosers:()=>{},NIFTY_100_SYMBOLS:[],getMoverScore:()=>{},seedLeaderboard:()=>{}
}});
mock.module("../modules/stocks/instrumentResolver.js", {namedExports:{
  resolveToCleanSymbol:s=>s,resolveCompanyName:s=>s,isInstrumentKey:()=>false
}});
mock.module("../modules/websocket/upstoxFeed.service.js", {namedExports:{upstoxFeedService:feed}});
mock.module("../cache/redisClient.js", {namedExports:{getSubscriber:()=>{}}});
const {WebSocketManager} = await import("../modules/websocket/wsManager.js");
const manager = Object.create(WebSocketManager.prototype);
manager.clients = new Map();
manager.depthSubscribers = new Map();
const sockets = Array.from({length:2},()=>({
  readyState:1, messages:[], send(raw) { this.messages.push(JSON.parse(raw)); }
}));
for (const socket of sockets) {
  manager.clients.set(socket,{subscriptions:new Map()});
  await manager.subscribe(socket,"MARKET_DEPTH",{symbol:"ABC.NS"});
  assert.equal(socket.messages[0].data.bids[0].price,99);
}
assert.equal(subscribes,1);
assert.equal(manager.depthSubscribers.size,1);
for (let i=0;i<1000;i++) callback({symbol:"ABC"});
await wait(280);
for (const socket of sockets) assert.equal(socket.messages.length,2);
callback({symbol:"OTHER"});
await wait(280);
assert.equal(sockets[0].messages.length,2);
manager.unsubscribe(sockets[0],"MARKET_DEPTH",{symbol:"ABC.NS"});
assert.equal(releases,0);
callback({symbol:"ABC"});
manager.unsubscribe(sockets[1],"MARKET_DEPTH",{symbol:"ABC.NS"});
await wait(280);
assert.equal(releases,1);
assert.equal(callback,undefined);
assert.equal(manager.depthSubscribers.size,0);
assert.equal(sockets[1].messages.length,2);
console.log("Stock-page depth topic passed shared subscription, initial snapshot, 1,000-tick batching, symbol filtering and cleanup checks");
