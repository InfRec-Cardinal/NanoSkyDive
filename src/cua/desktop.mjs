import { fileURLToPath } from "node:url";
import { LineWorker } from "../workers.mjs";
import { browserActions } from "./actions.mjs";

const script = fileURLToPath(new URL("./desktop/worker.py", import.meta.url));

/** Separate processes let a frame arrive even while the keyboard is busy. */
export async function createDesktopDriver({
  python = process.env.NANOSKYDIVE_PYTHON ?? "python3",
  connect = mode => new LineWorker(`desktop-${mode}`, python, ["-u", script, mode], {
    autoRestart: false, readyTimeoutMs: 15000,
  }),
} = {}) {
  const screen = connect("screen"), input = connect("input");
  let closed = false;

  function close() {
    closed = true;
    screen.stop();
    input.stop();
  }

  const ready = await Promise.all([screen.ready, input.ready]);
  if (ready.some(event => !event)) {
    close();
    throw new Error("Desktop workers did not start. Check the display and src/cua/desktop/requirements.txt.");
  }

  async function capture() {
    const { jpeg, error, id, ...surface } = await screen.request({ op: "capture" });
    if (error) throw new Error(error);
    return { ...surface, jpeg: Buffer.from(jpeg, "base64"), targets: [] };
  }

  async function dispatch(action, { frame, canCommit, signal }) {
    const current = () => !closed && !signal?.aborted && canCommit();
    if (!current()) return { committed: false, reason: "cancelled" };
    const { width, height, left, top, focusedId, pointer } = frame;
    const surface = { width, height, left, top, focusedId, pointer };
    // LineWorker rechecks current() inside the queue, immediately before the pipe write.
    const { id, error, ...receipt } = await input.request({ action, surface }, 10000, { canCommit: current });
    if (error) throw new Error(error);
    return receipt;
  }

  return { id: "cua:desktop", actions: browserActions, capture, dispatch, close };
}
