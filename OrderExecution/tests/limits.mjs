// Run with node --experimental-test-module-mocks and an empty disposable local Postgres fixture.
import assert from "node:assert/strict";
import { mock } from "node:test";
import pg from "pg";
import { startLimitMatcher, expireIntradayLimits } from "../services/limitMatcher.js";
import { parseLimit } from "../../Stockify-Backend/modules/OrderExecution/limitOrders.js";

const base = { symbol: "TEST.NS", quantity: 2, order_type: "LIMIT", limit_price: 100, product_type: "Delivery" };
assert.equal(parseLimit({}), null);
for (const change of [{limit_price:0}, {limit_price:"a"}, {limit_price:1.001}, {quantity:0.2},
  {sl_enabled:true}, {order_type:"MARKET"}, {symbol:"TEST.BO"}, {category:"ALGO"}]) {
  assert.ok(parseLimit({...base, ...change}).error);
}
assert.equal(parseLimit(base).price,100);
console.log("Limit validation passed");
if (!process.env.FIXTURE_PORT) {
  console.log("Skipped Postgres integration (no FIXTURE_PORT)");
  process.exit(0);
}
const db = new pg.Pool({host:"127.0.0.1", port:Number(process.env.FIXTURE_PORT), database:"postgres",
  user:"fixture", password:process.env.FIXTURE_PASSWORD, ssl:false});
const redis = {del:async()=>{}, publish:async(channel,raw)=>{
  if(channel==="LIMIT_CHANGED") matcher?.change(JSON.parse(raw).orderId);
}};
const queued = [];
mock.module("../db/sql.js",{defaultExport:db});
mock.module("../cache/redisClient.js",{defaultExport:redis});
mock.module("../services/priceService.js",{namedExports:{getCurrentPrice:async()=>assert.fail("market fallback")}});
mock.module("../../Stockify-Backend/db/sql.js",{namedExports:{db}});
mock.module("../../Stockify-Backend/cache/redisClient.js",{defaultExport:redis});
mock.module("../../Stockify-Backend/Middleware/requireAuth.js",{defaultExport:()=>{}});
mock.module("../../Stockify-Backend/Middleware/admin.js",{defaultExport:{}});
mock.module("../../Stockify-Backend/modules/websocket/upstoxFeed.service.js",{namedExports:{upstoxFeedService:{}}});
mock.module("../../Stockify-Backend/kafka/index.js",{namedExports:{
  TOPICS:{ORDERS_INCOMING:"fixture"},
  getKafkaProducer:async()=>({send:async record=>queued.push(JSON.parse(record.messages[0].value))})
}});
mock.module("../../Kafka-communication/client.js",{namedExports:{
  getKafkaClient:()=>({producer:()=>({connect:async()=>{},send:async record=>queued.push(JSON.parse(record.messages[0].value))})})
}});
const {sendOrder}=await import("../../Kafka-communication/producer.js");
mock.module("../../Stockify-Backend/modules/OrderExecution/marketQuote.js",{namedExports:{
  getCurrentPrice:async symbol=>({symbol,pricePerShare:110,quoteTime:new Date().toISOString()})
}});
const {executeOrder} = await import("../services/orderExecutor.js");
const {default:buy} = await import("../../Stockify-Backend/modules/OrderExecution/buyStock.js");
const {default:sell} = await import("../../Stockify-Backend/modules/OrderExecution/sellStock.js");
const {default:history} = await import("../../Stockify-Backend/modules/OrderExecution/holdings.js");

