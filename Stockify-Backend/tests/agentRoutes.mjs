import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { ObjectId } from "mongodb";
import express from "express";
import { once } from "node:events";

const agents = [];
const orders = [];
const match = (doc, q) =>
  (!q.userId || doc.userId === q.userId) && (!q._id || String(doc._id) === String(q._id));
const db = {
  collection(name) {
    if (name === "aegis_agents")
      return {
        insertOne: async (doc) => {
          agents.push(doc);
          return { insertedId: new ObjectId() };
        },
        findOne: async (q) => agents.find((a) => match(a, q)),
        find: (q) => ({ toArray: async () => agents.filter((a) => match(a, q)) }),
        updateOne: async (q, u) => {
          const a = agents.find((d) => match(d, q) && d.updatedAt === q.updatedAt);
          if (!a) return { modifiedCount: 0 };
          Object.assign(a, u.$set);
          return { modifiedCount: 1 };
        },
      };
    return { insertOne: async () => {}, updateMany: async () => {} };
  },
};
mock.module("../db/mongo.js", { namedExports: { getDb: () => db } });
mock.module("../Middleware/requireAuth.js", {
  defaultExport: (req, res, next) => {
    req.user = { uid: "owner" };
    next();
  },
});
mock.module("../modules/agents/executionHealth.js", { namedExports: { executionIssue: () => null } });
mock.module("../modules/agents/agentBudget.js", { namedExports: { availableWallet: async () => 1000 } });
mock.module("../modules/agents/agentOrders.js", {
  namedExports: { submitAgentOrder: async (...args) => orders.push(args), reconcile: async () => {} },
});
mock.module("../modules/agents/agentCycle.js", { namedExports: { runCycle: async () => {} } });
mock.module("../modules/websocket/upstoxFeed.service.js", { namedExports: { upstoxFeedService: {} } });
const router = (await import("../modules/agents/agent.routes.js")).default;
test("authenticated agent creation, preview, versioning, exit confirmation and emergency stop", async (t) => {
  const app = express();
  app.use(express.json(), router);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  async function send(path, body, method = "POST", status = 200) {
    const res = await fetch("http://127.0.0.1:" + server.address().port + "/" + path, {
      method,
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    });
    const data = await res.json();
    assert.equal(res.status, status, JSON.stringify(data));
    return data;
  }
  const { agent } = await send("", { name: "Nifty", virtualCapital: 50000 }, "POST", 201);
  assert.equal(agent.autonomyLevel, "user_approval");
  const doc = agents[0];
  const { preview } = await send(agent.id + "/command", { prompt: "set max order to 3000" });
  assert.equal(preview.maxOrderAmount, 3000);
  assert.equal(doc.maxOrderAmount, 0);
  await send(agent.id, { ...preview }, "PATCH", 409);
  await send(agent.id, { ...preview, scope: "run", version: 1 }, "PATCH");
  await send(agent.id, { maxOrderAmount: 8000, version: 1 }, "PATCH", 409);
  assert.equal(doc.maxOrderAmount, 3000);
  await send(agent.id + "/status", { entriesPaused: true }, "PATCH");
  assert.ok(doc.entriesPaused && doc.status === "running");
  doc.positions = [{ symbol: "INFY.NS", quantity: 1, avgPrice: 500 }];
  const exit = await send(agent.id + "/command", { prompt: "exit all" });
  assert.equal(orders.length, 0);
  await send(agent.id + "/command", { prompt: "exit all", confirm: true }, "POST", 409);
  await send(agent.id + "/command", { prompt: "exit all", confirm: exit.orders, version: exit.version });
  assert.equal(orders.length, 1);
  const other = { ...doc, _id: new ObjectId(), userId: "other" };
  agents.push(other);
  await send(other._id, { maxOrderAmount: 500 }, "PATCH", 404);
  await send("emergency-stop", { confirm: true });
  assert.equal(doc.status, "stopped");
  assert.equal(doc.maxOrderAmount, 0);
  assert.equal(other.status, "running");
  assert.equal(orders.length, 1);
});
