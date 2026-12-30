# NanoSkyDive latency measurements

A fast action has to land on the intended control. The browser probe checks the actual click sequence while the targets move after every click. The [session tests](../test/aua-session.test.mjs) also exercise cancellation, mid-capture dispatch, concurrent audio and the handoff from a slow router.

[Cross-runtime comparison](comparison.md) covers MiniWoB++ and two Skydive-Arena tasks. These use external screenshot and input drivers with a separate timing protocol.

## Design choices

- [MiniSkydive's post-action capture](https://github.com/MiG-NJU/MiniSkydive/blob/main/src/skydive_agent/agent/runtime.py#L479-L531) requests a fresh confirmation image. In NanoSkyDive, a new goal or CUA receipt wakes the existing sampler. A capture that began before the input finished cannot confirm it. Only one capture runs at a time.
- [FlashCUA's session](https://github.com/Pranjal2041/FlashCUA/blob/main/live/session.py#L362-L375) tracks which frame and action have been seen. Our sequence barrier uses the same ordering principle. If ranking spans several frames, S0 receives the newest completed sample with accumulated audio. The driver checks the target again immediately before submitting input.
- [FlashCUA's streaming design](https://github.com/Pranjal2041/FlashCUA/blob/main/live/DESIGN.md) overlaps generation and input. The CUA CLI accepts one complete JSON action, validates the schema and proceeds before the SSE trailer arrives. It can drain up to two responses per policy for up to 150 ms each to reuse connections. Earlier partial JSON never triggers input. A stable prompt prefix and exact references to repeated historical controls or text reduce request size. The current screen stays complete.
- The SDK keeps its existing chat defaults. Use `createChatPolicy({ ...options, mode: "json", fastActions: true })` to enable the CUA path. It forgoes final usage accounting. Leave this off for full response metadata. S2 stays independent. NanoSkyDive uses regular HTTP and requires no special model server patches.

## Same-machine comparison

Apple M4, 24 GB, Node 22.23.4, Chromium 153.0.8010.12, headless at 1080 × 760. The baseline uses [v0.6.0](https://github.com/InfRec-Cardinal/NanoSkyDive/releases/tag/v0.6.0) with the same probe. All times are milliseconds. These are local measurements of NanoSkyDive. They do not rank different agents or hosted models.

Each row runs five sessions of 16 real clicks, with 75 within-session intervals. Every sequence matched. The first delivery is measured from goal submission to the first successful driver receipt. The interval measures the gap between consecutive receipts. The browser is already open. The label controller is deterministic. The pixel runs also require JPEG data at every decision.

| Workload | First delivery p50, before → after | Interval p50 | Interval p95 |
| --- | ---: | ---: | ---: |
| Visible labels, no model | 115.96 → 21.01 | 81.80 → 2.26 | 100.13 → 8.43 |
| Same task with JPEG | 110.98 → 64.61 | 81.87 → 33.36 | 96.51 → 36.21 |
| JPEG and 30 ms simulated decision | 143.73 → 92.63 | 84.02 → 65.47 | 130.54 → 85.07 |

The old driver captured JPEGs even for labels. The label-only CLI now reads the DOM and keeps its live hit test. This path cannot measure visual inference. With JPEG enabled, the main improvement comes from scheduling. Capturing immediately after a click can itself take longer while Chromium renders the new frame. Here median capture increased from 18.80 to 31.43 ms, while the whole action cycle got shorter.

| Component | Before → after, ms | Measurement |
| --- | ---: | --- |
| 10,000 scheduler steps | 965.21 → 211.88 | One trivial planner call per step, no device I/O. Finalization took 389.99 → 28.82 ms. |
| S0 JSON, no delayed trailer | 27.30 → 26.03 | Local streaming fixture, median of 20 after three warmups. |
| S0 JSON, 40 ms delayed trailer | 69.27 → 26.07 | Same fixture with a delayed end marker. |
| Desktop 1920 × 1080, unchanged | 6.22 → 0.48 | Synthetic BGRA through worker IPC and Node decode, 51 samples after five warmups. |
| Desktop 1920 × 1080, changing | 6.30 → 6.26 | A small rectangle changes every frame. |
| Desktop 2560 × 1600 to 1280 × 800, unchanged | 20.55 → 1.03 | Same worker probe, includes resizing on cache miss. |
| Desktop 2560 × 1600 to 1280 × 800, changing | 21.38 → 20.51 | Same changing rectangle. |

Scheduler accounting uses cumulative S2 busy time across each action. It stores a constant number of timing values and avoids comparing every action with every historical planning interval. The streaming fixture compares regular and fast JSON modes on a 24-button page after eight transitions. Prompt text fell from 60,857 to 14,974 bytes and the complete request from 133,421 to 77,088 bytes. Actual server cache hits and token costs depend on the provider. The desktop probe checks identical JPEG output on warmup frames. It excludes OS screen capture and physical input. The cache retains the last raw image, JPEG and wire representation.

## RedBird

The [local RedBird probe](redbird.md#choosing-a-device) uses real weights with two scripted S0 slots. Both devices ranked the same candidate first for all four images in one run. On three changed screens after warmup, the median was **3.32 s on CPU and 2.21 s on MPS**. Worker startup took 3.54 s and 7.53 s respectively. Use `REDBIRD_DEVICE=mps` to opt in on supported Macs. Ranking is still the largest delay for a new goal. Identical refresh requests within a goal reuse a score. New goals always rerank.

In a separate CPU cancellation trial, the old request was interrupted 4.5 s into inference. The time until the worker could take the next request fell from 10.52 s to 0.15 s. This is one observation of cancellation latency. The replacement still needs its own ranking. The worker checks for cancellation between model blocks and leaves the current kernel to finish.

## Reproduce

Install the [browser prerequisites](../README.md#run-locally). Use an environment with Pillow and MSS for the desktop probe. No desktop permissions or model credentials are required for the three benchmarks below.

```sh
npm run demo -- --profile
npm run bench:cua -- 5
npm run bench:stream -- --samples 20 --tail-ms 40
npm run bench:desktop
```

The CLI profile prints per-step S1 routing, S0 decision, input plus observation refresh, and frame age at dispatch. Frame age starts when capture completes. A background S1 refresh does not block the route call. The desktop benchmark by default compares the current encoder with reuse switched off and on. To run the release comparison, fetch tags and use the same dependencies in an isolated directory.

```sh
git fetch origin tag v0.6.0
base=$(mktemp -d)
git archive v0.6.0 | tar -x -C "$base"
ln -s "$PWD/node_modules" "$base/node_modules"
cp scripts/bench-cua.mjs "$base/scripts/"
node "$base/scripts/bench-cua.mjs" 5
npm run bench:desktop -- "$base/src/cua/desktop/worker.py"
```
