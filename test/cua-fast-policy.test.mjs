import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";

import { browserActions as actions } from "../src/cua/actions.mjs";
import { buildDecisionPrompt, createChatPolicy } from "../src/framework/policy.mjs";

async function fixture(t, reply) {
  const server = createServer(async (request, response) => {
    let payload = "";
    for await (const chunk of request) payload += chunk;
    response.writeHead(200, { "content-type": "text/event-stream" });
    const send = (content, finish_reason = null) =>
      response.write(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason }] })}\n\n`);
    reply({ input: JSON.parse(payload), send, response });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return createChatPolicy({
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: "vision", mode: "json", fastActions: true,
  });
}

test("fast JSON waits for the complete object but does not wait for the SSE tail", async t => {
  let last;
  const policy = await fixture(t, stream => {
    last = stream;
    stream.send('{"name":"type","arguments":{"text":"first }');
    stream.send(' and last"}');
    stream.send(',"notes":"ok"}');
    // Hold the stream open until after the policy returns.
  });
  const result = await policy.decide({ actions, budget: { decisionMs: 3000 } });
  assert.deepEqual(result.action, { name: "type", arguments: { text: "first } and last" } });
  assert.equal(result.notes, "ok");
  assert.equal(result.usage, null);
  assert.equal(last.input.stream_options, undefined);
  last.response.end("data: [DONE]\n\n");
});

test("fast JSON rejects invalid arguments, incomplete decisions and explicit output limits", async t => {
  const replies = [
    ['{"name":"click","arguments":{"x":1}}', null],
    ['{"name":"click","arguments":{"x":1,"y":2}', "stop"],
    ['{"name":"done","arguments":{"x":1}}', null],
    ['{"name":"wait","arguments":{"text":"ignored"}}', null],
    ['{"name":"click","arguments":{"x":1,"y":2}}', "length"],
  ];
  const policy = await fixture(t, ({ send, response }) => {
    send(...replies.shift());
    response.end("data: [DONE]\n\n");
  });
  const controls = [...actions, { name: "done" }, { name: "wait" }];
  while (replies.length) {
    const code = replies[0][1] === "length" ? "output_limit" : "invalid_action";
    await assert.rejects(policy.decide({ actions: controls }), { code });
  }
});

test("held SSE tails are released even if the provider never ends its replies", { timeout: 4000 }, async t => {
  const closed = [];
  const policy = await fixture(t, ({ send, response }) => {
    closed.push(new Promise(resolve => response.on("close", resolve)));
    send('{"name":"wait","arguments":{}}');
  });
  for (let i = 0; i < 5; i++) {
    const result = await policy.decide({ actions: [{ name: "wait" }] });
    assert.equal(result.action.name, "wait");
  }
  await Promise.all(closed);
});

test("cancelling an unfinished fast decision closes its stream", { timeout: 4000 }, async t => {
  const start = Promise.withResolvers(), closed = Promise.withResolvers();
  const policy = await fixture(t, ({ send, response }) => {
    response.on("close", closed.resolve);
    send('{"name":"click","arguments":{"x":1,"y":2}');
    start.resolve();
  });
  const controller = new AbortController();
  const pending = policy.decide({ actions, signal: controller.signal });
  await start.promise;
  controller.abort(new Error("retargeted"));
  await assert.rejects(pending, /retargeted/);
  await closed.promise;
});

test("fast history references exact repeats inside its window and retains current and changed controls", () => {
  const view = (id, x) => ({ id, state: { screenText: "choose", targets: [{ x, label: "Blue" }] } });
  const a = view("a", 1), b = view("b", 1), c = view("c", 2);
  const history = [{ step: 1, observation: a, nextObservation: b }, { step: 2, observation: { ...b }, nextObservation: c }];
  const input = { actions, observation: c, history, fastActions: true };
  const prompt = buildDecisionPrompt(input);
  const recent = text => JSON.parse(text.split("Recent transitions: ")[1].split("\n\n")[0]);
  const [first, second] = recent(prompt);
  assert.deepEqual(first.nextObservation.state.targets, { sameAs: "a" });
  assert.deepEqual(second.observation.state, { sameAs: "b" });
  assert.deepEqual(second.nextObservation.state.targets, c.state.targets);
  assert.ok(prompt.includes("Current observation: " + JSON.stringify(c)));
  assert.deepEqual(recent(buildDecisionPrompt({ ...input, historyLimit: 1 }))[0].observation, b);
  const next = buildDecisionPrompt({ ...input, budget: { stepsRemaining: 3 }, observation: view("d", 5) });
  assert.equal(next.split("Remaining budget:")[0], prompt.split("Remaining budget:")[0]);
});
