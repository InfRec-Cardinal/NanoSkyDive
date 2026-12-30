# Reproduce the three-runtime comparison

[Measurements and limits](../../docs/comparison.md) · [Per-episode data](data/)

Run from the root of NanoSkyDive. The runner opens local, offline pages in fresh headless Chromium instances. It does not use the desktop or send inputs to a model API. It starts the unmodified upstream runtime classes with adapters. No upstream source, model weights or recorded screens are bundled here.

## Environment

We used macOS 26.5.1 on Apple M4, 24 GB unified memory, Node 22.23.4, Playwright 1.63.0 and Python 3.12.14. Check out the three upstream projects outside this repository. For the published snapshot, the latest commit subjects were “docs(readme): switch the WeChat group QR to group 5” (MiniSkydive, Dec 29, 2026), “Merge pull request #26 from Pranjal2041/docs/where-to-run” (FlashCUA, Dec 28), and “Use the v1.14.3 release tag for PyPI publishing (#134)” (MiniWoB++, Dec 28, package version 1.1.0). Changes to main may alter the internal APIs and the tasks.

```sh
npm install --no-package-lock
npx playwright install chromium
export LAB="$(mktemp -d)"
export MINISKYDIVE_ROOT="$LAB/mini" FLASHCUA_ROOT="$LAB/flash" MINIWOB_ROOT="$LAB/miniwob"
git clone --depth 1 https://github.com/MiG-NJU/MiniSkydive "$MINISKYDIVE_ROOT"
git clone --depth 1 https://github.com/Pranjal2041/FlashCUA "$FLASHCUA_ROOT"
git clone --depth 1 https://github.com/Farama-Foundation/miniwob-plusplus "$MINIWOB_ROOT"
uv venv --python 3.12 "$LAB/runner"
export BENCH_PYTHON="$LAB/runner/bin/python"
uv pip install --python "$BENCH_PYTHON" numpy==2.6.0 Pillow==13.0.0 httpx==0.29.0 \
  pydantic==2.14.4 starlette==1.11.2 websockets==17.4 python-multipart==0.0.37
```

## Pixel policies

```sh
export OUT_DIR="$LAB/pixels"
bash eval/compare/suite.sh
python3 eval/compare/summarize.py "$OUT_DIR" "$LAB/pixels.csv"

export OUT_DIR="$LAB/arena"
bash eval/compare/arena.sh
python3 eval/compare/arena_summary.py "$OUT_DIR" "$LAB/arena.csv"
```

The MiniWoB++ loop runs seeds 0, 1 and 2 in test mode, as strings. It runs the three frameworks in parallel for each task with rotating launch order. Arena runs one continuous ladder for each task, with three parallel players on the official seed. To run a single episode, use e.g. `node eval/compare/run.mjs flash chase-circle 2` in a separate output directory. Keep the default 80 ms capture interval to match the report. Timing includes host scheduling and varies between runs.

## Vision-language model

This variant uses a separate MLX environment on Apple Silicon. Download the [shared checkpoint](https://huggingface.co/mlx-community/Qwen3-VL-2B-Instruct-4bit) once. The Python worker runs offline after download.

```sh
uv venv --python 3.12 "$LAB/mlx"
export MLX_PYTHON="$LAB/mlx/bin/python" VLM_ROOT="$LAB/model" OUT_DIR="$LAB/vlm"
uv pip install --python "$MLX_PYTHON" --no-deps mlx-vlm==0.8.6
uv pip install --python "$MLX_PYTHON" mlx==0.33.0 mlx-metal==0.33.0 transformers==5.27.1 \
  numpy==2.6.0 Pillow==13.0.0 llguidance==1.11.0 miniaudio==1.73 sentencepiece==0.2.3 \
  Jinja2==3.1.6 requests==2.34.2
uvx --from huggingface-hub hf download mlx-community/Qwen3-VL-2B-Instruct-4bit --local-dir "$VLM_ROOT"
"$MLX_PYTHON" -B eval/compare/vlm_suite.py --seeds 11 12 13
python3 eval/compare/summarize.py "$OUT_DIR" "$LAB/vlm.csv"
```

The MLX server warms up on a blank screen, then runs one trial at a time in rotating order. A new connection starts each trial. The model gets a resized crop of the documented task area and the goal, with the same prompt and greedy decoding. It can click one point or wait. A sample that times out keeps its native score. The pixel policy never fills in a missing prediction.

## Trace format

`run.mjs` stores the episode summary, the task's local score report and relative timestamps in a JSON file per episode. Arena reports can include solution details, so the public CSVs keep only the outcome metrics. Timestamps are measured in the referee process. `capture` starts a screenshot, `ready` finishes encoding it, `infer` requests a decision, `decided` receives the response, `sent` receives the runtime action and `receipt` marks the browser input promise resolving. A wait has no input receipt. An unfinished action has no measured input latency.

The scripts exercise three distinct execution paths.

- `mini.py` uses SkyDiveRuntime, its frame memory, fast action text parser and post-action loop. The reflector continues until the referee ends the episode. The default settle time is 180 ms. The shared policy reads the original frame selected by Mini without the pointer overlay.
- `flash.py` uses Session, frame freshness checks, streamed RIL parsing and the ordered Actions queue. It keeps click timing and coordinate conversion. Network transport, CUDA inference and real tokenization are replaced locally. Prefix-only cache requests take no policy action.
- `nano.mjs` uses createAuaSession and passes the newest eligible frame to one S0 controller. Dispatch checks the commit gate and waits for the browser receipt. The S1 model router and S2 planner are idle in this one-controller test.

## Pushed-frame experiment

The three-way comparison uses Nano's ordinary capture barrier. For the separate paired experiment, `OUT_DIR="$LAB/feedback" bash eval/compare/feedback.sh` runs two instances of Nano for each chase seed. The only difference is that the second identifies frames by the input already applied when screen capture began. The common browser referee records this before asking Chromium for the screenshot. This experiment uses a separate output directory and never replaces a run in the primary comparison.

`python3 eval/compare/events.py "$OUT_DIR" actions.csv` exports one row per delivered input for any single suite directory. Use the difference between `receipt` and `capture` on each row to reproduce pooled latency percentiles. The published summary also reports all completed inference calls, including waits, which are available in the local JSON traces.

Generate the offline Chinese report with `python3 eval/compare/report.py eval/compare/data comparison.html`. The report reads the CSVs at build time and runs without a server.
