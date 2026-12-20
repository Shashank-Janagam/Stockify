import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import express from "express";
import { registerChatSharing } from "../modules/ai/chatSharing.js";

// Exercise the actual HTTP handlers without connecting to an account or database.
async function fixture(t) {
  const chat = {
    uid: "owner", id: "demo", title: "Sample conversation",
    messages: [
      { role: "system", content: "internal" },
      { role: "user", content: "Show my orders", statuses: ["private"] },
      { role: "ai", content: 'Order summary\n```json\n{"status":"order_history","orders":[{"id":"123}"}]}\n```' },
      { role: "assistant", content: '{"status":"portfolio_allocation","private":true}' },
      { role: "ai", content: "unfinished", isStreaming: true },
    ],
  };
  const matches = filter => Object.entries(filter).every(([key, value]) =>
    value?.$exists === false ? !(key in chat) : value === chat[key]);
  const store = {
    async findOne(filter, { projection }) {
      if (!matches(filter)) return null;
      return structuredClone(Object.fromEntries(Object.entries(chat).filter(([key]) => projection[key])));
    },
    async updateOne(filter, update) {
      if (!matches(filter)) return { matchedCount: 0 };
      Object.assign(chat, update.$set);
      for (const key of Object.keys(update.$unset || {})) delete chat[key];
      return { matchedCount: 1 };
    },
  };
  const app = express();
  registerChatSharing(app, (req, res, next) => {
    req.user = { uid: req.get("test-user") };
    res.locals.firebaseVerified = req.get("test-verified") === "yes";
    next();
  }, () => store);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const base = "http://127.0.0.1:" + server.address().port + "/aegis";
  const manage = (method, uid = "owner", verified = "yes") =>
    fetch(base + "/conversations/demo/share", { method, headers: { "test-user": uid, "test-verified": verified } });
  return { chat, manage, read: token => fetch(base + "/shared/" + token) };
}

test("only a verified owner can create or revoke a link", async t => {
  const { manage, read, chat } = await fixture(t);
  for (const method of ["POST", "DELETE"]) {
    assert.equal((await manage(method, "owner", "no")).status, 401);
    assert.equal((await manage(method, "other")).status, 404);
  }
  assert.equal((await read("invalid")).status, 404);
  chat.messages = [];
  assert.equal((await manage("POST")).status, 400);
});

test("anonymous reads are limited to the original snapshot until revocation", async t => {
  const { chat, manage, read } = await fixture(t);
  const { token } = await (await manage("POST")).json();
  assert.match(token, /^[A-Za-z0-9_-]{32}$/);
  chat.title = "Later rename";
  chat.messages.push({ role: "user", content: "private follow-up" });
  assert.equal((await (await manage("POST")).json()).token, token);
  const result = await read(token);
  assert.equal(result.headers.get("cache-control"), "no-store");
  assert.deepEqual(await result.json(), {
    title: "Sample conversation",
    messages: [
      { role: "user", content: "Show my orders" },
      { role: "ai", content: "Order summary" },
      { role: "ai", content: "[Interactive card omitted]" },
    ],
  });
  assert.equal((await manage("DELETE")).status, 204);
  assert.equal((await read(token)).status, 404);
  assert.equal(chat.publicSnapshot, undefined);
  const next = await (await manage("POST")).json();
  assert.notEqual(next.token, token);
  assert.equal((await read(token)).status, 404);
});
