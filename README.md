# NanoSkyDive

**Cardinal AI Lab** · [简体中文](README.zh-CN.md) · [REA reference](REA.md) · [Native model](native/README.md)

NanoSkyDive is a computer-use agent built on the full [REA](https://github.com/InfRec-Cardinal/REA) runtime. It listens and observes while a controller acts. A slower planner can run in parallel. Changing the goal invalidates any pending input before the driver commits it.

**AUA · Anything Using Agent** is the common interface. A browser, a desktop and a robot expose observations, supported actions and receipts. The same agent can use a robot directly through its driver (RUA) or operate its control panel with a mouse (CUA). In the panel demo, the agent reads the visible state and clicks four controls to carry a block from A to C. Only the panel talks to the robot.

[Dynamic S0](docs/heuristics.md) · [Benchmark results](#browser-benchmarks) · [Try the demo](https://infrec-cardinal.github.io/NanoSkyDive/) · [Hugging Face Space](https://huggingface.co/spaces/InfRec-Cardinal/NanoSkyDive) · [Hugging Face model](https://huggingface.co/InfRec-Cardinal/NanoSkyDive) · [ModelScope](https://modelscope.cn/models/InfRec-Cardinal/NanoSkyDive) · [Releases](https://github.com/InfRec-Cardinal/NanoSkyDive/releases/latest)

## System 2 builds lightweight System 0 controllers

When an arm picks up a block, the next useful action changes. AUA lets the planner retire the pickup rules and install delivery rules while the fast loop keeps running. A matching rule can act on several fresh observations without another model request for each action.

| Layer | Role during the transfer |
| --- | --- |
| **System 2 · Plan** | Reads the scene and execution receipts. Creates `approach` and `grip`, replaces them with `carry` and `release`, then creates `verify`. |
| **System 1 · Select** | Checks the current state before each action and selects the highest-priority matching rule. With no match, the usual router takes over. RedB can rank the available model backends. |
| **System 0 · Act** | Resolves the current control position or sends one robot command. The next decision uses the new observation. |

```sh
npm run demo:heuristics
```

After [local setup](#run-locally), this [offline demo](examples/nanoskydive/heuristics.mjs) moves the block to C twice. It clicks a Chromium control panel, then operates the simulator directly. Each run creates and retires five controllers, commits four inputs and verifies that the gripper is open. The local planner simulates a 60 ms delay. No API key or robot is required.

**Model handoff in Chromium.** The native audio-visual policy clicked the spoken color. After the buttons moved, a local S2 used focus to generate a rule for the other button. Six synthetic voices and two colors yielded **12/12 successful episodes and 24 correct clicks**. In a separate check, Qwen3-VL-2B served as S2 and produced working rules for both moving targets. Both checks use a controlled two-button page.

[Reproduce both checks](docs/heuristics.md#model-checks) · [Build a controller](docs/heuristics.md) · [Run with a chat planner](docs/heuristics.md#chat-planner) · [Lifecycle tests](test/aua-heuristics.test.mjs)

## Browser benchmarks

[Full report](docs/comparison.md) · [Interactive results in Chinese](https://infrec-cardinal.github.io/NanoSkyDive/comparison.html) · [Episode data](eval/compare/data/) · [Reproduce the tests](eval/compare/)

All three runtimes solved the same **16 of 21 MiniWoB++ episodes** using Qwen3-VL-2B-Instruct (MLX, 4-bit) on an Apple M4. We ran seven tasks with three seeds each. These tests ran without dynamic S0 controllers. The local trials share a browser driver and controller. They exclude RedB routing and S2 planning and have no official leaderboard standing.

| Shared vision model | MiniSkydive | FlashCUA | NanoSkyDive |
| --- | ---: | ---: | ---: |
| Episodes passed | 16/21 | 16/21 | 16/21 |
| Mean reward | 0.46370 | 0.46374 | 0.46379 |
| All clicks, p50 | 793.79 ms | 781.39 ms | 771.34 ms |
| All clicks, p95 | 947.03 ms | 875.25 ms | 814.79 ms |
| Successful episodes, click p50 | 771.14 ms | 779.82 ms | 776.15 ms |
| Mean episode duration | 2.205 s | 2.188 s | 2.194 s |

Latency runs from screenshot capture to the browser input receipt. Counting retries in failed episodes changes the ordering. On successful episodes, the medians were less than 9 ms apart.

With task-specific pixel rules, each runtime passed all 21 episodes on the same seven tasks with a different set of seeds. We also used shared pixel rules for continuous tracking and two Skydive-Arena tasks. Chase Circle used three seeds. Cups and Foley each used one official-seed ladder.

| Pixel rules | MiniSkydive | FlashCUA | NanoSkyDive |
| --- | ---: | ---: | ---: |
| Chase Circle time on target | 98.32% | 99.39% | 99.42% |
| Chase Circle moves/s | 4.17 | 12.41 | 6.22 |
| Chase Circle move p50 | 41.25 ms | 32.87 ms | 32.94 ms |
| A1 Cups / 1000 | 905 | 905 | 905 |
| B3 Foley / 1000 | 901 | 911 | 921 |

In a [separate paired test](docs/comparison.md#pushed-frames), tagging pushed frames with the last applied input ID increased NanoSkyDive's throughput from **6.21 to 12.42 moves/s** on an 80 ms feed. The table uses the default capture barrier.

[Measure latency](docs/performance.md) with `npm run bench:cua`. Use `npm run demo -- --profile` to see routing, policy and input timings for each step. The CLI skips JPEG capture for label-only commands and the scripted arm panel. Vision, RedB, native and planner routes still receive pixels.

## Route S0 controllers with RedB

Since `v0.6.0`, [RedB](https://huggingface.co/InfRec-Cardinal/RedB-v0.1-2B) can serve as S1. It uses the goal, screenshot and feedback to rank eligible model backends locally. After the initial ranking, the router checks for changes every eight steps by default. A new goal invalidates prior results. Scripted controls and the arm demo retain their own routes.

[Setup and SDK](docs/redb.md) · [ModelScope weights](https://modelscope.cn/models/InfRec-Cardinal/RedB-v0.1-2B) · [Separate model license](https://huggingface.co/InfRec-Cardinal/RedB-v0.1-2B/blob/main/LICENSE)

After browser and checkpoint setup, run `npm run demo:redb` to test the real router with scripted S0 controllers and Chromium. For live backends, configure `REA_BASE_URL`, `REA_API_KEY` and `REDB_PYTHON`, then supply two compatible deployments.

```sh
node scripts/nanoskydive.mjs --redb "$REDB_ROOT" \
  --model "gpt-6.1-sol=$SOL_DEPLOYMENT,qwen/qwen3.8-omni-flash=$QWEN_DEPLOYMENT" \
  --url "$PAGE_URL" --goal "Focus the search field" --headed
```

## Run locally

Use Node.js 22.19+ and npm. The first two demos use local Chromium pages and require no credentials, microphone or hardware.

```sh
git clone https://github.com/InfRec-Cardinal/NanoSkyDive.git
cd NanoSkyDive
npm install --no-package-lock
npx playwright install chromium --no-shell
npm run demo
npm run demo:arm
npm start -- --arm
```

In the interactive arm console, enter `Move block to C`, then `Move block to B`. Enter `stop` to interrupt or `quit` to exit. A label sequence such as `A > Grip > B > Release` sends one real input at a time. The supplied arm is simulated.

| Entry | What it runs |
| --- | --- |
| [Browser](docs/cua-browser.md) | The default Playwright driver captures screenshots, exposes visible targets and sends pointer, keyboard and wheel input. |
| [Desktop](docs/cua-desktop.md) | Opt in with `--desktop` to control the primary OS display. This requires screen and input permissions. |
| [Speech](docs/cua-voice.md) | `--mic` or `--wav FILE` with local Whisper. Speech onset cancels the old goal immediately. Use `--partial` for tentative transcripts. |
| [Native policy](native/README.md) | `--native` uses a trained audio, video and action model on the local colour task. It bypasses transcription. |
| [AUA SDK and tests](docs/aua.md) | Replace a goal, supply S0 controllers, route with S1 and advise with S2. |
| [REA and RUA](REA.md) | All original framework exports, evaluation tools, benchmarks, G1 service and robot adapters remain available. Use `npm run demo:rea`, `npm run start:rea` or `npm run rea -- list`. |

## Use a vision model

Without a model, the CLI understands exact visible control labels, `type TEXT`, `press KEY` and the demo arm commands. For open-ended tasks, set `REA_BASE_URL` to an OpenAI-compatible streaming chat endpoint that accepts images and JSON mode. Set `REA_API_KEY` if required. The selected endpoint receives screenshots, visible text and recent actions. Specify a separate planner with `--planner` or use the fast model for both requests.

```sh
node scripts/nanoskydive.mjs --url "$PAGE_URL" --goal "Find the search field" --model "$VISION_MODEL" --planner "$PLANNER_MODEL" --headed
node scripts/nanoskydive.mjs --help
```

## Verify the seven behaviours

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements-pi05.txt -r native/requirements.txt
npm run test:aua
npm run test:all
python -m unittest discover -s native -v
npm run test:duplex
```

The last command synthesizes six words with macOS `say`. On another OS use `npm run test:duplex -- /path/to/sequence.wav` with a 16 kHz mono PCM16 recording of **blue, red, red, blue, red, blue**, spaced by 400 ms of silence. The browser moves the tiles on every click. The probe changes goals while a click is pending, holds one S2 response open, streams audio and screen frames, and checks the actual ordered browser clicks. See [what each test establishes](docs/aua.md#evidence).

The included 22,578-parameter recurrent model is a **research baseline for two spoken colours and four locations**. Its synthetic-speech results do not establish general desktop understanding. General tasks use the separate vision and speech adapters. A dispatched input cannot be recalled. Operating-system input and physical robots require independent validation on their target devices.

[MIT license](LICENSE) · [Notices](NOTICE.md) · [Testing](docs/testing.md)
