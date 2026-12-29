import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";

import { startVoice } from "../src/cua/voice.mjs";

const python = process.env.NANOSKYDIVE_PYTHON ?? "python3";

async function fixture(t, pcm, rate = 16000) {
  const dir = await mkdtemp(join(tmpdir(), "nanoskydive-voice-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const wav = join(dir, "speech.wav");
  const header = Buffer.alloc(44);
  header.write("RIFF");
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  await writeFile(wav, Buffer.concat([header, pcm]));
  return wav;
}

test("WAV feeds exact PCM to a native policy, including the last short block", async t => {
  const pcm = Buffer.alloc(2 * 640 + 82, 7);
  const frames = [];
  const voice = await startVoice({
    wav: await fixture(t, pcm), asr: false, realtime: false,
    onAudio: frame => frames.push(frame), onSpeechStart: assert.fail, onTranscript: assert.fail,
  });
  await voice.done;
  assert.deepEqual(frames.map(frame => frame.length), [640, 640, 82]);
  assert.deepEqual(Buffer.concat(frames), pcm);
});

test("closing a paced replay stops delivery before EOF", async t => {
  const first = Promise.withResolvers();
  let count = 0;
  const voice = await startVoice({
    wav: await fixture(t, Buffer.alloc(640 * 100)), asr: false,
    onAudio() { count++; first.resolve(); },
  });
  await first.promise;
  await voice.close();
  assert.ok(count > 0 && count < 100);
});

test("bad WAV input fails at startup", async t => {
  const wav = await fixture(t, Buffer.alloc(640), 8000);
  await assert.rejects(startVoice({ wav, asr: false }), /16 kHz mono PCM16/);
});

test("speech detection and PCM continue while recognition is blocked, including an empty final", async () => {
  // A barrier inside the decoder requires the second utterance to start before the first can finish.
  const { stdout } = await promisify(execFile)(python, ["-c", `
import threading
import stream
started, release = threading.Event(), threading.Event()
tone, silence = bytes([0, 10]) * stream.BLOCK, bytes(2 * stream.BLOCK)

def blocks(options):
    yield from [tone] * 25
    assert started.wait(3)
    yield from [silence] * 20
    yield tone
    release.set()

def decode(pcm):
    started.set()
    assert release.wait(3)
    return "left" if len(pcm) >= 25 * len(tone) else ""

stream.blocks = blocks
stream.load_recognizer = lambda *_: decode
stream.run({"asr": True, "language": "en", "model": "test", "threshold": 350})
`], { cwd: new URL("../src/cua/voice/", import.meta.url) });
  const events = stdout.trim().split("\n").map(line => JSON.parse(line));
  assert.equal(events.filter(e => e.event === "audio").length, 46);
  assert.deepEqual(events.filter(e => e.event !== "audio"), [
    { event: "speech", utterance: 1 },
    { event: "speech", utterance: 2 },
    { event: "transcript", utterance: 1, text: "left", final: false },
    { event: "transcript", utterance: 1, text: "left", final: true },
    { event: "transcript", utterance: 2, text: "", final: true },
  ]);
});
