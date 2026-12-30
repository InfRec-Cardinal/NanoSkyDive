import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setImmediate as tick, setTimeout as sleep } from "node:timers/promises";
import { createRedBRouter, redBRoute } from "../src/routers/redb.mjs";

test("RedB SDK and previous package imports share one router", async () => {
  const sdk = await import("nanoskydive");
  const current = await import("nanoskydive/routers/redb");
  const previous = await import("nanoskydive/routers/redbird");
  assert.equal(sdk.createRedBRouter, current.default);
  assert.equal(sdk.createRedBirdRouter, current.default);
  assert.equal(previous.createRedBirdRouter, current.default);
  assert.equal(previous.redBirdRoute, current.redBRoute);
});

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

test("RedB sends goal and image, filters unavailable S0s and refuses invented labels", async () => {
  const route = redBRoute({ models, rank: async packet => {
    assert.equal(packet.frame, "aW1n");
    assert.equal(packet.task_text, "Open search");
    assert.deepEqual(packet.candidate_models, [models.b]);
    return choose("a");
  } });
  await assert.rejects(route(request(0, { candidates: [{ id: "b" }] })), /ineligible/);
  await assert.rejects(route(request(0, { candidates: [{ id: "unmapped" }] })), /No eligible/);
});

test("one RedB refresh runs in parallel while the prior S0 keeps acting", async () => {
  const release = Promise.withResolvers();
  let calls = 0;
  const route = redBRoute({ models, refreshSteps: 2, rank: async () => ++calls === 1 ? choose("a") : release.promise });
  for (let i = 0; i < 5; i++) {
    assert.equal((await route(request(i, { feedback: { progress: i } }))).candidateId, "a");
  }
  assert.equal(calls, 2);
  release.resolve(choose("b"));
  await tick();
  const next = await route(request(5, { advice: { candidateId: "b" } }));
  assert.equal(next.candidateId, "b");
  assert.equal(next.sourceStep, 2);
  assert.ok(next.usedAdvice);
});

test("unchanged RedB refreshes reuse only a matching request from this goal", async () => {
  const scored = [];
  const route = redBRoute({
    models, refreshSteps: 1, rank: async () => choose("a"),
    onRanking: result => scored.push(result.sourceStep),
  });
  const page = { observation: { state: { screenText: "Search" }, images: [{ data: "bmV3" }] } };
  const update = { ...page, feedback: { committed: false } };
  for (const [step, options] of [[0], [1], [2, page], [3, update], [4, update], [0, update]]) {
    await route(request(step, options));
    await tick();
  }
  assert.deepEqual(scored, [0, 2, 3, 0]);
});

test("a superseded ranking never changes a new goal, even with identical text", async () => {
  const release = Promise.withResolvers();
  const published = [];
  const old = new AbortController();
  let calls = 0;
  const route = redBRoute({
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

test("a goal change interrupts an active RedB block and reuses the same worker", { timeout: 10000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "redb-cancel-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "redbird.py"), `
import time
from types import SimpleNamespace as Obj

class RedBird:
    model_ids = ["a", "b"]
    def __init__(self, root, device):
        self.marker = root / "started"
        model = Obj(visual=Obj(blocks=[]), language_model=Obj(layers=[self]))
        self.encoder = Obj(get_base_model=lambda: Obj(model=model))
        self.interrupted = False
    def register_forward_pre_hook(self, check):
        self.check = check
    def route(self, task_text, **kwargs):
        if task_text == "old":
            self.marker.touch()
            try:
                while True:
                    self.check()
                    time.sleep(0.01)
            except InterruptedError:
                self.interrupted = True
                raise
        assert self.interrupted
        return dict(selected_model="b", scores=dict(b=0.7, a=0.4))
`);
  const router = await createRedBRouter({ root, models: { a: "a", b: "b" } });
  t.after(router.close);
  const old = router.route(request(0, { instruction: "old" }));
  while (!existsSync(join(root, "started"))) await sleep(10, null, { signal: t.signal });
  const cancelled = assert.rejects(old, { name: "AbortError" });
  const current = await router.route(request(0, { instruction: "new" }));
  await cancelled;
  assert.equal(current.candidateId, "b");
});
