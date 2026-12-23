import assert from "node:assert/strict";
import {mock} from "node:test";
Date.now = () => Date.UTC(2025,0,6,4,0,0);
let wallet = 250, requests=[],updates=[],released=0,locked=true;
const query = async(text,args)=>{
  if (text.includes("pg_try")) return {rows:[{locked}]};
  if (text.includes("pg_advisory_unlock")) return {rows:[]};
  assert.match(text,/side='BUY' AND status='PENDING'/);
  assert.match(text,/account_type='LIVE'/);
  assert.deepEqual(args,["test-user"]);
  return {rows:[{available:wallet}]};
};
mock.module("../modules/agents/agentNotifications.js",{namedExports:{notifyAgentEvent:async()=>{}}});
mock.module("../db/sql.js",{namedExports:{db:{query,connect:async()=>({query,release(){released++}})}}});
mock.module("../modules/agents/executionHealth.js",{namedExports:{executionIssue:()=>null}});
const policy = await import("../modules/agents/agentPolicy.js");
mock.module("../modules/agents/agentPolicy.js",{namedExports:{...policy,marketOpen:()=>true}});
mock.module("../modules/OrderExecution/marketQuote.js",{namedExports:{
  getCurrentPrice:async()=>({pricePerShare:100,quoteTime:new Date(Date.now()).toISOString()})}});
const {availableWallet,buyBudget}=await import("../modules/agents/agentBudget.js");
const {submitAgentOrder}=await import("../modules/agents/agentOrders.js");
const agent={_id:"test",userId:"test-user",status:"running",autonomyLevel:"autonomous",
  virtualCapital:100000,cashBalance:100000,riskTolerance:"moderate",dailyLossLimitPct:2,
  maxOpenPositions:5,riskDay:new Date().toLocaleDateString("en-CA",{timeZone:"Asia/Kolkata"}),
  openingPnl:0,positions:[]};
let peer=null;
const db={collection:()=>({findOne:async()=>peer,updateOne:async(q,u)=>{updates.push(u);return {modifiedCount:1}}})};
globalThis.fetch=async(url,options)=>{
  requests.push(JSON.parse(options.body));
  return {ok:true,json:async()=>({orderId:7})};
};
assert.equal(await availableWallet("test-user"),250);
assert.equal(buyBudget(agent,250,100),250);
assert.equal(buyBudget({...agent,cashBalance:125},1000,100),125);
await submitAgentOrder(db,agent,{symbol:"TCS",side:"BUY",quantity:180},"autonomous");
assert.equal(requests[0].quantity,2);
assert.equal(updates[0].$set.pendingOrder.quantity,2);
assert.equal(requests[0].maxCost,250);
wallet=0;
await assert.rejects(submitAgentOrder(db,agent,{symbol:"TCS",side:"BUY",quantity:180},"autonomous"),/Waiting for sufficient/);
assert.equal(requests.length,1);
wallet=100000;
await submitAgentOrder(db,{...agent,cashBalance:125,openingPnl:-99875},{symbol:"TCS",side:"BUY",quantity:180},"autonomous");
assert.equal(requests[1].quantity,1);
locked=false;
await assert.rejects(submitAgentOrder(db,agent,{symbol:"TCS",side:"BUY",quantity:1},"autonomous"),/Another agent/);
assert.equal(released,4);
assert.equal(agent.cashBalance,100000);
console.log("PASS: live wallet sizing, agent budget, zero funds, concurrency and no upfront deduction");

locked=true;
assert.equal(buyBudget({...agent,maxOrderAmount:220},wallet,100),220);
assert.equal(buyBudget({...agent,maxExposurePct:10},wallet,100,99),100);
const order={symbol:"TCS",side:"BUY",quantity:1};
const approvalAgent={...agent,autonomyLevel:"user_approval",policyVersion:2};
await assert.rejects(submitAgentOrder(db,approvalAgent,{...order,policyVersion:1,expiresAt:new Date(Date.now()+50000)},"user_approval"),/expired/);
await assert.rejects(submitAgentOrder(db,approvalAgent,{...order,policyVersion:2,expiresAt:new Date(Date.now()-1)},"user_approval"),/expired/);
await assert.rejects(submitAgentOrder(db,{...agent,entriesPaused:true},order,"autonomous"),/paused/);
await assert.rejects(submitAgentOrder(db,{...agent,entryFilter:"emaBullish"},order,"autonomous"),/filter/);
assert.equal(requests.length,2);

peer={name:"Momentum"};
await assert.rejects(submitAgentOrder(db,agent,{symbol:"TCS",side:"BUY",quantity:1},"autonomous"),/already managed/);
await assert.rejects(submitAgentOrder(db,{...agent,autonomyLevel:"shadow"},{side:"SELL"},"manual"),/Shadow/);
