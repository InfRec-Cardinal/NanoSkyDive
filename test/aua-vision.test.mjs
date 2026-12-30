import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

// Hold the slow HTTP response until we receive a second fast model request.
// Verifies the CLI and both REA chat adapters without contacting an external model.
test("vision and planner receive real frames concurrently via streaming chat", { timeout: 20000 }, async t => {
  let slow, fast = 0, overlap = false;
  const images = [];
  function reply(response, action) {
    const data = { choices: [{ delta: { content: JSON.stringify(action) } }] };
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end("data: " + JSON.stringify(data) + "\n\ndata: [DONE]\n\n");
  }
  const server = createServer(async (request, response) => {
    let input = "";
    for await (const chunk of request) input += chunk;
    const { messages, model } = JSON.parse(input);
    images.push(messages.at(-1).content.find(item => item.type === "image_url")?.image_url.url);
    if (model === "planner") { slow = response; return; }
    fast++;
    if (fast === 2 && slow) {
      overlap = true;
      reply(slow, { name: "recommend_controller", arguments: { candidateId: "vision", directive: "Check the next frame" } });
    }
    const points = [[270, 190], [270, 570]];
    const point = points[fast - 1];
    reply(response, point ? { name: "click", arguments: { x: point[0], y: point[1] } } : { name: "done", arguments: {} });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { stdout } = await promisify(execFile)(process.execPath,
    ["scripts/nanoskydive.mjs", "--model", "fast", "--planner", "planner", "--goal", "Select red then blue"],
    { env: { ...process.env, REA_API_KEY: "", REA_BASE_URL: "http://127.0.0.1:" + server.address().port + "/v1" }, timeout: 15000 });
  assert.match(stdout, /Browser received \[ 'red', 'blue' \]/);
  assert.ok(overlap);
  assert.equal(images.length, 4);
  assert.ok(images.every(url => url?.startsWith("data:image/jpeg;base64,")));
  assert.notEqual(images[2], images[0]);
});

test("RedB S1 controls the actual chat deployment through the CLI", { timeout: 20000 }, async t => {
  const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const folder = await mkdtemp(join(tmpdir(), "s1-test-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  // Tiny substitute for the external release package. demo:redb tests the real weights.
  await writeFile(join(folder, "redbird.py"), `
class RedBird:
    model_ids = ["a", "b"]
    def __init__(self, root, device): pass
    def route(self, task_text, candidate_models, images, **kwargs):
        assert task_text == "Blue" and candidate_models == ["a", "b"]
        assert images[0].read(2) == bytes([255, 216])
        return dict(selected_model="b", scores=dict(b=0.7, a=0.4))
`);
  const calls = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    calls.push(JSON.parse(body).model);
    const action = calls.length === 1 ? { name: "click", arguments: { x: 810, y: 570 } } : { name: "done", arguments: {} };
    const data = { choices: [{ delta: { content: JSON.stringify(action) } }] };
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end("data: " + JSON.stringify(data) + "\n\ndata: [DONE]\n\n");
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { stdout } = await promisify(execFile)(process.execPath,
    ["scripts/nanoskydive.mjs", "--redb", folder,
      "--model", "a=one,b=two", "--goal", "Blue"],
    { env: { ...process.env, REA_API_KEY: "", REA_BASE_URL: "http://127.0.0.1:" + server.address().port + "/v1" }, timeout: 15000 });
  assert.match(stdout, /Browser received \[ 'blue' \]/);
  assert.match(stdout, /RedB \{/);
  assert.deepEqual(calls, ["two", "two"]);
});
