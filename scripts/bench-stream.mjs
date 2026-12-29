// Compare the two S0 JSON paths using identical local observations and SSE
// deltas. Timings cover HTTP and policy work, not model inference or capture.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { createAuaSession, createBrowserDriver, createChatPolicy } from "../src/index.mjs";

const { values } = parseArgs({ options: {
  samples: { type: "string", default: "20" }, "tail-ms": { type: "string", default: "40" },
} });
const samples = Number(values.samples), delay = Number(values["tail-ms"]);
assert.ok(Number.isInteger(samples) && samples > 0 && Number.isFinite(delay) && delay >= 0);

async function fixture() {
  const browser = await chromium.launch({ channel: "chromium", executablePath: process.env.CHROMIUM_PATH });
  let session, input;
  try {
    const page = await browser.newPage({ viewport: { width: 1080, height: 760 } });
    await page.setContent(`<style>body{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}
      button{height:66px;font-size:18px}</style>` + Array.from({ length: 24 }, (_, i) =>
      `<button onclick="this.style.background='#fca'">Item ${i + 1}</button>`).join(""));
    const policy = { decide({ observation, instruction, history, budget, actions, feedback, step }) {
      if (step === 8) {
        input = { observation, instruction, history, budget, actions, feedback };
        return { action: { name: "done", arguments: {} } };
      }
      const { x, y } = observation.state.targets[step];
      return { action: { name: "click", arguments: { x, y } } };
    } };
    session = createAuaSession({ driver: await createBrowserDriver(page), system0: [{ id: "buttons", policy }] });
    await session.setGoal("Select items 1 to 12 in order");
    assert.equal(input.history.filter(entry => entry.info.committed).length, 8);
    return input;
  } finally {
    await session?.close();
    await browser.close();
  }
}

const input = await fixture();
const { x, y } = input.observation.state.targets[8];
const sockets = new Set();
let tailMs, requestBytes, promptBytes;
const server = createServer(async (request, response) => {
  sockets.add(request.socket);
  let body = "";
  for await (const chunk of request) body += chunk;
  const payload = JSON.parse(body);
  requestBytes = Buffer.byteLength(body);
  promptBytes = Buffer.byteLength(payload.messages[1].content[0].text);
  response.writeHead(200, { "content-type": "text/event-stream" });
  const send = (content, finish_reason = null) =>
    response.write(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason }] })}\n\n`);
  await sleep(10);
  send('{"name":"click",');
  await sleep(5);
  send(`"arguments":{"x":${x},"y":${y}}`);
  await sleep(5);
  send("}");
  if (tailMs) await sleep(tailMs);
  send("", "stop");
  if (payload.stream_options?.include_usage) response.write('data: {"choices":[],"usage":{"total_tokens":256}}\n\n');
  response.end("data: [DONE]\n\n");
});

await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
try {
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  for (tailMs of new Set([0, delay])) {
    for (const fastActions of [false, true]) {
      const policy = createChatPolicy({ baseUrl, model: "fixture", mode: "json", fastActions });
      sockets.clear();
      const times = [];
      for (let i = 0; i < samples + 3; i++) {
        const start = performance.now();
        const { action } = await policy.decide(input);
        const elapsed = performance.now() - start;
        assert.deepEqual(action, { name: "click", arguments: { x, y } });
        if (i >= 3) times.push(elapsed);
      }
      times.sort((a, b) => a - b);
      const percentile = p => Number(times[Math.ceil(p * samples) - 1].toFixed(2));
      console.log(JSON.stringify({ fastActions, tailMs, samples, p50Ms: percentile(.5), p95Ms: percentile(.95),
        promptBytes, requestBytes, socketsIncludingWarmup: sockets.size }));
    }
  }
} finally {
  server.closeAllConnections();
  server.close();
}
