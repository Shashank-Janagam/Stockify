import assert from "node:assert/strict";
import { mock } from "node:test";
import pg from "pg";
import {createHmac} from "node:crypto";
import {verify, checkSession, handleCommand, topic, admit} from "../services/aegisOrders.js";

const now = Date.parse("2026-12-17T05:00:00Z");
const secret = "x".repeat(48);
const policy = {AEGIS_TRADING_DATES:"2026-12-17", AEGIS_TRADABLE_SYMBOLS:"TCS.NS"};
const base = {userUid:"alice", audience:topic, symbol:"TCS", quantity:8, side:"BUY",
  issued:now/1000, expires:now/1000+60, idempotencyKey:"aegis_prop_"+"a".repeat(32)};
function sign(cmd) {
  const body = JSON.stringify(cmd);
  return {body, signature:createHmac("sha256", secret).update(body).digest("hex")};
}
const order = verify(sign({...base, executionPrice:1}), "alice", secret);
assert.equal(order.executionPrice, undefined);
assert.throws(()=>verify(sign(base), "bob", secret));
assert.throws(()=>verify({...sign(base), body:"{}"}, "alice", secret));
for (const quantity of [-1, 0, 0.1, "1"]) assert.throws(()=>verify(sign({...base,quantity}), "alice", secret));
const quote = {symbol:"TCS.NS", createdAt:now, pricePerShare:10, source:"UPSTOX_REDIS"};
checkSession(order,quote,now,policy);
assert.throws(()=>checkSession(order,quote,now+60000,policy));
assert.throws(()=>checkSession(order,{...quote, createdAt:now-70000},now,policy));
assert.throws(()=>checkSession(order,quote,now,{}));
assert.throws(()=>checkSession(order,{...quote,source:"YAHOO_FALLBACK"},now,policy));
console.log("Signature, validation and policy checks passed");

if (process.env.FIXTURE_PORT) {
  const db = new pg.Pool({host:"127.0.0.1", port:Number(process.env.FIXTURE_PORT),
    database:"postgres", user:"fixture", password:process.env.FIXTURE_PASSWORD, ssl:false});
  try {
    await db.query(`
      ALTER TABLE users ADD name text, ADD email text, ADD "Mobile" text, ADD telegram_chat_id text,
        ADD notify_email boolean, ADD notify_whatsapp boolean, ADD notify_telegram boolean;
      ALTER TABLE stocks ADD stock_name text;
      ALTER TABLE wallet_accounts ADD updated_at timestamp;
      INSERT INTO stocks VALUES (2,'TCS.NS','Test');
      UPDATE wallet_accounts SET available_balance=100 WHERE user_id=1 AND account_type='LIVE';
      ALTER TABLE orders ADD id serial, ADD status text, ADD category text, ADD sell_type text,
        ADD idempotency_key text, ADD stop_trigger_price numeric, ADD created_at timestamp, ADD executed_at timestamp;
      CREATE UNIQUE INDEX idem ON orders(user_id,idempotency_key) WHERE idempotency_key IS NOT NULL;
      ALTER TABLE trades ADD id serial, ADD order_id int;
      ALTER TABLE positions ADD id serial, ADD total_quantity int, ADD sell_type text, ADD position_type text, ADD replay_session_id int,
        ADD stoploss_enabled boolean, ADD created_at timestamp;
      ALTER TABLE wallet_transactions ADD reference_id text;
    `);
    Object.assign(process.env,policy);
    mock.method(Date,"now",()=>now);
    mock.module("../db/sql.js",{defaultExport:db});
    mock.module("../cache/redisClient.js",{defaultExport:{del:async()=>{}, publish:async()=>{}}});
    mock.module("../services/priceService.js",{namedExports:{getCurrentPrice:async()=>quote}});
    const {executeOrder} = await import("../services/orderExecutor.js");
    const successes=[], failures=[];
    function run(id,side="BUY",quantity=8) {
      const signed = sign({...base, side, quantity, idempotencyKey:"aegis_prop_"+id.repeat(32)});
      const message = {key:Buffer.from("alice"), value:Buffer.from(JSON.stringify(signed))};
      return handleCommand({message, secret, db, execute:executeOrder,
        success:r=>successes.push(r), failure:r=>failures.push(r)});
    }
    assert.equal(await admit(db,order),"PENDING");
    const unsigned = JSON.parse(JSON.stringify(order));
    const attempt = await executeOrder(unsigned);
    assert.equal(attempt.success,false);
    assert.equal((await db.query("SELECT status FROM orders WHERE id=$1",[order.orderId])).rows[0].status,"PENDING");
    await Promise.all([run("a"),run("b")]);
    assert.equal(successes.length,1);
    assert.equal(failures[0].error,"INSUFFICIENT_FUNDS");
    await run("a");
    await run("b");
    await run("c","SELL",9);
    assert.equal(failures[1].error,"INSUFFICIENT_SHARES");
    await Promise.all([run("d","SELL",3),run("d","SELL",3)]);
    assert.equal(successes.length,2);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM trades WHERE stock_id=2")).rows[0].n,2);
    assert.equal((await db.query("SELECT remaining_quantity FROM positions WHERE stock_id=2")).rows[0].remaining_quantity,5);
    assert.equal(Number((await db.query("SELECT available_balance FROM wallet_accounts WHERE user_id=1 AND account_type='LIVE'")).rows[0].available_balance),50);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM orders WHERE status='PENDING'")).rows[0].n,0);
    console.log("Concurrent fills, rejection and replay checks passed");
  } finally {
    await db.end();
  }
}
