import assert from "node:assert/strict";
import { test } from "node:test";
import { browserActions, createAuaSession } from "../src/index.mjs";

const options = { heuristics: true, frameIntervalMs: 2, captureOnAction: true, maxSteps: 8, maxDurationMs: 5000 };
const finished = { action: { name: "done", arguments: {} } };
const press = key => ({ name: "press", arguments: { key } });

test("a text condition waits for observed text even when the goal names the expected result", async t => {
  const routes = [];
  let visible = false;
  const session = createAuaSession({
    ...options, mode: "sync",
    driver: {
      actions: browserActions,
      capture: () => visible ? { state: { screenText: "Finished" } } : {},
    },
    system0: [{ id: "observe", policy: { decide() {
      visible = true;
      return { action: { name: "wait" } };
    } } }],
    system2: { think: ({ step }) => step ? {} : { heuristics: { upsert: [
      { id: "verify", when: { textIncludes: "Finished" }, ...finished },
    ] } } },
    onTransition(record) { if (record.type === "step") routes.push(record.route.candidateId); },
  });
  t.after(() => session.close());
  assert.equal((await session.setGoal("Wait for Finished")).reason, "success");
  assert.deepEqual(routes, ["observe", "verify"]);
});

test("repeating the same S2 rule lets pending inputs commit without resetting the use limit", async t => {
  const keys = [];
  const session = createAuaSession({
    ...options,
    driver: {
      actions: browserActions, capture: () => ({ text: "Ready" }),
      dispatch(action) { keys.push(action.arguments.key); return { committed: true }; },
    },
    system0: [{ id: "observe", policy: { decide: () => keys.length ? finished : { action: { name: "wait" } } } }],
    system2: { think: ({ step }) => step >= 3 ? {} : { heuristics: { upsert: [
      { id: "advance", when: { textIncludes: "Ready" }, action: press("Tab"), maxUses: 2 },
    ] } } },
  });
  t.after(() => session.close());
  const result = await session.setGoal("Advance twice");
  assert.equal(result.reason, "success");
  assert.deepEqual(keys, ["Tab", "Tab"]);
  assert.equal(result.asyncMetrics.eventCounts["heuristic.created"], 1);
  assert.equal(result.asyncMetrics.eventCounts["heuristic.updated"] ?? 0, 0);
});

test("S0 follows a moving target while S2 is busy, then yields to S1's usual router", async t => {
  const clicks = [], fallbacks = [], planning = Promise.withResolvers();
  const session = createAuaSession({
    ...options, thinkingSchedule: "after_dispatch",
    driver: {
      actions: browserActions,
      capture: () => ({ targets: [{ label: "Next", x: 20 + clicks.length * 10, y: 12 }] }),
      dispatch(action) {
        clicks.push(action.arguments.x);
        if (clicks.length === 3) planning.resolve({ heuristics: { remove: ["advance"] } });
        return { committed: true };
      },
    },
    system0: [{ id: "vision", policy: { decide: () => clicks.length ? finished : { action: { name: "wait" } } } }],
    system1({ candidates }) {
      fallbacks.push(candidates.map(c => c.id));
      return { candidateId: "vision" };
    },
    system2: { think({ step, candidates }) {
      if (!step) return { heuristics: { upsert: [
        { id: "advance", when: { target: "Next" }, action: { name: "click", arguments: {} } },
      ] } };
      if (candidates.some(c => c.kind === "heuristic" && c.id === "advance")) return planning.promise;
      return {};
    } },
  });
  t.after(() => session.close());
  const result = await session.setGoal("Advance three times");
  assert.equal(result.reason, "success");
  assert.deepEqual(clicks, [20, 30, 40]);
  assert.ok(result.asyncMetrics.routedWhileThinking >= 2);
  assert.deepEqual(fallbacks, [["vision"], ["vision"]]);
});

test("priority, committed use limits and S2 replacement take effect between actions", async t => {
  const attempts = [], lifecycle = [];
  const rule = { id: "search", when: { textIncludes: "Ready", state: { active: true } }, action: press("Tab") };
  const session = createAuaSession({
    ...options, mode: "sync",
    driver: {
      actions: browserActions, capture: () => ({ text: "Ready", state: { active: true } }),
      dispatch(action) {
        attempts.push(action.arguments.key);
        return { committed: attempts.length !== 1 };
      },
    },
    system0: [{ id: "fallback", policy: { decide: () => finished } }],
    system2: { think({ step }) {
      if (step === 0) return { heuristics: { upsert: [
        rule, { ...rule, id: "confirm", priority: 10, maxUses: 1, action: press("Enter") },
      ] } };
      if (step === 3) return { heuristics: { upsert: [{ ...rule, action: press("Escape") }] } };
      if (step === 4) return { heuristics: { remove: ["search"] } };
      return {};
    } },
    onEvent(event) {
      if (event.type === "heuristic" && event.candidateId === rule.id) lifecycle.push(event.status);
    },
  });
  t.after(() => session.close());
  assert.equal((await session.setGoal("Confirm, search and close")).reason, "success");
  assert.deepEqual(attempts, ["Enter", "Enter", "Tab", "Escape"]);
  assert.deepEqual(lifecycle, ["created", "updated", "removed"]);
});

