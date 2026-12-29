import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const worker = fileURLToPath(new URL("./voice/stream.py", import.meta.url));

/** Stream 16 kHz mono PCM immediately. A transcript replaces the previous text for its utterance. */
export async function startVoice({
  onAudio, onSpeechStart, onTranscript, onError,
  asr = true, language = "zh", model = "tiny", threshold = 350,
  wav, realtime = true, python = process.env.NANOSKYDIVE_PYTHON ?? "python3",
} = {}) {
  const options = { asr, language, model, threshold, wav, realtime };
  const child = spawn(python, ["-u", worker, JSON.stringify(options)], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  const ready = Promise.withResolvers();
  const ended = Promise.withResolvers();
  let closing = false;
  let stderr = "";
  child.stderr.on("data", data => { stderr = (stderr + data).slice(-4096); });
  child.on("error", ended.reject);
  child.on("close", (code, signal) => {
    if (closing || code === 0) ended.resolve();
    else ended.reject(new Error(stderr.trim() || `Voice worker exited with ${signal || code}`));
  });
  ended.promise.catch(error => {
    ready.reject(error);
    onError?.(error);
  });

  const messages = createInterface({ input: child.stdout });
  messages.on("line", line => {
    if (closing) return;
    try {
      const { event, ...payload } = JSON.parse(line);
      if (event === "ready") ready.resolve();
      if (event === "audio") onAudio?.(Buffer.from(payload.pcm, "base64"));
      if (event === "speech") onSpeechStart?.(payload);
      if (event === "transcript") onTranscript?.(payload);
    } catch (error) {
      ended.reject(error);
      child.kill();
    }
  });
  await ready.promise;
  return {
    done: ended.promise,
    async close() {
      closing = true;
      child.kill();
      await ended.promise;
    },
  };
}
