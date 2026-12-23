import assert from "node:assert/strict";
import {mock} from "node:test";
import {book,minute,exitReason,usable} from "../modules/agents/agentMarket.js";

const original = Date.now;
let now = Date.UTC(2025,0,6,3,46,1);
Date.now = ()=>now;
const agent = {_id:"one",userId:"u",status:"running",updatedAt:new Date(now),
  autonomyLevel:"autonomous",riskTolerance:"moderate",positions:[{symbol:"TCS.NS",avgPrice:100,quantity:2}]};
assert.equal(exitReason(agent,agent.positions[0],98),"Stop loss");
assert.equal(exitReason({...agent,riskTolerance:"aggressive"},agent.positions[0],100.8),"Take profit");
assert.equal(usable({ltp:12,timestamp:now-61000}),false);
const calls=[],orders=[],adds=[],drops=[],intervals=[];
let callback, tick, docs=[agent], pause=false;
const feed = {onTick(fn){callback=fn},getTick(){return tick},
  subscribe(s){adds.push(s)},unsubscribe(s){drops.push(s)}};
const db = {collection(name) {
  if(name === "aegis_agents") return {
    find:()=>({toArray:async()=>docs}),
    findOne:async q=>agent.status===q.status && (!q.cycleToken || q.cycleToken===agent.cycleToken) ? {...agent}:null,
    updateOne:async(q,update)=>{
      if (q.$or && (agent.cycleToken || agent.lastCycleMinute===q.lastCycleMinute?.$ne)) return {modifiedCount:0};
      Object.assign(agent,update.$set);
      for(const key in update.$unset) delete agent[key];
      return {matchedCount:1,modifiedCount:1};
    }};
  return {insertOne:async()=>{},find:()=>({sort:()=>({limit:()=>({toArray:async()=>[]})})})};
}};
let offline = false;
mock.module("../modules/agents/executionHealth.js",{namedExports:{checkExecution:async()=>{},executionIssue:()=>offline ? "offline" : null}});
mock.module("../modules/agents/agentBudget.js",{namedExports:{availableWallet:async()=>10000}});
mock.module("../modules/agents/agentNotifications.js",{namedExports:{notifyAgentEvent:async()=>{}}});
mock.module("../db/mongo.js",{namedExports:{getDb:()=>db}});
mock.module("../modules/websocket/upstoxFeed.service.js",{namedExports:{upstoxFeedService:feed}});
mock.module("../modules/agents/agentOrders.js",{namedExports:{
  reconcile:async()=>{},dailyRisk:async()=>({dailyPnl:0}),
  submitAgentOrder:async(_db,_a,order)=>orders.push(order)}});
mock.module("../modules/agents/universes.js",{namedExports:{resolveUniverseSymbols:async()=>["TCS.NS"]}});
globalThis.fetch = async(_url,opts)=>{
  const {agent:a} = JSON.parse(opts.body);
  calls.push(a);
  if (pause) agent.status = "paused";
  return {ok:true,json:async()=>({decision:{action:"BUY"},validationReason:"passed",
    orderRequest:{side:"BUY",symbol:"TCS.NS",quantity:1}})};
};
const {initAgentScheduler} = await import("../modules/agents/agentScheduler.js");
const {runCycle} = await import("../modules/agents/agentCycle.js");
const wait = ()=>new Promise(resolve=>setImmediate(resolve));
const send = (ltp,ts=now)=>{tick={symbol:"TCS",ltp,timestamp:ts};callback(tick)};
const saved = globalThis.setInterval;
globalThis.setInterval=(fn,ms)=>intervals[ms]=fn;
initAgentScheduler();
globalThis.setInterval=saved;
await wait();
assert.deepEqual(adds,[["TCS","^NSEI"]]);
send(100);
now+=58000;
send(101);
send(100,now-100);
assert.deepEqual(book.snapshot(["TCS"]).quotes,[]);
now+=1000;
send(100);
intervals[500]();
intervals[500]();
await wait();
assert.equal(calls.length,1);
assert.equal(calls[0].quotes[0].price,101);
assert.equal(calls[0].candles.TCS.length,1);
assert.equal(orders.length,1);
assert.equal(await runCycle(db,agent,true),null);
pause=true;
await runCycle(db,agent);
assert.equal(calls.length,2);
assert.equal(orders.length,1);
agent.status="running";
agent.entriesPaused=true;
send(97);
send(97);
await wait();
assert.equal(orders.length,2);
assert.equal(orders[1].exitReason,"Stop loss");
assert.equal(calls.length,2);
offline=true;
now+=60000;
send(97);
intervals[500]();
await wait();
assert.equal(orders.length,2);
assert.equal(calls.length,2);
pause=false;
Object.assign(agent,{autonomyLevel:"shadow",virtualCapital:10000,cashBalance:10000,
  dailyLossLimitPct:2,maxOpenPositions:5,entriesPaused:false,positions:[]});
await runCycle(db,agent);
assert.equal(agent.shadow.cashBalance,9903);
assert.equal(agent.cashBalance,10000);
assert.equal(agent.positions.length,0);
send(98,now+1);
now+=1;
send(98);
await runCycle(db,agent);
assert.equal(calls.at(-1).positions[0].quantity,1);
assert.equal(agent.shadow.positions[0].quantity,2);
assert.equal(agent.shadow.pnl,1);
assert.equal(orders.length,2);
docs=[];
intervals[3000]();
await wait();
assert.deepEqual(drops,[["TCS","^NSEI"]]);
assert.equal(book.rows.size,0);
Date.now=original;
console.log("PASS: minute closes, deduplication, pause, immediate protection and cleanup");
