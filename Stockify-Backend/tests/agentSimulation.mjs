import assert from "node:assert/strict";
import test from "node:test";
import {replay} from "../modules/agents/agentSimulation.js";
import {policyOf} from "../modules/agents/agentPolicy.js";

test("replay uses historical times, caps buys and only sells simulated shares",()=>{
  const rows = [100,101,105].map((price,i)=>({
    timestamp:new Date(Date.UTC(2025,1,3,5,i)),
    details:{proposal:i===2?"SELL":"BUY",price,quantity:10,symbol:"TCS",validation:"passed"}
  }));
  const policy=policyOf({virtualCapital:10000,cooldownMinutes:2});
  const baseline=replay(policy,rows);
  const trial=replay({...policy,maxOrderAmount:250},rows);
  assert.equal(baseline.state.pnl,50);
  assert.equal(trial.state.pnl,10);
  assert.equal(trial.state.cashBalance,10010);
  assert.equal(trial.state.positions.length,0);
  assert.match(trial.skipped[0].reason,/Cooling/);
  assert.equal(trial.state.trades[0].quantity,2);
  assert.equal(rows[0].details.quantity,10);
  rows[0].details.validation="failed";
  assert.equal(replay(policy,rows.slice(0,1)).state.count,undefined);
});
