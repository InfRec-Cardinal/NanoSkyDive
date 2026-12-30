// One real S2 request per goal. Only a generated controller can send a click.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createAuaSession, createBrowserDriver, createChatThinker } from "../src/index.mjs";

const model = process.argv[2];
const { REA_BASE_URL: baseUrl, REA_API_KEY: apiKey } = process.env;
if (!model || !baseUrl) throw Error("Set REA_BASE_URL and run npm run test:planner -- MODEL");
const planner = createChatThinker({ model, baseUrl, apiKey, mode: "json", heuristics: true });

async function check(page, color) {
  await page.goto(new URL("../examples/nanoskydive/colors.html", import.meta.url).href);
  const driver = await createBrowserDriver(page);
  const capture = driver.capture;
  let initialX;
  driver.capture = async options => {
    const frame = await capture(options);
    if (initialX == null) {
      initialX = frame.targets.find(target => target.label === color).x;
      // S2 sees the original positions. Every subsequent frame shows the new ones.
      await page.evaluate(() => {
        document.querySelector("#red").style.left = "62.5vw";
        document.querySelector("#blue").style.left = "12.5vw";
      });
    }
    return frame;
  };
  let failure;
  const clicks = [], retired = [];
  const session = createAuaSession({
    driver, heuristics: true, system2: planner, frameIntervalMs: 150,
    // Give one planning turn the full episode. Idle frames are the only other steps.
    thinkEverySteps: 200, maxAdviceAgeSteps: 200, maxSteps: 200,
    system0: [{ id: "observe", policy: { decide: ({ thinking }) => ({
      action: { name: thinking ? "wait" : "done" },
    }) } }],
    onTransition(record) {
      if (record.action?.name === "click") clicks.push(record);
    },
    onEvent(event) {
      if (event.error) failure = event.error;
      if (event.type === "heuristic" && event.reason === "max_uses") retired.push(event.candidateId);
    },
  });
  try {
    const result = await session.setGoal(`Use update_heuristics to create a one-use click rule for the ${color} button. Bind the rule to the visible label. The observe controller can only wait or finish.`);
    assert.equal(result.reason, "success", result.error?.message);
    assert.equal(clicks.length, 1, failure ?? "Expected one click from the planner's rule");
    const [click] = clicks;
    assert.equal(click.route.kind, "heuristic");
    assert.notEqual(click.action.arguments.x, initialX);
    assert.deepEqual(retired, [click.route.candidateId]);
    assert.deepEqual(await page.evaluate(() => hits), [color.toLowerCase()]);
    console.log(`${color} passed, ${click.route.candidateId} clicked at x=${click.action.arguments.x} after moving from x=${initialX}`);
  } finally {
    await session.close();
  }
}

const browser = await chromium.launch({ channel: "chromium", executablePath: process.env.CHROMIUM_PATH });
try {
  const page = await browser.newPage({ viewport: { width: 640, height: 320 } });
  for (const color of ["Blue", "Red"]) await check(page, color);
} finally {
  await browser.close();
}
