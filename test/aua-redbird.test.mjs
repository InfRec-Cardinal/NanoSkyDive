import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { redBirdRoute } from "../src/routers/redbird.mjs";

const models = { a: "gpt-6.1-sol", b: "qwen/qwen3.8-omni-flash" };
function request(step, options = {}) {
  return {
    instruction: "Open search", actions: [{ name: "click" }], step,
    signal: new AbortController().signal, candidates: [{ id: "a" }, { id: "b" }],
    observation: { state: { screenText: "Search" }, images: [{ data: "aW1n" }] },
    ...options,
  };
}
const choose = id => ({ selected_model: models[id], scores: { [models[id]]: 0.75 } });

test("RedBird sends goal and image, filters unavailable S0s and refuses invented labels", async () => {
  const route = redBirdRoute({ models, rank: async packet => {
    assert.equal(packet.frame, "aW1n");
    assert.equal(packet.task_text, "Open search");
    assert.deepEqual(packet.candidate_models, [models.b]);
    return choose("a");
  } });
  await assert.rejects(route(request(0, { candidates: [{ id: "b" }] })), /ineligible/);
  await assert.rejects(route(request(0, { candidates: [{ id: "unmapped" }] })), /No eligible/);
});

test("one RedBird refresh runs in parallel while the prior S0 keeps acting", async () => {
  const release = Promise.withResolvers();
  let calls = 0;
  const route = redBirdRoute({ models, refreshSteps: 2, rank: async () => ++calls === 1 ? choose("a") : release.promise });
  for (let i = 0; i < 5; i++) assert.equal((await route(request(i))).candidateId, "a");
  assert.equal(calls, 2);
  release.resolve(choose("b"));
  await tick();
  const next = await route(request(5, { advice: { candidateId: "b" } }));
  assert.equal(next.candidateId, "b");
  assert.equal(next.sourceStep, 2);
  assert.ok(next.usedAdvice);
});

test("a superseded ranking never changes a new goal, even with identical text", async () => {
  const release = Promise.withResolvers();
  const published = [];
  const old = new AbortController();
  let calls = 0;
  const route = redBirdRoute({
    models, rank: async () => ++calls === 1 ? release.promise : choose("b"),
    onRanking: result => published.push(result.candidateId),
  });
  const first = route(request(0, { signal: old.signal }));
  old.abort();
  assert.equal((await route(request(0))).candidateId, "b");
  release.resolve(choose("a"));
  await assert.rejects(first, { name: "AbortError" });
  assert.deepEqual(published, ["b"]);
});
