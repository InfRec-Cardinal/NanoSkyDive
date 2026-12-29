import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createDesktopDriver } from "../src/cua/desktop.mjs";
import { LineWorker } from "../src/workers.mjs";

test("LineWorker rechecks a queued command before writing to the pipe", async t => {
  const worker = new LineWorker("counter", process.execPath, ["-e", `
    let count = 0;
    require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
      console.log(JSON.stringify({ id: JSON.parse(line).id, count: ++count }));
    });
  `], { autoRestart: false });
  t.after(() => worker.stop());
  let allowed = true;
  const first = worker.request({});
  const pending = worker.request({}, 2000, { canCommit: () => allowed });
  allowed = false;
  assert.equal((await first).count, 1);
  assert.deepEqual(await pending, { committed: false, reason: "cancelled" });
  assert.equal((await worker.request({})).count, 2);
});

// The actual Python handler and its line protocol, with no imports of GUI libraries.
const simulation = `
import sys
from types import SimpleNamespace as NS
sys.path.insert(0, sys.argv[1])
from worker import serve, capture, dispatch
from contextlib import contextmanager

class TestImage:
    def __init__(self, mode, size, raw, *args):
        self.size, self.raw = size, raw
    def resize(self, size):
        self.size = size
        return self
    def save(self, file, fmt, quality):
        assert self.size == (monitor["width"], monitor["height"]) and fmt == "JPEG"
        file.write(self.raw)

sys.modules["PIL"] = NS(Image=NS(frombytes=TestImage))
monitor = dict(width=320, height=200, left=-320, top=10)
state = dict(pixels="image", size=(640, 400), focus=7, pointer=(4, 5))
screen = NS(primary_monitor=monitor,
            grab=lambda _: NS(size=state["size"], raw=bytearray(state["pixels"], "ascii")))
cache = {}
focus = lambda: 7
@contextmanager
def pressed(*modifiers):
    events.append(["hold", *modifiers])
    yield
    events.append(["release", *modifiers])

def handle(req):
    global events
    events = []
    mouse = NS(position=(4, 5), click=lambda b: events.append(["click", b]),
               scroll=lambda x, y: events.append(["scroll", x, y]))
    keyboard = NS(pressed=pressed, tap=lambda k: events.append(["tap", k]),
                  type=lambda s: events.append(["type", s]))
    if sys.argv[2] == "screen":
        if req["op"] == "set":
            state.update(req.get("state", {}))
            monitor.update(req.get("monitor", {}))
            return {}
        mouse.position = state["pointer"]
        return capture(screen, mouse, lambda: state["focus"], cache)
    result = dispatch(req, mouse, keyboard, "left", NS(ctrl="ctrl", left="left"), focus)
    return dict(**result, events=events, pointer=mouse.position)
serve(handle)
`;

async function fixture(t) {
  const workers = {};
  const driver = await createDesktopDriver({ connect(mode) {
    const dir = fileURLToPath(new URL("../src/cua/desktop/", import.meta.url));
    const worker = new LineWorker(mode, process.env.NANOSKYDIVE_PYTHON ?? "python3",
      ["-u", "-c", simulation, dir, mode], { autoRestart: false, readyTimeoutMs: 5000 });
    workers[mode] = worker;
    return worker;
  } });
  t.after(() => driver.close());
  const frame = await driver.capture();
  const run = (name, args, options) => driver.dispatch({ name, arguments: args },
    { frame, canCommit: () => true, ...options });
  return { driver, frame, run, workers };
}

test("desktop maps frame coordinates and sends mouse, text and chord commands to a virtual device", async t => {
  const { frame, run, workers } = await fixture(t);
  assert.notEqual(workers.screen.proc.pid, workers.input.proc.pid);
  assert.deepEqual(frame.jpeg, Buffer.from("image"));
  assert.deepEqual(frame.targets, []);
  assert.deepEqual([frame.width, frame.height], [320, 200]);
  const click = await run("click", { x: 50, y: 70 });
  assert.deepEqual(click.pointer, [-270, 80]);
  assert.deepEqual(click.events, [["click", "left"]]);
  assert.deepEqual((await run("move", { x: 10, y: 1 })).pointer, [-310, 11]);
  assert.deepEqual((await run("scroll", { dx: 100, dy: 200 })).events, [["scroll", 1, -2]]);
  assert.deepEqual((await run("type", { text: "向右" })).events, [["type", "向右"]]);
  assert.deepEqual((await run("press", { key: "Control+ArrowLeft" })).events, [
    ["hold", "ctrl"], ["tap", "left"], ["release", "ctrl"],
  ]);
  assert.equal((await run("click", { x: 330, y: 80 })).reason, "outside-screen");
});

test("desktop stops the episode on changed focus or manual pointer movement", async t => {
  const { run, frame } = await fixture(t);
  for (const [changes, reason] of [[{ focusedId: 12 }, "focus-changed"], [{ pointer: [1, 2] }, "pointer-moved"]]) {
    const result = await run("type", { text: "old" }, { frame: { ...frame, ...changes } });
    assert.equal(result.reason, reason);
    assert.equal(result.terminated, true);
    assert.equal(result.committed, false);
    assert.deepEqual(result.events, []);
  }
});

test("desktop reuses only identical pixels and dimensions while refreshing control state", async t => {
  const { driver, frame, workers } = await fixture(t);
  const update = async (state, monitor) => {
    await workers.screen.request({ op: "set", state, monitor });
    return driver.capture();
  };
  const still = await update({ focus: 9, pointer: [10, 20] }, { left: 25 });
  assert.equal(still.jpeg, frame.jpeg);
  assert.equal(still.jpegBase64, frame.jpeg.toString("base64"));
  assert.equal(still.focusedId, 9);
  assert.deepEqual(still.pointer, [10, 20]);
  assert.equal(still.left, 25);
  const changed = await update({ pixels: "imagE" });
  assert.deepEqual(changed.jpeg, Buffer.from("imagE"));
  assert.equal(changed.jpegBase64, changed.jpeg.toString("base64"));
  const resized = await update({}, { width: 640, height: 400 });
  assert.notEqual(resized.jpeg, changed.jpeg);
  assert.deepEqual([resized.width, resized.height], [640, 400]);
  const rotated = await update({ size: [400, 640] });
  assert.notEqual(rotated.jpeg, resized.jpeg);
  assert.equal((await driver.capture()).jpeg, rotated.jpeg);
});

test("desktop cancels a pending input after the proposal and before the worker receives it", async t => {
  const { run } = await fixture(t);
  const abort = new AbortController();
  const pending = run("click", { x: 2, y: 3 }, { signal: abort.signal });
  abort.abort();
  assert.deepEqual(await pending, { committed: false, reason: "cancelled" });
});
