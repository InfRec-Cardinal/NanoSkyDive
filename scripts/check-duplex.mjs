// End-to-end acceptance with real Chromium, REA, PCM replay and the learned policy.
// Generate the two spoken words locally on macOS or supply a prerecorded sequence.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { createAuaSession, createBrowserDriver, createLabelPolicy, createNativePolicy, startVoice } from "../src/index.mjs";

const words = ["blue", "red", "red", "blue", "red", "blue"];
const python = process.env.NANOSKYDIVE_PYTHON ?? "python3";
const temp = await mkdtemp(join(tmpdir(), "nanoskydive-"));
const wav = process.argv[2] ?? join(temp, "sequence.wav");
let browser, session, native, voice;
const release = Promise.withResolvers();
const slow = Promise.withResolvers();
try {
  if (!process.argv[2]) {
    execFileSync(python, ["-c", `
import sys, wave
from pathlib import Path
from native.make_speech import synthesize
path = Path(sys.argv[1])
with wave.open(str(path), "wb") as out:
    out.setparams((1, 2, 16000, 0, "NONE", ""))
    for word in sys.argv[2:]:
        with wave.open(str(synthesize(path.parent, "Samantha", 187, word))) as src:
            out.writeframes(src.readframes(src.getnframes()) + bytes(12800))
`, wav, ...words]);
  }
  browser = await chromium.launch({ channel: "chromium", executablePath: process.env.CHROMIUM_PATH });
  const page = await browser.newPage({ viewport: { width: 960, height: 600 } });
  await page.goto(new URL("../examples/nanoskydive/colors.html", import.meta.url).href);
  const driver = await createBrowserDriver(page);
  native = createNativePolicy();
  assert.ok(await native.ready, "Native worker could not start");
  const dispatch = driver.dispatch;
  const prepared = Promise.withResolvers();
  let hold = true, frames = 0, packets = 0, atFirstClick, eof = false, extra = 0;
  driver.dispatch = async (...args) => {
    if (hold) {
      hold = false;
      prepared.resolve();
      await release.promise;
    }
    return dispatch(...args);
  };
  session = createAuaSession({
    driver, frameIntervalMs: 100, maxDurationMs: 16000,
    system0: [{ id: "controls", policy: createLabelPolicy() }, { id: "native", policy: native }],
    system1: ({ task }) => ({ candidateId: task.instruction === "Red" ? "controls" : "native" }),
    // Deliberately hold S2 to test progress without assuming a model latency.
    system2: { think: () => slow.promise },
    onEvent(event) {
      if (event.type === "frame") frames++;
      if (event.type === "receipt" && event.committed) atFirstClick ??= packets;
    },
    onTransition(event) {
      if (eof && event.type === "step" && ++extra === 4) session.stop("end of replay");
    },
  });
  const old = session.setGoal("Red");
  await Promise.race([prepared.promise, old.then(result => assert.fail(result.reason))]);
  const running = session.setGoal("Follow the audio");
  release.resolve();
  assert.equal((await old).reason, "cancelled");
  voice = await startVoice({ wav, asr: false, onAudio(pcm) { packets++; session.audio(pcm); } });
  await voice.done;
  eof = true;
  const result = await running;
  const clicks = await page.evaluate(() => hits);
  assert.equal(result.reason, "cancelled", result.error?.message);
  assert.equal(session.receipts[0].committed, false);
  assert.deepEqual(clicks, words);
  assert.ok(atFirstClick > 0 && atFirstClick < packets);
  const { routedWhileThinking, system2Calls } = result.asyncMetrics;
  assert.equal(system2Calls, 1);
  assert.ok(routedWhileThinking >= words.length && frames >= words.length);
  console.log({ clicks, frames, packets, atFirstClick, routedWhileThinking, superseded: 1 });
} finally {
  release.resolve();
  slow.resolve();
  await voice?.close();
  await session?.close();
  native?.close();
  await browser?.close();
  await rm(temp, { recursive: true, force: true });
}
