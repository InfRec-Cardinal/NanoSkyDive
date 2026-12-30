# Anything Using Agent

AUA gives a controller two ways to use a robot. A direct policy speaks the driver's action schema. A computer-use policy sees the robot's operator console and manipulates the same controls as a person. Both routes share the REA scheduler, sensor stream, goal replacement and action receipts.

```text
 WAV or mic ──► PCM ─────────────────┐
                └── optional ASR ──► goal change ──► cancel prior episode
 screen or robot ──► latest frame    │                      │
                          └──────────┴──► REA S1 ◄── rules or advice from S2
                                            │
                                 one S0 per decision
                                            │
                                validate action schema
                                            │
                         one writer, final canCommit check
                               ┌────────────┴────────────┐
                          CUA inputs                 RUA commands
                      browser or desktop             robot adapter
                               └──► console ─────────────┘
                                      │
                              receipt + new frame
```

## Dynamic controllers

With [heuristic controllers](heuristics.md) enabled, System 2 can create, replace and retire episode-local S0 rules. System 1 matches rules against the current observation before calling its permanent fallback. All controllers use the same action validation, input gate and receipts.

## Control loop

[The session](../src/aua/session.mjs) starts capture at the first goal and pauses between goals. Set `captureWhenIdle: true` to keep watching from construction through idle periods. A slower policy skips superseded frames. It receives newly arrived PCM through each frame timestamp, with a ten-second buffer bound. Raw images and audio stay out of REA history summaries. The session retains 16 dispatch receipts and exposes the four most recent receipts to the next observation, including across goal changes.

Each `setGoal` creates a fresh [REA asynchronous episode](../src/framework/async-runtime.mjs) against the same driver. Only one S2 request runs per episode. S1 can switch S0 at any action boundary. `--model` and `--planner` use the existing [visual policy](../src/framework/policy.mjs) and [chat thinker](../src/framework/systems.mjs). Model-free label and arm demos can run without a planner.

Replacement aborts the old episode, including its planner and any pending dispatch. A driver calls the supplied synchronous `canCommit()` immediately before the external input. The next goal waits for the previous writer to settle, then observes a frame captured after the handoff. A successful dispatch is followed by a fresh frame. `wait` reads the next available frame without touching the device. `done` ends the controller's task. Its success flag records the agent's completion decision. Use separate application assertions for evaluation.

A browser click becomes irrevocable at the Playwright call. The desktop driver checks again before writing to its input process. RUA checks before calling the REA robot environment and requests stop on cancellation. Physical response depends on the driver. A receipt means the driver accepted input. For the robot panel test, the final state and the number of robot moves are checked separately.

### Frame scheduling

During a goal, one sampler runs at `frameIntervalMs` (80 ms by default). New goals and browser or desktop action receipts also request a fresh sample immediately. If a capture is in flight at the receipt, the producer finishes it and starts one more. By default, only a sample started after the receipt can confirm that action. A frame confirms when the screen was sampled. Applications may take longer to render changes. Use `wait` for a subsequent observation without triggering an extra capture.

A push driver may know more about a frame already on its way. Return a unique `inputId` on a committed receipt and set `appliedInputId` on each frame to the last input applied **before the source sampled the pixels**. The reader then waits for a matching ID, even if it began listening before dispatch. Never tag an old frame at delivery time. Omit both fields for sources without this guarantee. See the [stream driver](../eval/compare/nano.mjs) and [paired measurement](comparison.md#pushed-frames).

Set `captureOnAction: false` to keep action feedback on the regular cadence. The native CLI uses this with a 100 ms interval. Direct robot and custom drivers retain paced sampling unless they or the session specify `captureOnAction: true`.

If frames arrive during S1 ranking, S0 receives the newest completed frame and all buffered PCM through its timestamp. Dispatch uses the exact frame S0 saw. Capture events include `captureMs`. See [timing and measurement](performance.md) for the CLI and the local probes.

## Use the SDK

Run from the repository root after installing the [browser prerequisites](../README.md#run-locally).

```js
import { chromium } from "playwright";
import { createAuaSession, createBrowserDriver, createLabelPolicy } from "nanoskydive";

const browser = await chromium.launch({ channel: "chromium" });
const page = await browser.newPage();
await page.setContent('<button>Left</button><button>Right</button>');
const agent = createAuaSession({
  driver: await createBrowserDriver(page),
  system0: [{ id: "controls", policy: createLabelPolicy() }],
  onEvent(event) {
    if (event.type === "receipt") console.log(event);
  },
});
try {
  const first = agent.setGoal("Left");
  const second = agent.setGoal("Right");
  console.log((await first).reason, (await second).reason);
} finally {
  await agent.close();
  await browser.close();
}
```

Call `agent.stop()` to interrupt while keeping the driver available. `agent.close()` also ends the sensor stream and closes the driver. The caller owns policy workers, browser lifetime and external voice sources. Feed events with `startVoice({ ...createCommands(agent), language: "zh" })`. To send waveform data directly, use `startVoice({ asr: false, onAudio: agent.audio })` with a native policy and an active goal.

### Two paths to the same arm

- [Direct RUA](../src/rua/driver.mjs) wraps an existing REA environment or a robot driver. New drivers default to preview. The [tabletop fixture](../examples/nanoskydive/arm.mjs) simulates stations A, B, C and a gripper. Existing adapters for [ALOHA and LeRobot](robots/README.md) and the [G1 service](robots/unitree-g1.md) remain in the tree.
- [CUA through a GUI](../examples/nanoskydive/arm.html) maps a button press to a single simulated arm action. The browser policy reads the visible three-part status, chooses an enabled control and waits for feedback. Move the block to a different station while the gripper is holding it and the new policy can continue from that state.

## Evidence

| Capability | Reproduction and observation |
| --- | --- |
| Listen during execution | [Voice tests](../test/cua-voice.test.mjs) block the recognizer and receive the next speech onset. The native probe receives more audio after its first click. |
| Observe during execution | [Session tests](../test/aua-session.test.mjs) hold the writer open and require two new frames before releasing it. |
| Plan while acting | [Vision bridge](../test/aua-vision.test.mjs) sends screenshots to concurrent model calls through a local streaming HTTP fixture. The planner response waits for a second fast request. |
| Continue with S2 pending | [Duplex replay](../scripts/check-duplex.mjs) keeps one planner response pending across all six clicks. The held response tests scheduling, not planner intelligence. |
| Change goals in flight | [AUA browser tests](../test/aua-browser.test.mjs) replace a pending goal and check the actual input received by Chromium. Late decisions, advice and transcripts are discarded. |
| Invalidate before commit | Browser tests cover a changed target, overlay, navigation, focus, replacement and the opposite case of a click already delivered. [Desktop tests](../test/cua-desktop.test.mjs) use simulated devices and a real process queue. |
| Joint audio, video and action modelling | [The trainable policy](../native/README.md) fuses raw waveform features, ordered frame patches and prior delivered actions in one causal network. Tests cover silence, colour, moved targets, acknowledgement, training and streaming equivalence. |

A local macOS replay with six synthesized words produced 50 frames, 221 audio packets, 47 decisions while the planner was pending and six correct browser clicks. A queued old click was suppressed. Frame and packet timing varies by host. The assertions check ordering and observed actions. The [separate 144-case evaluation](../native/README.md#train-and-evaluate) uses a held-out speaking rate with the same six synthetic voices used in training. Neither test covers unrestricted desktop tasks, microphone quality or hardware motion.
