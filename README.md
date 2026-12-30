# NanoSkyDive

**Cardinal AI Lab** · [简体中文](README.zh-CN.md) · [REA reference](REA.md) · [Native model](native/README.md)

NanoSkyDive is a computer-use agent built on the full [REA](https://github.com/InfRec-Cardinal/REA) runtime. It listens and observes while a controller acts. A slower planner can run in parallel. Changing the goal invalidates any pending input before the driver commits it.

**AUA · Anything Using Agent** is the common interface. A browser, a desktop and a robot expose observations, supported actions and receipts. The same agent can use a robot directly through its driver (RUA) or operate its control panel with a mouse (CUA). In the panel demo, the agent reads the visible state and clicks four controls to carry a block from A to C. Only the panel talks to the robot.

[Try the demo](https://infrec-cardinal.github.io/NanoSkyDive/) · [Hugging Face Space](https://huggingface.co/spaces/InfRec-Cardinal/NanoSkyDive) · [Hugging Face model](https://huggingface.co/InfRec-Cardinal/NanoSkyDive) · [ModelScope](https://modelscope.cn/models/InfRec-Cardinal/NanoSkyDive) · [Releases](https://github.com/InfRec-Cardinal/NanoSkyDive/releases/latest)

[![Change a destination while the arm moves. Open the browser simulation.](docs/arm-en.png)](https://infrec-cardinal.github.io/NanoSkyDive/)

[Measure latency](docs/performance.md) with `npm run bench:cua`. Use `npm run demo -- --profile` to see routing, policy and input timings for each step. The CLI skips JPEG capture for label-only commands and the scripted arm panel. Vision, RedBird, native and planner routes still receive pixels.

[MiniSkydive, FlashCUA and NanoSkyDive](docs/comparison.md) · Compare browser rewards, screenshot-to-input latency and continuous pointer tracking under a common visual policy. The report includes per-episode data and replay instructions.

## Route S0 controllers with RedBird

Since `v0.6.0`, [RedBird](https://huggingface.co/InfRec-Cardinal/RedB-v0.1-2B) can serve as S1. It uses the goal, screenshot and feedback to rank eligible model backends locally. After the initial ranking, the router checks for changes every eight steps by default. A new goal invalidates prior results. Scripted controls and the arm demo retain their own routes.

[Setup and SDK](docs/redbird.md) · [ModelScope weights](https://modelscope.cn/models/InfRec-Cardinal/RedB-v0.1-2B) · [Separate model license](https://huggingface.co/InfRec-Cardinal/RedB-v0.1-2B/blob/main/LICENSE)

After browser and checkpoint setup, run `npm run demo:redbird` to test the real router with scripted S0 controllers and Chromium. For live backends, configure `REA_BASE_URL`, `REA_API_KEY` and `REDBIRD_PYTHON`, then supply two compatible deployments.

```sh
node scripts/nanoskydive.mjs --redbird "$REDBIRD_ROOT" \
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
