import {mock} from "node:test";
import assert from "node:assert/strict";
let checks = 0, state = "Empty", available = true;
const admin = {
  async connect(){},
  async disconnect(){},
  async describeGroups(ids) {
    checks++;
    assert.deepEqual(ids,["order-execution-service-group"]);
    if (!available) throw Error("offline");
    return {groups:[{state,members:state==="Stable" ? [{}] : []}]};
  }
};
mock.module("../kafka/index.js",{namedExports:{getKafkaClient:()=>({admin:()=>admin})}});
const {executionIssue,checkExecution} = await import("../modules/agents/executionHealth.js");
assert.ok(executionIssue());
await Promise.all([checkExecution(),checkExecution()]);
assert.equal(checks,1);
assert.match(executionIssue(),/offline/);
state="Stable";
await checkExecution();
assert.equal(executionIssue(),null);
available=false;
await checkExecution();
assert.match(executionIssue(),/Kafka/);
console.log("PASS: shared health probe, worker offline, ready, broker outage");