test("a replacement goal inherits neither active heuristics nor a late S2 update", async t => {
  const busy = Promise.withResolvers(), late = Promise.withResolvers();
  const rule = { id: "advance", when: { state: { ready: true } }, action: press("Enter") };
  const session = createAuaSession({
    ...options, mode: "sync",
    driver: {
      actions: browserActions, capture: () => ({ state: { ready: true } }),
      dispatch: () => ({ committed: true }),
    },
    system0: [{ id: "fallback", policy: { decide: () => finished } }],
    system2: { think({ instruction, step }) {
      if (instruction === "Hold") {
        late.resolve({ heuristics: { upsert: [{ ...rule, id: "late" }] } });
        return {};
      }
      if (!step) return { heuristics: { upsert: [rule] } };
      busy.resolve();
      return late.promise;
    } },
  });
  t.after(() => session.close());
  const first = session.setGoal("Advance");
  await Promise.race([busy.promise, first]);
  const second = await session.setGoal("Hold");
  assert.equal((await first).reason, "cancelled");
  assert.equal(second.reason, "success");
  assert.deepEqual(session.receipts.map(r => r.generation), [1]);
});

test("an S2 removal invalidates an uncommitted local controller input", async t => {
  const undo = Promise.withResolvers(), reviewed = Promise.withResolvers();
  const commits = [];
  const session = createAuaSession({
    ...options, thinkingSchedule: "after_dispatch",
    driver: {
      actions: browserActions, capture: () => ({ state: { heading: 15 } }),
      async dispatch(action, { canCommit }) {
        // The driver is still preparing the input when the planner changes course.
        undo.resolve({ heuristics: { remove: ["steer"] } });
        await reviewed.promise;
        if (!canCommit()) return { committed: false, reason: "superseded" };
        commits.push(action);
        return { committed: true };
      },
    },
    system0: [{ id: "fallback", policy: { decide: ({ step }) => step ? finished : { action: { name: "wait" } } } }],
    system2: { think({ step }) {
      if (step) return undo.promise;
      return { heuristics: { upsert: [{
        id: "steer", when: ({ observation }) => observation.state.heading > 0,
        action: ({ observation }) => press(observation.state.heading > 10 ? "Left" : "Up"),
      }] } };
    } },
    onEvent(event) {
      if (event.type === "thinking" && event.status === "completed" && event.sourceStep === 1) reviewed.resolve();
    },
  });
  t.after(() => session.close());
  const result = await session.setGoal("Steer");
  assert.equal(result.reason, "success");
  assert.equal(session.receipts[0].reason, "superseded");
  assert.deepEqual(commits, []);
});

test("a busy planner sees its last publication before planning another one-shot action", async t => {
  const release = Promise.withResolvers(), installed = Promise.withResolvers();
  const snapshots = [];
  const session = createAuaSession({
    ...options,
    driver: {
      actions: browserActions, capture: () => ({ text: "Ready" }),
      dispatch: () => ({ committed: true }),
    },
    system0: [{ id: "observe", policy: { async decide({ step }) {
      if (step === 1) { release.resolve(); await installed.promise; }
      return step < 2 ? { action: { name: "wait" } } : finished;
    } } }],
    system2: { async think({ candidates }) {
      snapshots.push(candidates.map(c => c.id));
      if (snapshots.length > 1) return {};
      await release.promise;
      return { heuristics: { upsert: [
        { id: "once", when: { textIncludes: "Ready" }, action: press("Enter"), maxUses: 1 },
      ] } };
    } },
    onEvent(event) {
      if (event.type === "thinking" && event.status === "completed") installed.resolve();
    },
  });
  t.after(() => session.close());
  const result = await session.setGoal("Confirm");
  assert.equal(result.reason, "success");
  assert.deepEqual(snapshots[1], ["observe", "once"]);
  assert.equal(session.receipts.length, 1);
});