async function request(router, path, body={}, params={}, uid="alice", status=200) {
  const handler=router.stack.find(layer=>layer.route.path===path).route.stack.at(-1).handle;
  const res={code:200, status(code){this.code=code;return this;},json(data){this.data=data;}};
  await handler({body, user:{uid}, params, query:{}, app:{locals:{}}},res);
  assert.equal(res.code,status,JSON.stringify(res.data));
  return res.data;
}
const one = async sql=>(await db.query(sql)).rows[0];
const balance=async()=>Number((await one("SELECT available_balance FROM wallet_accounts")).available_balance);
let matcher;
try {
  await db.query(`
    CREATE TABLE users(id int PRIMARY KEY,uid text,name text,email text,"Mobile" text,telegram_chat_id text,
        notify_email boolean,notify_whatsapp boolean,notify_telegram boolean);
    INSERT INTO users(id,uid) VALUES (1,'alice'),(2,'bob');
    CREATE TABLE stocks(id int PRIMARY KEY, symbol text, stock_name text);
    INSERT INTO stocks VALUES(9,'TEST.NS','Test');
    CREATE TABLE wallet_accounts(user_id int,available_balance numeric,account_type text,updated_at timestamp);
    INSERT INTO wallet_accounts VALUES(1,300,'LIVE');
    CREATE TABLE orders(id serial PRIMARY KEY,user_id int,stock_id int,side text,order_type text,quantity int,
        price numeric,status text,created_at timestamp,updated_at timestamp,executed_at timestamp,
        sell_type text,category text,idempotency_key text,stop_trigger_price numeric,UNIQUE(user_id,idempotency_key));
    CREATE TABLE trades(id serial PRIMARY KEY,user_id int,stock_id int,order_id int,side text,quantity int,
        price numeric,created_at timestamp,realized_pnl numeric);
    CREATE TABLE positions(id serial PRIMARY KEY,user_id int,stock_id int,position_type text,entry_price numeric,
        total_quantity int,remaining_quantity int,status text,stoploss_enabled boolean,sell_type text,
        replay_session_id int,created_at timestamp,updated_at timestamp);
    CREATE TABLE wallet_transactions(user_id int,reference_type text,reference_id text,transaction_type text,
        amount numeric,balance_after numeric,created_at timestamp);
  `);
  const order=await request(buy,"/buy",{...base,idempotency_key:"one"});
  assert.equal(order.status,"PENDING");
  assert.equal((await request(buy,"/buy",{...base,idempotency_key:"one"})).orderId,order.orderId);
  await request(buy,"/buy",base,{},"alice",400);
  assert.equal(await balance(),300);
  assert.deepEqual(await request(history,"/pending-stoploss"),[]);
  await request(history,"/cancel-stoploss/:id",{},{id:order.orderId},"alice",404);
  await request(history,"/cancel-limit/:id",{},{id:order.orderId},"bob",409);
  let listener, ready;
  const subscribed=new Promise(resolve=>ready=resolve);
  const feed={onTick(fn){listener=fn;return ()=>{};},subscribe(symbols){if(symbols.includes("TEST")) ready();},
    unsubscribe(){},getTick(){}};
  matcher=startLimitMatcher({db,feed,publish:sendOrder});
  await Promise.race([subscribed,new Promise((_,reject)=>setTimeout(()=>reject(Error("no subscription")),2000).unref())]);
  await matcher.ready;
  // Keep the simulated market clock just past the database placement timestamp
  // even on Windows where Date.now() may lag clock_timestamp() by several ms.
  const wallTime = Date.now;
  mock.method(Date,"now",()=>wallTime()+100);
  const tick=(ltp,ms=0)=>listener({symbol:"TEST",ltp,timestamp:new Date(Date.now()+ms).toISOString()});
  tick(99,-61000); tick(99,-5000); tick(101); tick(99,5000);
  assert.equal(queued.length,0);
  tick(98); tick(97);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(queued.length,1);
  const message=queued.shift();
  for(const override of [{executionPrice:101},{orderType:"MARKET"},{quoteTime:new Date(0).toISOString()}])
    assert.equal((await executeOrder({...message,...override})).deferred,true);
  const results=await Promise.all([executeOrder(message),executeOrder(message)]);
  assert.equal(results.filter(r=>r.success&&!r.idempotentReplay).length,1);
  assert.equal(await balance(),104);
  const [filled]=await request(history,"/orders");
  assert.equal(Number(filled.price),98);
  assert.equal(Number(filled.limit_price),100);
  await request(history,"/cancel-limit/:id",{},{id:order.orderId},"alice",409);
  const sellOrder=await request(sell,"/sell",base);
  await request(sell,"/sell",base,{},"alice",400);
  await matcher.refresh(false);
  tick(99);
  assert.equal(queued.length,0);
  tick(100);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(queued.length,1);
  await request(history,"/cancel-limit/:id",{},{id:sellOrder.orderId});
  assert.equal((await executeOrder(queued.shift())).idempotentReplay,true);
  assert.equal(await balance(),104);
  await request(sell,"/sell",base);
  await matcher.refresh(false);
  tick(102);
  await new Promise(resolve=>setImmediate(resolve));
  const sale=queued.shift();
  assert.ok(sale, "new sell was not matched after cancellation");
  assert.equal((await executeOrder({...sale,executionPrice:99})).deferred,true);
  assert.equal((await executeOrder(sale)).success,true);
  assert.equal(await balance(),308);
  assert.equal((await one("SELECT count(*)::int AS n FROM trades")).n,2);
  assert.equal((await one("SELECT remaining_quantity FROM positions")).remaining_quantity,0);
  await request(buy,"/buy",base);
  await db.query("UPDATE orders SET sell_type='Intraday', created_at=NOW()-interval '2 days' WHERE status='PENDING'");
  await expireIntradayLimits(db);
  assert.equal((await one("SELECT status FROM orders ORDER BY id DESC LIMIT 1")).status,"CANCELLED");
  await request(buy,"/buy",base);
  await matcher.refresh();
  tick(100);
  await db.query("UPDATE wallet_accounts SET available_balance=0");
  assert.equal((await executeOrder(queued.shift())).error,"INSUFFICIENT_FUNDS");
  assert.equal((await one("SELECT status FROM orders ORDER BY id DESC LIMIT 1")).status,"FAILED");
  await db.query("UPDATE wallet_accounts SET available_balance=300");
  await request(buy,"/buy",{symbol:"TEST.NS",quantity:1});
  assert.equal(queued[0].orderType,"MARKET");
  assert.equal((await executeOrder(queued.shift())).success,true);
  assert.equal(await balance(),190);
  await request(sell,"/sell",{symbol:"TEST.NS",quantity:1,sl_enabled:true,sl_price:95});
  assert.equal((await request(history,"/pending-stoploss")).length,1);
  await matcher.refresh();
  tick(90);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(queued.length,0);
  console.log("Limit placement, matching, duplicate delivery, prices, cancellation, expiry and failure checks passed");
} finally {
  await matcher?.stop();
  await db.end();
}
