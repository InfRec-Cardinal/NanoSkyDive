import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createAuaSession, createBrowserDriver, createLabelPolicy } from "../src/index.mjs";
import { mountArm, createArmPolicy, armRoute } from "../examples/nanoskydive/arm.mjs";

let browser;
before(async () => { browser = await chromium.launch({ channel: "chromium", executablePath: process.env.CHROMIUM_PATH }); });
after(async () => { await browser?.close(); });

async function fixture(t, options) {
  const page = await browser.newPage({ viewport: { width: 1000, height: 744 } });
  const driver = await createBrowserDriver(page);
  await page.setContent(`<button>A</button><button>B</button>
    <script>window.hits=[]; document.onclick = e => hits.push(e.target.textContent)</script>`);
  const session = createAuaSession({
    driver, system0: [{ id: "controls", policy: createLabelPolicy() }],
    maxSteps: 12, maxDurationMs: 10000, frameIntervalMs: 15, ...options,
  });
  t.after(async () => { await session.close(); await page.close(); });
  return { driver, page, session };
}

test("a new goal invalidates an uncommitted real mouse click, even inside dispatch", async t => {
  const inside = Promise.withResolvers(), release = Promise.withResolvers();
  const { session, page, driver } = await fixture(t);
  const dispatch = driver.dispatch;
  driver.dispatch = async (...args) => {
    inside.resolve();
    await release.promise;
    return dispatch(...args);
  };
  const old = session.setGoal("A");
  await inside.promise;
  const next = session.setGoal("B");
  release.resolve();
  assert.equal((await old).reason, "cancelled");
  assert.equal((await next).reason, "success");
  assert.deepEqual(session.receipts.map(r => r.committed), [false, true]);
  assert.deepEqual(await page.evaluate(() => hits), ["B"]);
});

test("a committed action stays delivered when the next goal replaces it", async t => {
  const delivered = Promise.withResolvers();
  const { session, page } = await fixture(t, {
    onEvent(event) { if (event.type === "receipt" && event.committed) delivered.resolve(); },
  });
  const old = session.setGoal("A > A");
  await delivered.promise;
  const next = session.setGoal("B");
  assert.equal((await old).reason, "cancelled");
  assert.equal((await next).reason, "success");
  assert.deepEqual(await page.evaluate(() => hits), ["A", "B"]);
});

test("a planner can switch S0 after a move without consuming the following click", async t => {
  const { session, page } = await fixture(t, {
    system0: [{ id: "vision", policy: { decide: () => ({ action: { name: "move", arguments: { x: 1, y: 2 } } }) } },
      { id: "controls", policy: createLabelPolicy() }],
    system2: { think: () => ({ candidateId: "controls" }) },
  });
  const result = await session.setGoal("click B");
  assert.equal(result.reason, "success");
  assert.equal(result.asyncMetrics.routeChanges, 1);
  assert.deepEqual(session.receipts.map(r => r.action.name), ["move", "click"]);
  assert.deepEqual(await page.evaluate(() => hits), ["B"]);
});

test("CUA drives the robot entirely through its rendered operator console", async t => {
  const { session, page } = await fixture(t, {
    system0: [{ id: "arm-panel", policy: createArmPolicy() }, { id: "controls", policy: createLabelPolicy() }],
    system1: armRoute,
  });
  const arm = await mountArm(page);
  t.after(() => arm.close());
  const result = await session.setGoal("Move block to C");
  assert.equal(result.reason, "success");
  assert.equal(await page.locator("output").innerText(), "Arm C · Block C · Open");
  assert.equal((await arm.capture()).state.moves, 4);
  assert.deepEqual(session.receipts.map(r => r.action.name), Array(4).fill("click"));
});
