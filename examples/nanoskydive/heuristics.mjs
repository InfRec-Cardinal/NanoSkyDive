// One task, two interfaces. The planner only sees what its current driver reports.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { createAuaSession, createBrowserDriver, createRuaDriver } from "../../src/index.mjs";
import { createTabletop, mountArm } from "./arm.mjs";

function readArm(state) {
  if (!state.screenText) return state;
  const [, arm, block, grip] = /Arm ([ABC]) · Block ([ABC]) · (Holding|Open)/.exec(state.screenText);
  return { arm, block, held: grip === "Holding" };
}

// Local System 2. Each phase produces independent rules that System 1 can
// select on later frames, even while the planner is busy with another request.
export function planTransfer({ observation, task, candidates }) {
  const { state } = observation;
  const { arm, block, held } = readArm(state);
  const destination = /to ([ABC])/.exec(task.instruction)[1];
  const confirmed = state.recent.at(-1)?.committed;
  const active = candidates.filter(c => c.kind === "heuristic").map(c => c.id);
  const at = (arm, block, held) => state.screenText
    ? { textIncludes: `Arm ${arm} · Block ${block} · ${held ? "Holding" : "Open"}` }
    : { state: { arm, block, held } };
  const rule = (id, when, command) => state.screenText
    ? { id, when: { ...when, target: command }, action: { name: "click", arguments: {} } }
    : { id, when, action: { name: "arm", arguments: { command } } };

  let upsert;
  if (!active.length) {
    upsert = [
      rule("approach", at(arm, block, false), block),
      rule("grip", at(block, block, false), "Grip"),
    ];
  } else if (confirmed && held && active.includes("grip")) {
    upsert = [
      rule("carry", at(arm, block, true), destination),
      rule("release", at(destination, destination, true), "Release"),
    ];
  } else if (confirmed && !held && block === destination && active.includes("release")) {
    upsert = [{ id: "verify", when: at(destination, destination, false), action: { name: "done", arguments: {} } }];
  } else return {};
  return { heuristics: { remove: active, upsert } };
}

async function transfer(driver, robot, log) {
  const events = [];
  const session = createAuaSession({
    driver, heuristics: true, frameIntervalMs: 20, maxSteps: 50, maxDurationMs: 10000,
    system0: [{ id: "observe", policy: { decide: () => ({ action: { name: "wait", arguments: {} } }) } }],
    thinkingSchedule: "after_dispatch",
    system2: {
      async think(input) {
        // Simulate planner latency without an API key. The fast loop keeps running.
        await delay(60, undefined, { signal: input.signal });
        return planTransfer(input);
      },
    },
    onEvent(event) {
      if (event.type === "heuristic") {
        const source = event.reason === "episode_ended" ? "cleanup" : "S2";
        log(`  ${source} · S0 ${event.status} ${event.candidateId}`);
      } else if (event.type === "routing" && event.status === "completed" && event.kind === "heuristic") {
        log(`  S1 → ${event.candidateId}${event.thinking ? "  (S2 thinking)" : ""}`);
      } else return;
      events.push(event);
    },
  });
  try {
    const result = await session.setGoal("Move block to C");
    assert.equal(result.reason, "success", result.error?.message);
    // Read the simulator directly only after the episode, to check the outcome.
    const { arm, block, held, moves } = (await robot.capture()).state;
    assert.deepEqual({ arm, block, held, moves }, { arm: "C", block: "C", held: false, moves: 4 });
    assert.equal(session.receipts.length, moves);
    assert.ok(session.receipts.every(r => r.committed));
    log(`  Block at ${block}, gripper open, ${moves} committed inputs.\n`);
    return { events, receipts: session.receipts };
  } finally {
    await session.close();
  }
}

export async function runDemo(log = console.log) {
  log("CUA · Chromium arm console");
  const browser = await chromium.launch({ channel: "chromium", executablePath: process.env.CHROMIUM_PATH });
  let consoleArm, cua;
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 744 } });
    consoleArm = await mountArm(page);
    cua = await transfer(await createBrowserDriver(page, { pixels: false }), consoleArm, log);
  } finally {
    await consoleArm?.close();
    await browser.close();
  }

  log("RUA · direct simulator commands");
  const robot = await createRuaDriver({ driver: createTabletop(), execute: true });
  const rua = await transfer(robot, robot, log);
  return { cua, rua };
}

if (import.meta.main) await runDemo();
