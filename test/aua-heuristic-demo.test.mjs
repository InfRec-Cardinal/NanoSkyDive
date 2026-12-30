import assert from "node:assert/strict";
import { test } from "node:test";
import { runDemo } from "../examples/nanoskydive/heuristics.mjs";

test("System 2 replaces pickup with delivery rules on the arm console and in the simulator", async () => {
  const { cua, rua } = await runDemo(() => {});
  assert.deepEqual(cua.receipts.map(r => r.action.name), Array(4).fill("click"));
  assert.deepEqual(rua.receipts.map(r => r.action.arguments.command), ["A", "Grip", "C", "Release"]);
  for (const { events } of [cua, rua]) {
    const routes = events.filter(e => e.type === "routing").map(e => e.candidateId);
    assert.deepEqual(routes, ["approach", "grip", "carry", "release", "verify"]);
    for (const status of ["created", "removed"]) {
      assert.deepEqual(events.filter(e => e.status === status).map(e => e.candidateId), routes);
    }
    const index = (status, id) => events.findIndex(e => e.status === status && e.candidateId === id);
    for (const [oldRule, nextRule] of [["grip", "carry"], ["release", "verify"]]) {
      assert.ok(index("completed", oldRule) < index("removed", oldRule));
      assert.ok(index("removed", oldRule) < index("completed", nextRule));
    }
  }
});
