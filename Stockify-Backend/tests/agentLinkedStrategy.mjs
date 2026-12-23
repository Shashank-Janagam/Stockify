import assert from "node:assert/strict";
import test from "node:test";
import { loadLinkedStrategy, linkedSignals, signalAllows, isProtectiveExit } from "../modules/agents/linkedStrategy.js";

const id = "507f1f77bcf86cd799439011";
const rule = JSON.stringify({operator:"AND",conditions:[{indicator:"SMA",params:{period:2},comparison:">",value:10}]});
const strategy = {_id:id,userId:"owner",timeframe:"1m",buyDsl:rule,sellDsl:rule};
const db = {collection:()=>({findOne:async q=>q.userId === "owner" ? strategy : null})};
test("linked rules require ownership and supported minute data",async()=>{
  assert.equal((await loadLinkedStrategy(db,"owner",id)).timeframe,"1m");
  await assert.rejects(loadLinkedStrategy(db,"other",id),/unavailable/);
  strategy.timeframe="1D";
  await assert.rejects(loadLinkedStrategy(db,"owner",id),/1m/);
  strategy.timeframe="1m";
  strategy.buyDsl=JSON.stringify({operator:"AND",conditions:[{indicator:"OBI",comparison:">",value:1}]});
  await assert.rejects(loadLinkedStrategy(db,"owner",id),/close-price/);
  strategy.buyDsl=rule;
});
test("only observed signals permit entry, with protective exits preserved",async()=>{
  const original=globalThis.fetch;
  globalThis.fetch=async(_url,opts)=>{
    const body=JSON.parse(opts.body);
    assert.deepEqual(Object.keys(body.candles),["TCS"]);
    return {ok:true,json:async()=>({results:{TCS:{ready:true,buy:true,sell:false}}})};
  };
  try {
    const signals=await linkedSignals(strategy,{TCS:[[1,100],[2,101]]});
    assert.equal(signalAllows(signals,{side:"BUY",symbol:"TCS.NS"}),true);
    assert.equal(signalAllows(signals,{side:"SELL",symbol:"TCS.NS"}),false);
    assert.equal(signalAllows({}, {side:"BUY",symbol:"TCS.NS"}),false);
    assert.equal(isProtectiveExit({side:"SELL",strategy:"stop_loss_protection"}),true);
  } finally {globalThis.fetch=original;}
});
