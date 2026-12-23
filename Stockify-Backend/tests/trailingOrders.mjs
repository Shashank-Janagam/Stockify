import assert from "node:assert/strict";
import { mock } from "node:test";

const events = [], writes = [];
let held = 0;
const client = {
  release() {},
  async query(sql, args) {
    if (sql.includes("FROM users")) return { rows: [{id: 1}] };
    if (sql.includes("FROM stocks")) return { rows: [{id: 2}] };
    if (sql.includes("FROM positions")) return { rows: [{remaining_quantity: 5}] };
    if (sql.includes("AS held")) return { rows: [{held}] };
    if (sql.includes("INSERT INTO orders")) {
      writes.push(args);
      return {rows:[{id: 3}]};
    }
    if (sql.includes("UPDATE orders SET trail_unit")) writes.push(args);
    else assert.ok(["BEGIN","COMMIT","ROLLBACK"].includes(sql), sql);
    return {rows:[]};
  }
};
mock.module("../db/sql.js", {namedExports:{db:{connect:async()=>client}}});
mock.module("../Middleware/requireAuth.js", {defaultExport:()=>{}});
mock.module("../cache/redisClient.js", {defaultExport:{publish:async(channel, msg)=>events.push([channel, JSON.parse(msg)])}});
mock.module("../modules/OrderExecution/orderProducer.js", {namedExports:{publishOrderToQueue:()=>assert.fail("early execution")}});
mock.module("../modules/OrderExecution/marketQuote.js", {namedExports:{getCurrentPrice: async()=>({pricePerShare:200})}});
const {default:router} = await import("../modules/OrderExecution/sellStock.js");
const handler = router.stack.find(layer=>layer.route.path === "/sell").route.stack.at(-1).handle;
async function submit(unit, value, changes={}) {
  const body={symbol:"INFY",quantity:4,sl_enabled:true,sl_price:1,trailing:{unit,value},...changes};
  const res={code:200,status(code){this.code=code;return this},json(data){this.data=data}};
  await handler({user:{uid:"fixture"},body},res);
  return res;
}
assert.equal((await submit("INR",5)).data.sl_price,195);
assert.equal((await submit("PERCENT",5)).data.sl_price,190);
assert.equal(writes[0][3],195);
assert.deepEqual(writes[3],["PERCENT",5,3]);
assert.equal(events[1][0],"NEW_STOPLOSS");
assert.deepEqual(events[1][1].trailing,{unit:"PERCENT",value:5});
for(const args of [["INR",201],["PERCENT",100],["INR",0],["INVALID",5],["INR",2,{sl_enabled:false}],["INR",1,{quantity:6}]]) {
  assert.equal((await submit(...args)).code,400);
}
held=2;
assert.equal((await submit("INR",2)).code,400);
assert.equal(events.length,2);
console.log("Trailing sell API checks passed");
