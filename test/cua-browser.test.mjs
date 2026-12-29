import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { createBrowserDriver } from "../src/cua/browser.mjs";

let browser;
before(async () => { browser = await chromium.launch({ channel: "chromium", executablePath: process.env.CHROMIUM_PATH }); });
after(async () => { await browser?.close(); });

async function fixture(t) {
  const page = await browser.newPage({ viewport: { width: 480, height: 300 }, deviceScaleFactor: 2 });
  t.after(() => page.close());
  await page.setContent(`
    <style>body {height: 900px} button {width: 100px; height: 60px}</style>
    <button><span>Forward</span></button><button disabled>Disable</button>
    <input aria-label="Goal">
    <canvas width="160" height="60"></canvas>
    <script>
      window.hits = [];
      document.onclick = e => hits.push([e.target.textContent, e.isTrusted]);
      document.onkeydown = e => window.lastKey = e.key;
      document.onmousemove = e => window.pointer = [e.clientX, e.clientY];
    </script>
  `);
  const driver = await createBrowserDriver(page);
  t.after(() => driver.close());
  const run = (frame, name, args, canCommit = () => true) =>
    driver.dispatch({ name, arguments: args }, { frame, canCommit });
  return { driver, page, run };
}

test("browser streams CSS-resolution JPEG and dispatches real pointer, text, key and wheel inputs", async (t) => {
  const { page, driver, run } = await fixture(t);
  const frame = await driver.capture();
  assert.ok(Buffer.isBuffer(frame.jpeg));
  assert.deepEqual(await page.evaluate(async (jpeg) => {
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(jpeg)], { type: "image/jpeg" }));
    return [bitmap.width, bitmap.height];
  }, [...frame.jpeg]), [480, 300]);
  assert.deepEqual(frame.targets.map(({ label }) => label), ["Forward", "Goal", ""]);
  const [button, input, canvas] = frame.targets;
  assert.equal(canvas.role, "canvas");
  assert.equal((await driver.capture()).targets[0].id, button.id);
  assert.ok((await run(frame, "move", button)).committed);
  assert.deepEqual(await page.evaluate(() => window.pointer), [button.x, button.y]);
  assert.ok((await run(frame, "click", button)).committed);
  assert.deepEqual(await page.evaluate(() => window.hits), [["Forward", true]]);
  assert.ok((await run(await driver.capture(), "click", input)).committed);
  assert.ok((await run(await driver.capture(), "type", { text: "向左" })).committed);
  assert.equal(await page.locator("input").inputValue(), "向左");
  assert.ok((await run(await driver.capture(), "press", { key: "Enter" })).committed);
  assert.equal(await page.evaluate(() => window.lastKey), "Enter");
  assert.ok((await run(await driver.capture(), "click", canvas)).committed);
  assert.ok((await run(await driver.capture(), "scroll", { dx: 0, dy: 100 })).committed);
  await page.waitForFunction(() => scrollY > 0);
  assert.equal((await run(frame, "move", button)).committed, false);
});

test("browser rejects replaced controls, relabelled actions and overlays before a click", async (t) => {
  const { driver, page, run } = await fixture(t);
  for (const mutate of [
    () => { const button = document.querySelector("button"); button.replaceWith(button.cloneNode(true)); },
    () => { document.querySelector("button").textContent = "Reverse"; },
    () => { document.body.insertAdjacentHTML("beforeend", '<div style="position:fixed;inset:0"></div>'); },
  ]) {
    const frame = await driver.capture();
    await page.evaluate(mutate);
    const result = await run(frame, "click", frame.targets[0]);
    assert.deepEqual(result, { committed: false, reason: "target-changed" });
  }
  assert.deepEqual(await page.evaluate(() => window.hits), []);
});

test("browser rejects changed focus, URL and same-URL document replacement", async (t) => {
  const { driver, page, run } = await fixture(t);
  const frame = await driver.capture();
  await page.locator("input").focus();
  assert.equal((await run(frame, "type", { text: "stale" })).reason, "focus-changed");
  assert.equal(await page.locator("input").inputValue(), "");
  const focused = await driver.capture();
  await page.evaluate(() => { location.assign("#new"); });
  assert.equal((await run(focused, "press", { key: "Enter" })).reason, "document-changed");
  const oldDocument = await driver.capture();
  await page.setContent("<button>Forward</button>");
  assert.equal((await run(oldDocument, "click", oldDocument.targets[0])).reason, "document-changed");
});

test("browser cannot click through a dismissed control to an underlying canvas", async (t) => {
  const { driver, page, run } = await fixture(t);
  await page.setContent(`
    <canvas width="400" height="240"></canvas>
    <button style="position:absolute;left:20px;top:20px">Close</button>
  `);
  const frame = await driver.capture();
  assert.equal(frame.targets.length, 2);
  await page.locator("button").evaluate(node => node.remove());
  const result = await run(frame, "click", frame.targets[1]);
  assert.deepEqual(result, { committed: false, reason: "target-changed" });
});

test("browser cancels a proposal while the live DOM read is in flight", async (t) => {
  const { driver, page, run } = await fixture(t);
  const frame = await driver.capture();
  let active = true;
  const pending = run(frame, "click", frame.targets[0], () => active);
  active = false;
  assert.deepEqual(await pending, { committed: false, reason: "cancelled" });
  assert.deepEqual(await page.evaluate(() => window.hits), []);
  await driver.close();
  assert.equal((await run(frame, "click", frame.targets[0])).committed, false);
  assert.equal(page.isClosed(), false);
});

test("browser recaptures after navigation destroys the reading context", async (t) => {
  const { driver, page } = await fixture(t);
  const first = await driver.capture();
  await page.exposeFunction("goToNext", async () => {
    await page.goto("data:text/html,<button>Arrived</button>");
  });
  // Hold the next DOM read across a real navigation without a timing sleep.
  const evaluate = page.evaluate.bind(page);
  page.evaluate = async () => {
    page.evaluate = evaluate;
    return evaluate(() => window.goToNext());
  };
  const second = await driver.capture();
  assert.notEqual(first.documentId, second.documentId);
  assert.equal(second.text, "Arrived");
  assert.equal(second.targets[0].label, "Arrived");
});

test("DOM-only capture follows moved controls and keeps the live target check", async t => {
  const { page } = await fixture(t);
  const driver = await createBrowserDriver(page, { pixels: false });
  t.after(() => driver.close());
  page.screenshot = () => assert.fail("this route needs no pixels");
  const first = await driver.capture();
  assert.equal(first.jpeg, undefined);
  const click = frame => driver.dispatch({ name: "click", arguments: frame.targets[0] },
    { frame, canCommit: () => true });
  await page.locator("button").first().evaluate(node => node.style.marginLeft = "110px");
  assert.equal((await click(first)).committed, false);
  assert.equal((await click(await driver.capture())).committed, true);
  assert.deepEqual(await page.evaluate(() => hits), [["Forward", true]]);
});
