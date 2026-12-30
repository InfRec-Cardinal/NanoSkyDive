import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import test from "node:test";
import { promisify } from "node:util";

import { browserActions, createChatThinker } from "../src/index.mjs";

const rule = {
  id: "select-blue", when: { target: "Blue" },
  action: { name: "click", arguments: {} }, maxUses: 1,
};
const install = { name: "update_heuristics", arguments: { upsert: [rule] } };
const advise = { name: "recommend_controller", arguments: { candidateId: "vision", directive: "Verify the selection." } };

async function localChat(t, answer) {
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const input = JSON.parse(body);
    const content = JSON.stringify(answer(input, input.messages.at(-1).content[0].text));
    const delta = input.tools ? { tool_calls: [{ function: { name: "take_action", arguments: content } }] } : { content };
    const data = { choices: [{ delta }], usage: { completion_tokens: 10 } };
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(`data: ${JSON.stringify(data)}\n\ndata: [DONE]\n\n`);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}/v1`;
}

test("chat S2 sees available actions and active rules and can create, retire or recommend", async t => {
  const remove = { name: "update_heuristics", arguments: { remove: [rule.id] } };
  const replies = [install, remove, advise, advise];
  const requests = [];
  const baseUrl = await localChat(t, (body, prompt) => {
    requests.push({ prompt, names: body.tools[0].function.parameters.properties.name.enum });
    return replies.shift();
  });
  const config = { model: "planner", baseUrl };
  const thinker = createChatThinker({ ...config, heuristics: true });
  const input = {
    candidates: [{ id: "vision" }], instruction: "Select Blue",
    observation: { state: { targets: [{ label: "Blue" }] }, actions: browserActions },
  };
  const result = await thinker.think(input);
  assert.deepEqual(result.heuristics, install.arguments);
  assert.equal(result.usage.completion_tokens, 10);
  assert.deepEqual(requests[0].names, ["recommend_controller", "update_heuristics"]);
  assert.match(requests[0].prompt, /Click a visible control/);
  const active = { id: rule.id, kind: "heuristic", description: "Click the Blue target once" };
  const next = await thinker.think({ ...input, candidates: [...input.candidates, active],
    history: [{ step: 1, route: { candidateId: active.id }, action: rule.action, info: { committed: false } }],
  });
  assert.deepEqual(next.heuristics, remove.arguments);
  assert.ok(requests[1].prompt.includes(active.description));
  assert.match(requests[1].prompt, /Recent controllers: .*"candidateId":"select-blue".*"committed":false/);
  assert.equal((await thinker.think(input)).candidateId, "vision");
  await createChatThinker(config).think(input);
  assert.deepEqual(requests[3].names, ["recommend_controller"]);
});

test("CLI chat planner installs a local rule for a moving browser target", async t => {
  let plans = 0;
  const baseUrl = await localChat(t, ({ model }, prompt) => {
    if (model === "planner") return ++plans === 1 ? install : advise;
    const current = JSON.parse(prompt.split("Current observation: ")[1].split("\n\n")[0]);
    const hits = current.state.recent.filter(receipt => receipt.committed).length;
    // The first click swaps Red and Blue. Only the generated S0 can select Blue.
    if (!hits) return { name: "click", arguments: { x: 270, y: 190 } };
    return { name: hits === 1 ? "wait" : "done", arguments: {} };
  });
  const { stdout } = await promisify(execFile)(process.execPath,
    ["scripts/nanoskydive.mjs", "--heuristics", "--planner", "planner", "--model", "fast",
      "--goal", "Select Red then Blue", "--steps", "12"],
    { env: { ...process.env, REA_API_KEY: "", REA_BASE_URL: baseUrl }, timeout: 15000 });
  assert.match(stdout, /Heuristic created select-blue/);
  assert.match(stdout, /Heuristic removed select-blue max_uses/);
  assert.match(stdout, /Browser received \[ 'red', 'blue' \]/);
});
