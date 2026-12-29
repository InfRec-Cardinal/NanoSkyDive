// A real ranking and real browser dispatch with local S0 fixtures. No model endpoint.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createAuaSession, createBrowserDriver, createLabelPolicy, createRedBirdRouter } from "../src/index.mjs";

const models = { first: "gpt-6.1-sol", second: "qwen/qwen3.8-omni-flash" };
const rankings = [];
const router = await createRedBirdRouter({ root: process.argv[2], models,
  onRanking(result) { rankings.push(result); console.log("RedBird-2B", result); } });
let session, browser;
try {
  browser = await chromium.launch({ channel: "chromium", executablePath: process.env.CHROMIUM_PATH });
  const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
  await page.goto(new URL("../examples/nanoskydive/colors.html", import.meta.url).href);
  const selected = [];
  session = createAuaSession({
    driver: await createBrowserDriver(page),
    system0: Object.keys(models).map(id => ({ id, policy: createLabelPolicy() })),
    system1: router.route, maxSteps: 6, decisionTimeoutMs: 60000,
    onTransition(record) { if (record.type === "step") selected.push(record.route.candidateId); },
  });
  const result = await session.setGoal("Blue > Red > Blue");
  assert.equal(result.reason, "success", result.error?.message);
  assert.equal(rankings.length, 1);
  assert.ok(selected.every(id => id === rankings[0].candidateId));
  const hits = await page.evaluate(() => hits);
  assert.deepEqual(hits, ["blue", "red", "blue"]);
  console.log("Scripted S0 received the route. Chromium received", hits);
} finally {
  await session?.close();
  await browser?.close();
  router.close();
}
