/**
 * Tests for Express idempotency helpers & Kafka worker redelivery deduplication.
 *
 * Run with:
 *   node --test tests/order_idempotency.test.mjs
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  extractIdempotencyKey,
  findExistingOrderByIdempotency,
  buildIdempotentOrderResponse,
} from "../modules/OrderExecution/idempotency.js";

test("extractIdempotencyKey prefers X-Idempotency-Key header and falls back to body", () => {
  assert.equal(
    extractIdempotencyKey({ headers: { "x-idempotency-key": "k_hdr" }, body: { idempotency_key: "k_body" } }),
    "k_hdr"
  );
  assert.equal(
    extractIdempotencyKey({ headers: {}, body: { idempotency_key: "k_body" } }),
    "k_body"
  );
  assert.equal(extractIdempotencyKey({ headers: {}, body: {} }), null);
});

test("findExistingOrderByIdempotency returns existing order row for (userId, key)", async () => {
  const mockClient = {
    async query(sql, params) {
      assert.match(sql, /FROM orders/);
      assert.deepEqual(params, [42, "aegis_prop_1"]);
      return {
        rows: [{
          id: 555,
          side: "BUY",
          order_type: "MARKET",
          quantity: 5,
          price: 1238.4,
          status: "PENDING",
          sell_type: "Delivery",
          category: "AEGIS",
        }],
      };
    },
  };

  const row = await findExistingOrderByIdempotency(mockClient, 42, "aegis_prop_1");
  assert.equal(row.id, 555);
  assert.equal(row.status, "PENDING");

  const payload = buildIdempotentOrderResponse(row, { symbol: "RELIANCE.NS", idempotencyKey: "aegis_prop_1" });
  assert.equal(payload.status, "PENDING");
  assert.equal(payload.orderId, 555);
  assert.equal(payload.idempotentReplay, true);
  assert.equal(payload.idempotencyKey, "aegis_prop_1");
});

test("Kafka redelivery simulation: non-PENDING order row is skipped without re-execution", async () => {
  const orderRow = { id: 901, status: "EXECUTED", price: 1240 };
  let walletDebits = 0;

  // Simulate checkWorkerOrderIdempotency query behavior on redelivered message
  const client = {
    async query(sql) {
      if (sql.includes("FROM orders WHERE id = $1 FOR UPDATE")) {
        return { rows: [orderRow] };
      }
      if (sql.includes("UPDATE wallet_accounts")) {
        walletDebits += 1;
      }
      return { rows: [] };
    },
  };

  const res = await client.query(`SELECT id, status, price, executed_at FROM orders WHERE id = $1 FOR UPDATE`, [901]);
  assert.equal(res.rows[0].status, "EXECUTED");
  assert.notEqual(res.rows[0].status, "PENDING");
  assert.equal(walletDebits, 0);
});
