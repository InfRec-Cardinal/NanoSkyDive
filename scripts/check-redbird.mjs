// A real ranking and real browser dispatch with local S0 fixtures. No model endpoint.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createAuaSession, createBrowserDriver, createLabelPolicy, createRedBirdRouter } from "../src/index.mjs";

const models = { first: "gpt-6.1-sol", second: "qwen/qwen3.8-omni-flash" };
const rankings = [];
const profile = process.argv.includes("--profile");
const root = process.argv.slice(2).find(arg => arg !== "--profile");
const started = performance.now();
const router = await createRedBirdRouter({ root, models,
  onRanking(result) { rankings.push(result); console.log("RedBird-2B", result); } });
const loadMs = performance.now() - started;
let session, browser;
try {
  browser = await chromium.launch({ channel: "chromium", executablePath: process.env.CHROMIUM_PATH });
  const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
  await page.goto(new URL("../examples/nanoskydive/colors.html", import.meta.url).href);
  const selected = [], frames = [];
  let initial, firstMs;
  async function profileRoute(input) {
    if (input.step !== 0) {
      frames.push(input.observation.images);
      return router.route(input);
    }
    initial = input;
    const start = performance.now();
    const result = await router.route(input);
    firstMs = performance.now() - start;
    return result;
  }
  session = createAuaSession({
    driver: await createBrowserDriver(page),
    system0: Object.keys(models).map(id => ({ id, policy: createLabelPolicy() })),
    system1: profile ? profileRoute : router.route, maxSteps: 6, decisionTimeoutMs: 60000,
    onTransition(record) { if (record.type === "step") selected.push(record.route.candidateId); },
  });
  const result = await session.setGoal("Blue > Red > Blue");
  assert.equal(result.reason, "success", result.error?.message);
  assert.equal(rankings.length, 1);
  assert.ok(selected.every(id => id === rankings[0].candidateId));
  const hits = await page.evaluate(() => hits);
  assert.deepEqual(hits, ["blue", "red", "blue"]);
  console.log("Scripted S0 received the route. Chromium received", hits);
  if (profile) {
    // Replay only the three post-click images. Force a fresh ranking for
    // each while holding the rest of the initial request constant.
    assert.equal(frames.length, hits.length);
    const warmMs = [];
    for (const images of frames) {
      const start = performance.now();
      await router.route({ ...initial, signal: new AbortController().signal,
        observation: { ...initial.observation, images } });
      warmMs.push(Math.round(performance.now() - start));
    }
    console.log("RedBird timings (ms)", { loadMs: Math.round(loadMs), firstMs: Math.round(firstMs), warmMs });
  }
} finally {
  await session?.close();
  await browser?.close();
  router.close();
}
