// Replay one spoken command per episode. Only the final assertion uses the file's label.
import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { createAuaSession, createBrowserDriver, createNativePolicy, startVoice } from "../src/index.mjs";

const directory = process.argv[2] ?? "native/.runtime/holdout";
const files = (await readdir(directory).catch(error => {
  if (error.code === "ENOENT") return [];
  throw error;
})).filter(name => /-(red|blue)\.wav$/i.test(name)).sort();
if (!files.length) throw new Error(`No *-red.wav or *-blue.wav clips in ${directory}. On macOS run python3 native/make_speech.py "${directory}" --rates 187`);

function think({ observation: { state }, candidates }) {
  if (state.recent.length !== 1 || !state.recent[0].committed || candidates.some(c => c.kind === "heuristic")) return {};
  // Clicking swaps positions. Focus follows the first button, so locate its peer on the new screen.
  const other = state.targets.find(target => target.id !== state.focusedId);
  return { heuristics: { upsert: [
    { id: "peer", when: { target: other.label, state: { focusedId: state.focusedId } },
      action: { name: "click", arguments: {} }, maxUses: 1 },
    { id: "verify", when: { state: { focusedId: other.id } }, action: { name: "done", arguments: {} } },
  ] } };
}

async function check(page, native, wav) {
  const audio = [];
  const voice = await startVoice({ wav, asr: false, realtime: false, onAudio: chunk => audio.push(chunk) });
  await voice.done;
  await page.goto(new URL("../examples/nanoskydive/colors.html", import.meta.url).href);
  const routes = [], removed = [];
  const session = createAuaSession({
    driver: await createBrowserDriver(page), heuristics: true, maxSteps: 12, maxDurationMs: 6000,
    system0: [{ id: "native", policy: native }], system2: { think },
    onTransition(record) {
      if (record.type !== "step") return;
      if (record.step === 1) session.audio(Buffer.concat(audio));
      if (record.action.name !== "wait") routes.push([record.route.candidateId, record.action.name]);
    },
    onEvent(event) {
      if (event.type === "heuristic" && event.status === "removed") removed.push([event.candidateId, event.reason]);
    },
  });
  try {
    const result = await session.setGoal("Click the spoken color, then click the other button.");
    assert.equal(result.reason, "success", result.error?.message);
    assert.deepEqual(routes, [["native", "click"], ["peer", "click"], ["verify", "done"]]);
    assert.deepEqual(removed, [["peer", "max_uses"], ["verify", "episode_ended"]]);
    return await page.evaluate(() => hits);
  } finally {
    await session.close();
  }
}

let browser, passed = 0, clicks = 0;
const native = createNativePolicy();
try {
  assert.ok(await native.ready, "Set NANOSKYDIVE_PYTHON to a Python with native/requirements.txt installed.");
  browser = await chromium.launch({ channel: "chromium", executablePath: process.env.CHROMIUM_PATH });
  const page = await browser.newPage({ viewport: { width: 640, height: 320 } });
  for (const file of files) {
    try {
      const hits = await check(page, native, join(directory, file));
      clicks += hits.length;
      assert.deepEqual(hits, /-red\.wav$/i.test(file) ? ["red", "blue"] : ["blue", "red"]);
      passed++;
    } catch (error) {
      console.error(file, error.message);
      process.exitCode = 1;
    }
  }
  console.log(`Native → heuristic handoff: ${passed}/${files.length} passed, ${clicks} browser clicks`);
} finally {
  native.close();
  await browser?.close();
}
