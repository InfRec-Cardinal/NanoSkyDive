// Local infrastructure benchmark. No display, LLM or network access required.
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright";
import { createAuaSession, createBrowserDriver, createLabelPolicy } from "../src/index.mjs";
import { runAsyncEpisode } from "../src/framework/async-runtime.mjs";

const rounds = Number(process.argv[2] ?? 3);
const clicks = 16;
const expected = Array.from({ length: clicks }, (_, i) => i % 3 ? "blue" : "red");
const viewport = { width: 1080, height: 760 };

function percentile(values, p) {
  const ordered = values.toSorted((a, b) => a - b);
  return +ordered[Math.ceil(ordered.length * p) - 1].toFixed(2);
}

async function trials(browser, pixels, delayMs) {
  const gaps = [], first = [], captures = [], dispatches = [];
  let bytes = 0, elapsed = 0;
  for (let i = 0; i < rounds; i++) {
    const page = await browser.newPage({ viewport });
    await page.goto(new URL("../examples/nanoskydive/colors.html", import.meta.url).href);
    const driver = await createBrowserDriver(page, { pixels });
    for (const [key, durations] of [["capture", captures], ["dispatch", dispatches]]) {
      const operation = driver[key];
      driver[key] = async (...args) => {
        const start = performance.now();
        const result = await operation(...args);
        durations.push(performance.now() - start);
        bytes += result.jpeg?.length ?? 0;
        return result;
      };
    }
    const policy = createLabelPolicy();
    const decide = policy.decide;
    policy.decide = async input => {
      if (pixels) assert.ok(input.observation.images[0].data.length);
      if (delayMs) await sleep(delayMs);
      return decide(input);
    };
    const times = [];
    const session = createAuaSession({
      driver, frameIntervalMs: 80, system0: [{ id: "controls", policy }],
      onEvent(e) { if (e.type === "receipt" && e.committed) times.push(performance.now()); },
    });
    try {
      const start = performance.now();
      const result = await session.setGoal(expected.join(" > "));
      elapsed += performance.now() - start;
      assert.equal(result.reason, "success", result.error?.message);
      assert.deepEqual(await page.evaluate(() => hits), expected);
      assert.equal(times.length, clicks);
      first.push(times[0] - start);
      gaps.push(...times.slice(1).map((at, n) => at - times[n]));
    } finally {
      await session.close();
      await page.close();
    }
  }
  return { pixels, delayMs, clicks: rounds * clicks, captures: captures.length, jpegBytes: bytes,
    firstMs: percentile(first, .5), intervalP50: percentile(gaps, .5), intervalP95: percentile(gaps, .95),
    captureP50: percentile(captures, .5), dispatchP50: percentile(dispatches, .5),
    meanEpisodeMs: +(elapsed / rounds).toFixed(2) };
}

// Cheap policies expose scheduler and accounting costs otherwise hidden by I/O.
async function scheduler(steps) {
  const action = { name: "tick", arguments: {} };
  const observation = { actions: [{ name: "tick" }] };
  const reply = () => ({ observation });
  let last;
  const result = await runAsyncEpisode({
    environment: { reset: reply, step: reply }, maxSteps: steps,
    system0: [{ id: "tick", policy: { decide: () => ({ action }) } }],
    system2: { think: () => ({ candidateId: "tick" }) },
    onTransition(r) { if (r.type === "step" && r.step === steps) last = performance.now(); },
  });
  assert.equal(result.steps, steps, result.error?.message);
  return { steps, plans: result.asyncMetrics.system2Calls, totalMs: +result.durationMs.toFixed(2),
    finalizeMs: +(performance.now() - last).toFixed(2) };
}

const browser = await chromium.launch({ channel: "chromium", executablePath: process.env.CHROMIUM_PATH });
try {
  console.log(JSON.stringify({ node: process.version, chromium: browser.version(), rounds, viewport }));
  for (const [pixels, delay] of [[false, 0], [true, 0], [true, 30]]) {
    console.log(JSON.stringify(await trials(browser, pixels, delay)));
  }
} finally {
  await browser.close();
}
for (const steps of [2000, 10000]) console.log(JSON.stringify(await scheduler(steps)));
