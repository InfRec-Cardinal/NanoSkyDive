import assert from "node:assert/strict";
import { test } from "node:test";
import { createAuaSession, createCommands, createRuaDriver } from "../src/index.mjs";
import { createTabletop } from "../examples/nanoskydive/arm.mjs";

const send = { name: "send", arguments: {} };
const done = { name: "done", arguments: {} };
const options = { frameIntervalMs: 2, maxDurationMs: 5000, maxSteps: 8 };

test("PCM and new frames reach the fast loop during dispatch with System 2 in flight", async t => {
  const thinking = Promise.withResolvers(), actionStarted = Promise.withResolvers();
  const observed = Promise.withResolvers(), release = Promise.withResolvers();
  const audio = [], frames = [], committed = [];
  let inside = false;
  const session = createAuaSession({
    ...options,
    driver: {
      actions: [{ name: "send" }],
      capture() { return {}; },
      async dispatch(action, { frame }) {
        if (!committed.length) {
          inside = true;
          actionStarted.resolve();
          await release.promise;
          inside = false;
        }
        committed.push(frame.sequence);
        return { committed: true };
      },
    },
    system0: [{ id: "fast", policy: { decide({ step, observation }) {
      audio.push(observation.frame.pcm);
      return { action: step < 3 ? send : done };
    } } }],
    system2: { think: () => thinking.promise },
    onEvent(event) {
      if (inside && event.type === "frame") {
        frames.push(event.sequence);
        if (frames.length === 2) observed.resolve();
      }
    },
  });
  t.after(() => { release.resolve(); thinking.resolve(); return session.close(); });
  const running = session.setGoal("act continuously");
  await actionStarted.promise;
  session.audio(Buffer.from([1, 2]));
  await observed.promise;
  session.audio(Buffer.from([3, 4]));
  release.resolve();
  const result = await running;
  assert.equal(result.reason, "success");
  assert.equal(result.asyncMetrics.system2Calls, 1);
  assert.equal(result.asyncMetrics.routedWhileThinking, 4);
  assert.equal(committed.length, 3);
  assert.ok(committed[0] < frames[0] && frames[1] < committed[1]);
  assert.deepEqual(audio, [Buffer.alloc(0), Buffer.from([1, 2, 3, 4]), Buffer.alloc(0), Buffer.alloc(0)]);
});

test("a late decision and late planner from a replaced goal cannot publish to its successor", async t => {
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const events = [];
  const session = createAuaSession({
    ...options,
    driver: { actions: [{ name: "send" }], capture: () => ({}), dispatch: () => ({ committed: true }) },
    system0: [{ id: "s0", policy: { async decide({ instruction }) {
      if (instruction === "old") { started.resolve(); await release.promise; return { action: send }; }
      return { action: done };
    } } }],
    system2: { async think() { await release.promise; return { candidateId: "s0" }; } },
    onEvent: event => events.push(event),
  });
  t.after(() => session.close());
  const old = session.setGoal("old");
  await started.promise;
  const next = await session.setGoal("new");
  release.resolve();
  assert.equal(next.reason, "success");
  assert.equal((await old).reason, "cancelled");
  assert.equal(session.receipts.length, 0);
  assert.ok(!events.some(e => e.type === "thinking" && e.status === "completed"));
});

test("late speech is discarded and identical partial/final commands run once", async t => {
  const texts = [], samples = [];
  const session = createAuaSession({
    ...options, driver: { actions: [], capture: () => ({}) },
    system0: [{ id: "s0", policy: { decide({ instruction, observation }) {
      texts.push(instruction);
      samples.push(observation.frame.pcm.length);
      return { action: done };
    } } }],
  });
  t.after(() => session.close());
  const finished = Promise.withResolvers();
  const commands = createCommands(session, { onResult: finished.resolve, partial: true });
  commands.onSpeechStart({ utterance: 1 });
  commands.onSpeechStart({ utterance: 2 });
  commands.onTranscript({ utterance: 1, text: "A", final: true });
  commands.onTranscript({ utterance: 2, text: "B", final: false });
  commands.onTranscript({ utterance: 2, text: "B。", final: true });
  assert.equal((await finished.promise).reason, "success");
  commands.onSpeechStart({ utterance: 3 });
  commands.input("stop");
  commands.onAudio(Buffer.from([1, 2]));
  commands.onTranscript({ utterance: 3, text: "C", final: true });
  await commands.input("D");
  assert.deepEqual(texts, ["B", "D"]);
  assert.deepEqual(samples, [0, 0]);
});

test("RUA accepts original REA robot actions and gets a fresh state through the same session", async t => {
  const driver = await createRuaDriver({ driver: createTabletop(), execute: true });
  const session = createAuaSession({
    ...options, driver,
    system0: [{ id: "direct", policy: { decide({ observation }) {
      return { action: observation.state.arm === "C" ? done : { name: "arm", arguments: { command: "C" } } };
    } } }],
  });
  t.after(() => session.close());
  const result = await session.setGoal("C");
  assert.equal(result.reason, "success");
  assert.equal(result.finalObservation.state.arm, "C");
  assert.equal(session.receipts.length, 1);
});

