import assert from "node:assert/strict";
import test from "node:test";
import {
  entryBlock,
  entryEvidence,
  parseCommand,
  policyChange,
  policyOf,
  validatePolicy,
  ist,
} from "../modules/agents/agentPolicy.js";
import { exitReason } from "../modules/agents/agentMarket.js";
import { fillChanges } from "../modules/agents/agentFills.js";
import { resolveUniverseSymbols } from "../modules/agents/universes.js";

const doc = {
  ...policyOf({ name: "Test" }),
  cashBalance: 95000,
  positions: [{ symbol: "TCS.NS", avgPrice: 100, quantity: 50 }],
  status: "running",
};
test("run changes preserve exits and cost, survive pause, revert on stop", () => {
  const run = {
    ...doc,
    ...policyChange(doc, { dailyLossLimitPct: 6, stopLossPct: 3, virtualCapital: 120000 }, "run").$set,
  };
  assert.equal(run.cashBalance, 115000);
  assert.equal(run.savedPolicy.stopLossPct, 2);
  assert.equal(exitReason(run, run.positions[0], 98), "Stop loss");
  assert.equal(exitReason(run, doc.positions[0], 98), null);
  const paused = { ...run, ...policyChange(run, {}, "default", "paused").$set };
  assert.equal(paused.savedPolicy.virtualCapital, 100000);
  const stopped = policyChange(paused, {}, "default", "stopped").$set;
  assert.equal(stopped.virtualCapital, 100000);
  assert.equal(stopped.cashBalance, 95000);
  assert.equal(stopped.savedPolicy, null);
  assert.throws(() => policyChange(paused, { stopLossPct: 1 }, "run"));
  assert.throws(() => policyChange(run, { virtualCapital: 1000 }, "default"));
  const saved = policyChange(run, { maxOrderAmount: 1234 }, "default").$set;
  assert.equal(saved.savedPolicy, null);
  assert.equal(saved.maxOrderAmount, 1234);
});
test("commands parse limits independently, reject unsafe edits", () => {
  assert.deepEqual(
    parseCommand(
      "Reduce my maximum order amount to ₹5,000 and pause new entries after two consecutive losses.",
    ),
    { maxOrderAmount: 5000, maxLosses: 2 },
  );
  assert.deepEqual(parseCommand("set stop loss 1% and daily loss limit 4%"), {
    stopLossPct: 1,
    dailyLossLimitPct: 4,
  });
  assert.deepEqual(parseCommand("switch to autonomous"), { autonomyLevel: "autonomous" });
  assert.throws(() => parseCommand("not autonomous"));
  for (const patch of [
    { unknown: 1 },
    { maxOpenPositions: 1.5 },
    { maxExposurePct: 50 },
    { stopLossPct: 0 },
    { virtualCapital: Infinity },
    { maxOrderAmount: -1 },
    { intervalMinutes: null },
    { startTime: "09:15" },
    { marketUniverse: "CUSTOM" },
  ])
    assert.throws(() => validatePolicy(policyOf(doc), patch));
});
test("custom entry universe excludes positions retained for monitoring", async () => {
  const agent = validatePolicy(policyOf(doc), { marketUniverse: "CUSTOM", symbols: "infy, INFY.NS, M&M" });
  assert.deepEqual(await resolveUniverseSymbols({ ...agent, positions: doc.positions }, false), [
    "INFY.NS",
    "M&M.NS",
  ]);
  assert.deepEqual(await resolveUniverseSymbols({ ...agent, positions: doc.positions }), [
    "INFY.NS",
    "M&M.NS",
    "TCS.NS",
  ]);
});
test("gates require every selected closed bar and honor IST hours and cooldown", () => {
  const agent = {
    entryFilter: "rsiBelow",
    rsiLevel: 50,
    confirmationBars: 2,
    startTime: "09:15",
    endTime: "15:00",
  };
  const bar = { rsi14: 49 };
  assert.ok(entryEvidence(agent, [bar, bar]));
  assert.ok(!entryEvidence(agent, [bar]));
  assert.ok(!entryEvidence(agent, [{ rsi14: 50 }, bar]));
  const open = Date.parse("2026-12-21T03:45:00Z");
  assert.ok(entryBlock(agent, open - 1));
  assert.equal(entryBlock(agent, open), "");
  assert.ok(entryBlock({ ...agent, lastFillAt: new Date(open), cooldownMinutes: 5 }, open + 60000));
  assert.ok(entryBlock({ ...agent, entriesPaused: true }, open));
});
test("trailing protection, loss streak and sell stats use confirmed fills", () => {
  const held = {
    ...doc.positions[0],
    highWater: 110,
    exitPolicy: { stopLossPct: 2, takeProfitPct: 20, trailingPct: 1 },
  };
  assert.equal(exitReason(doc, held, 109), null);
  assert.equal(exitReason(doc, held, 108.9), "Trailing stop");
  const pendingOrder = { side: "SELL", quantity: 50, symbol: "TCS.NS" };
  const result = fillChanges(
    { ...doc, pendingOrder, lossDay: ist().day, lossStreak: 1 },
    { ...pendingOrder, status: "EXECUTED", price: 98 },
  );
  assert.equal(result.closedSells, 1);
  assert.equal(result.winningSells, 0);
  assert.equal(result.lossStreak, 2);
  assert.ok(entryBlock({ ...result, maxLosses: 2 }));
});
