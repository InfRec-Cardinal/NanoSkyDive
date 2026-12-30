# Changelog

## 0.7.1 · Tested model handoffs

- Keep identical S2 updates from cancelling pending inputs or resetting a controller's remaining uses.
- Match text against the captured screen even when the instruction mentions the expected result. Retain screen metadata supplied through driver state.
- Ask JSON planners for compact rules bound to control labels. Add [model handoff and moving-target checks](docs/heuristics.md#model-checks).
- Synchronize the simulated slow worker in the RoboTwin queue test with the start of the last scene.

## 0.7.0 · Dynamic heuristic controllers

- Let System 2 install, replace and retire goal-specific System 0 policies. System 1 matches each new observation and falls back to permanent controllers when needed.
- Run `npm run demo:heuristics` for the Chromium and direct robot simulation. Enable `--heuristics` with a chat planner for live tasks.
- Preserve fixed-controller behavior by default. [SDK, examples and lifecycle](docs/heuristics.md).

## 0.6.3 · RedB and benchmark tables

- Show the shared-model results and the separate pointer-tracking experiment in both project READMEs.
- Use RedB for the S1 router. New integrations can use `createRedBRouter`, `--redb` and `REDB_ROOT`. Existing SDK, environment and CLI names remain aliases.

## 0.6.2 · Browser benchmarks and pushed frames

- Update S1 checkpoint links in the SDK, CLI and demo.
- Add a [shared browser benchmark](docs/comparison.md) comparing MiniSkydive, FlashCUA and NanoSkyDive.
- Let push drivers identify frames captured after a committed input with `inputId` and `appliedInputId`. Drivers without IDs keep their existing capture barrier.

## 0.6.1 · Faster CUA execution

- Wake the sampler on goals and CUA receipts. S0 uses the latest screen after S1 ranking. Idle sessions pause capture by default. Set `captureWhenIdle: true` for continuous idle capture.
- Skip screenshots for purely DOM-driven CLI tasks and reuse desktop image data on exact matches. Treat desktop JPEG buffers as read-only.
- Validate and dispatch a complete streaming JSON action without waiting for trailing usage metadata. This is enabled in the CUA CLI and optional in the SDK.
- Reuse matching RedB refreshes, cancel superseded inferences between model blocks and allow opt-in MPS inference.
- Track planner overlap incrementally. Add `--profile` and [reproducible performance probes](docs/performance.md).

## 0.6.0 · NanoSkyDive

- Introducing Anything Using Agent (AUA), with CUA as the default entry point, direct robot adapters and a simulated arm controlled through its browser interface.
- Added [RedB routing](docs/redb.md) for compatible S0 model backends, with asynchronous refresh and goal replacement.
- Added streaming speech, browser and desktop input, a final pre-dispatch check, and a [trainable two-colour audio-visual policy](native/README.md).
- Preserved the [original REA framework](REA.md) and its evaluation and robot tooling.

## REA history

## 0.5.0

- **Platforms that run their own loop.** `rea serve <config>` runs any REA configuration (one policy, async or routed
  systems) as a policy for an external evaluator over JSON lines (`configure`, `reset`, `step`, `end`, `close`), on a
  bridge environment (`createBridge`, `servePolicy`). Standard-library Python client: `integrations/python/rea_client.py`.
- **RoboDojo.** `integrations/xpolicylab/REA`: REA as an XPolicyLab policy, for RoboDojo simulation and RealEval (ARX X5,
  Piper, Piper X) and the other XPolicyLab environments. New: tested offline; validation on RoboDojo is in progress.
- Example served configurations: `examples/xpolicylab/` (chat agent, LingBot-VLA client).
- README in English and Simplified Chinese (`README.zh-CN.md`), with badges for the paper, arXiv, Hugging Face, GitHub,
  the project page, the citation and CI, a platform table with status, and a citation.

## 0.4.0: first public release

- **Routed systems.** `runRoutedEpisode` and `systems.mode: "routed"`: route memory (`route-memory`, `buildRouteTable`,
  `tools/route-table.mjs`) picks the first capability from development evidence, a boundary judge gate (`judge`,
  `createVlmJudge`) checks completion only when a capability returns, an escalation ladder decides what runs next under
  one shared budget, and success is read once from `environment.score()`. Offline demo: `npm run demo:routed`.
- **Asynchronous systems.** System 1 routing at every action boundary while System 2 thinks in the background; live
  events, sessions, a console and a sync comparison mode.
- **Extension points.** `python-robot` environments for your own Python driver class (template in
  `examples/robots/template_driver.py`); capability boundaries (`resumable`, `info.capability`) for environments that
  host frozen programs; `rea list` lists environments, policies and system roles.
- **Benchmarks and robots.** LIBERO / LIBERO-Pro (token control and resumable frozen programs), BEHAVIOR-1K program
  backend and online agent runner, RoboTwin VLA / code candidates with a success router, ARC-AGI-3, Gymnasium; ALOHA,
  LeRobot, OpenRAL, RPent and Unitree G1 (service, safety gate, cerebellum).
- **Safety.** Code-policy workers start without the parent's credentials; the G1 service binds to loopback by default.
- **Configuration.** Provider variables are `REA_MODEL`, `REA_BASE_URL`, `REA_API_KEY`, `REA_ENV_FILE` and
  `REA_POLICY_MODE`; the pre-release `FAST_*` names are read with a deprecation notice. The CLI is `rea`
  (`npm run rea --`).
