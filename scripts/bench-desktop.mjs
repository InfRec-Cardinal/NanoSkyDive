// node scripts/bench-desktop.mjs [reference-worker.py]
// Requires Pillow and mss in NANOSKYDIVE_PYTHON. No display or input device is opened.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createDesktopDriver } from "../src/cua/desktop.mjs";
import { LineWorker } from "../src/workers.mjs";

const workerFile = fileURLToPath(new URL("../src/cua/desktop/worker.py", import.meta.url));
const reference = process.argv[2];
const python = process.env.NANOSKYDIVE_PYTHON ?? "python3";
const synthetic = `
from importlib.util import module_from_spec, spec_from_file_location
from itertools import cycle
from types import SimpleNamespace
from PIL import Image, ImageDraw
from mss.screenshot import ScreenShot
import sys

path, mode, scenario, width, height, scale = sys.argv[1:]
spec = spec_from_file_location("worker", path)
worker = module_from_spec(spec)
spec.loader.exec_module(worker)
monitor = dict(width=int(width), height=int(height), left=0, top=0)
w, h = int(width) * int(scale), int(height) * int(scale)
im = Image.new("RGB", (w, h), "#FCF9F0")
draw = ImageDraw.Draw(im)
for y in range(10, h, 34):
    draw.rectangle((0, y, w, y + 1), fill="#CFD7D2")
    for x in range(16, w, 196):
        draw.text((x, y + 6), f"panel {(y + x) % 103} - slot {x}", fill="#203C3C")
frames = [im.tobytes("raw", "BGRX")]
if scenario == "moving":
    draw.rectangle((w - 20, h - 29, w - 1, h - 1), fill="#D15A31")
    frames.append(im.tobytes("raw", "BGRX"))
pixels = cycle(frames)

def grab(_):
    return ScreenShot.from_size(bytearray(next(pixels)), w, h)

screen = SimpleNamespace(primary_monitor=monitor, grab=grab)
mouse = SimpleNamespace(position=(258, 417))
args = (screen, mouse, lambda: 8)
if mode == "reuse":
    args += ({},)
worker.serve(lambda _: worker.capture(*args))
`;

async function measure(mode, scenario, size) {
  const file = mode === "reference" ? reference : workerFile;
  const screen = new LineWorker("synthetic-screen", python,
    ["-u", "-c", synthetic, file, mode, scenario, ...size.map(String)],
    { autoRestart: false, readyTimeoutMs: 15000 });
  const driver = await createDesktopDriver({
    connect: channel => channel === "screen" ? screen : { ready: true, stop() {} },
  });
  try {
    const frames = [], samples = [];
    for (let i = 0; i < 56; i++) {
      const start = performance.now();
      const frame = await driver.capture();
      if (i < 5) frames.push(frame.jpeg);
      else samples.push(performance.now() - start);
    }
    samples.sort((a, b) => a - b);
    console.log(mode, "p50", samples[25].toFixed(2), "p95", samples[48].toFixed(2), "ms");
    return frames;
  } finally {
    driver.close();
  }
}

console.log("Synthetic BGRA to Node JPEG, 5 warmups + 51 round trips, excludes OS capture");
for (const size of [[1920, 1080, 1], [1280, 800, 2]]) {
  for (const scenario of ["static", "moving"]) {
    console.log(`${size[0]}×${size[1]} @${size[2]}x`, scenario);
    const before = await measure(reference ? "reference" : "uncached", scenario, size);
    const after = await measure("reuse", scenario, size);
    assert.deepEqual(after, before, "JPEG output changed");
    assert.equal(after[0] === after[1], scenario === "static");
  }
}