test("cancel on RUA calls stop even when step needs stop to return", { timeout: 5000 }, async t => {
  const moving = Promise.withResolvers(), stopped = Promise.withResolvers();
  const sample = { observation: { state: {}, actions: [{ name: "send" }] } };
  const driver = await createRuaDriver({ environment: {
    id: "mock", reset: () => sample,
    async step() { moving.resolve(); await stopped.promise; return sample; },
    stop() { stopped.resolve(); },
  } });
  const session = createAuaSession({ ...options, driver,
    system0: [{ id: "s0", policy: { decide: () => ({ action: send }) } }],
  });
  t.after(() => session.close());
  const result = session.setGoal("move");
  await moving.promise;
  session.stop();
  await stopped.promise;
  assert.equal((await result).reason, "cancelled");
});

test("a goal and its receipts request fresh captures without a background timer tick", async t => {
  let samples = 0, commits = 0;
  const seen = [];
  const session = createAuaSession({
    ...options, frameIntervalMs: 60000, captureOnAction: true,
    driver: {
      actions: [{ name: "send" }],
      capture() { samples++; return { state: { commits } }; },
      dispatch() { commits++; return { committed: true }; },
    },
    system0: [{ id: "s0", policy: { decide({ step, observation }) {
      seen.push(observation.state.commits);
      return { action: step < 2 ? send : done };
    } } }],
  });
  t.after(() => session.close());
  assert.equal(samples, 0);
  for (const goal of ["go", "resume"]) {
    assert.equal((await session.setGoal(goal)).reason, "success");
  }
  assert.equal(samples, 6);
  assert.deepEqual(seen, [0, 1, 2, 2, 3, 4]);
});

test("an in-flight capture started before a receipt cannot confirm the action", async t => {
  const busy = Promise.withResolvers(), finish = Promise.withResolvers();
  let pending = 0, maxPending = 0, sent = false, n = 0;
  const observed = [];
  const session = createAuaSession({
    ...options, captureOnAction: true,
    driver: {
      actions: [{ name: "send" }],
      async capture() {
        const sample = { state: { sent } };
        maxPending = Math.max(maxPending, ++pending);
        if (++n === 2) { busy.resolve(); await finish.promise; }
        pending--;
        return sample;
      },
      async dispatch() { await busy.promise; sent = true; return { committed: true }; },
    },
    onEvent(e) { if (e.type === "receipt") setImmediate(finish.resolve); },
    system0: [{ id: "s0", policy: { decide({ step, observation }) {
      observed.push(observation.state.sent);
      return { action: step === 0 ? send : done };
    } } }],
  });
  t.after(() => { finish.resolve(); return session.close(); });
  assert.equal((await session.setGoal("send")).reason, "success");
  assert.deepEqual(observed, [false, true]);
  assert.equal(maxPending, 1);
});

test("S0 gets the latest frame after slow routing, with each audio packet exactly once", async t => {
  const updated = Promise.withResolvers();
  let decision, dispatch, captures = 0;
  const audio = [];
  const session = createAuaSession({
    ...options,
    driver: {
      actions: [{ name: "send" }],
      capture() {
        // Enqueue before the sample timestamp. The frame event is already
        // after that point and can fall in the next millisecond.
        if (++captures === 1) session.audio(Buffer.from([1, 2]));
        if (captures === 2) session.audio(Buffer.from([3, 4]));
        return {};
      },
      dispatch(action, { frame }) { dispatch = frame.sequence; return { committed: true }; },
    },
    onEvent(event) {
      if (event.type === "frame" && event.sequence === 2) updated.resolve();
    },
    async system1({ step }) {
      if (!step) await updated.promise;
      return { candidateId: "s0" };
    },
    system0: [{ id: "s0", policy: { decide({ step, observation }) {
      audio.push([...observation.frame.pcm]);
      if (!step) decision = observation.frame.sequence;
      return { action: step ? done : send };
    } } }],
  });
  t.after(() => session.close());
  assert.equal((await session.setGoal("send")).reason, "success");
  assert.ok(decision >= 2);
  assert.equal(dispatch, decision);
  assert.deepEqual(audio, [[1, 2, 3, 4], []]);
});

test("immediate refresh yields to a queued stop even with a synchronous driver", async t => {
  const session = createAuaSession({
    ...options, captureOnAction: true,
    driver: {
      actions: [{ name: "send" }], capture: () => ({}),
      dispatch() { setImmediate(() => session.stop()); return { committed: true }; },
    },
    system0: [{ id: "s0", policy: { decide: () => ({ action: send }) } }],
  });
  t.after(() => session.close());
  assert.equal((await session.setGoal("go")).reason, "cancelled");
  assert.equal(session.receipts.length, 1);
});

test("a pushed frame can confirm a receipt even when capture was already listening", async t => {
  const listening = Promise.withResolvers(), frame = Promise.withResolvers();
  const seen = [];
  let n = 0;
  const session = createAuaSession({
    ...options,
    driver: {
      actions: [{ name: "send" }],
      async capture() {
        if (++n === 2) { listening.resolve(); return frame.promise; }
        return { appliedInputId: n === 1 ? 0 : 1, state: { n } };
      },
      async dispatch() { await listening.promise; return { committed: true, inputId: 1 }; },
    },
    onEvent(event) {
      if (event.type === "receipt") setImmediate(() => frame.resolve({ appliedInputId: 1, state: { n: 2 } }));
    },
    system0: [{ id: "s0", policy: { decide({ step, observation }) {
      seen.push(observation.state.n);
      return { action: step ? done : send };
    } } }],
  });
  t.after(() => { frame.resolve({}); return session.close(); });
  assert.equal((await session.setGoal("send")).reason, "success");
  assert.deepEqual(seen, [1, 2]);
});
