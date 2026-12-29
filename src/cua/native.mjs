import { fileURLToPath } from "node:url";
import { LineWorker } from "../workers.mjs";

// A persistent worker keeps temporal state. Never feed transcripts or DOM labels
// into the native policy. Only a delivered action is evidence of prior motion.
export function createNativePolicy({
  python = process.env.NANOSKYDIVE_PYTHON ?? "python3",
  script = fileURLToPath(new URL("../../native/serve.py", import.meta.url)),
  args = [],
} = {}) {
  const worker = new LineWorker("native", python, [script, ...args], { autoRestart: false, readyTimeoutMs: 30000 });
  return {
    id: "native",
    ready: worker.ready,
    async decide({ observation, history, step, signal, budget }) {
      signal.throwIfAborted();
      const { timestampMs, pcm } = observation.frame;
      const result = await worker.request({
        atMs: timestampMs, frame: observation.images[0].data,
        pcm: pcm.toString("base64"), reset: step === 0,
        previous: history.at(-1)?.info.committed ? history.at(-1).action : null,
      }, budget.decisionMs);
      signal.throwIfAborted();
      if (result.error) throw new Error(result.error);
      return { action: result.action, model: "native", thought: "confidence " + result.confidence };
    },
    close() { worker.stop(); },
  };
}
