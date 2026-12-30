#!/usr/bin/env node
import { parseArgs } from "node:util";
import { createInterface } from "node:readline";
import { chromium } from "playwright";
import {
  createAuaSession, createBrowserDriver, createDesktopDriver, createCommands, createLabelPolicy,
  createRedBRouter, createNativePolicy, createChatPolicy, createChatThinker, startVoice,
} from "../src/index.mjs";
import { armRoute, createArmPolicy, mountArm } from "../examples/nanoskydive/arm.mjs";

const flag = { type: "boolean" }, value = { type: "string" };
const { values: args } = parseArgs({ options: {
  url: value, desktop: flag, goal: value, model: value, planner: value, headed: flag, interactive: flag,
  arm: flag, redb: value, redbird: value, native: flag, mic: flag, wav: value, partial: flag, language: value,
  asr: value, help: flag, steps: value, profile: flag, heuristics: flag,
} });
args.redb ??= args.redbird;
if (args.help) {
  console.log(`nanoskydive [--url URL | --arm | --desktop] [--goal TEXT] [--headed] [--interactive]
  Default local page: --goal "Red > Blue"  (click labels in order)
  Robot console:     --arm --goal "Move block to C"
  Browser actions:   --goal "Search > type tulips > press Enter"
  Vision models:     --model FAST [--planner SLOW] with REA_BASE_URL and optional REA_API_KEY
  Local rules:       --heuristics --model FAST --planner SLOW lets S2 create and retire S0 rules
  RedB S1:           --redb DIR --model "LABEL=DEPLOYMENT,LABEL=DEPLOYMENT" [--planner SLOW]
  Desktop:           --desktop --model FAST --goal TEXT (controls your primary display)
  Voice:             --mic | --wav FILE [--asr MODEL] [--language zh] [--partial]
  Raw audio model:   --native --wav FILE | --native --mic
  Limits:            --steps COUNT
  Timing:            --profile for per-step latency in milliseconds
  Terminal:          one new goal per line, stop to interrupt, quit to exit`);
  process.exit(0);
}

async function systems() {
  const controls = { id: "controls", policy: createLabelPolicy(), description: "Exact visible label commands" };
  const chat = { baseUrl: process.env.REA_BASE_URL, apiKey: process.env.REA_API_KEY, mode: "json" };
  const systems = { system0: [controls], heuristics: args.heuristics };
  const planner = () => createChatThinker({ ...chat, model: args.planner ?? args.model, heuristics: args.heuristics });
  if (args.redb) {
    const labels = {};
    const backends = (args.model ?? "").split(",").map(entry => {
      const [id, deployment = id] = entry.trim().split("=");
      labels[id] = id;
      return { id, deployment };
    });
    if (backends.length < 2 || Object.keys(labels).length !== backends.length ||
        backends.some(({ id, deployment }) => !id || !deployment)) {
      throw new Error("RedB requires at least two distinct --model labels separated by commas");
    }
    systems.system0 = backends.map(({ id, deployment }) => ({
      id, kind: "vision", policy: createChatPolicy({ ...chat, fastActions: true, model: deployment }),
    }));
    if (args.planner) systems.system2 = planner();
    const router = await createRedBRouter({
      root: args.redb, models: labels, onRanking: result => console.log("RedB", result),
    });
    systems.system1 = router.route;
    systems.decisionTimeoutMs = 60000;
    systems.thinkEverySteps = 3;
    return { ...systems, close: router.close };
  }
  if (args.native) {
    systems.system0 = [{ id: "native", policy: createNativePolicy(), kind: "audio-video-action" }];
  } else if (args.model) {
    const policy = createChatPolicy({ ...chat, fastActions: true, model: args.model });
    systems.system0 = [{ id: "vision", policy, description: "Use screen pixels to operate the computer" }];
    if (!args.desktop) systems.system0.push(controls);
    systems.system1 = ({ advice }) => ({
      candidateId: advice?.candidateId ?? "vision", usedAdvice: Boolean(advice),
    });
    systems.thinkEverySteps = 3;
  } else if (args.arm) {
    systems.system0.push({ id: "arm-panel", policy: createArmPolicy() });
    systems.system1 = armRoute;
  }
  if (args.planner || args.model) systems.system2 = planner();
  return systems;
}

async function run(page) {
  const exit = Promise.withResolvers();
  const finish = () => exit.resolve();
  const fail = error => exit.reject(error);
  // A page can close while an audio worker is still starting.
  exit.promise.catch(() => {});
  page?.on("close", finish);
  process.once("SIGINT", finish);
  let arm, session, voice, terminal, system;
  try {
    if (args.arm) arm = await mountArm(page);
    else if (page) await page.goto(args.url ?? new URL("../examples/nanoskydive/colors.html", import.meta.url).href);
    const interactive = args.interactive || args.mic;
    if (args.native && !args.mic && !args.wav) throw new Error("Pass --wav FILE or --mic for the native policy.");
    system = await systems();
    if (args.native && !await system.system0[0].policy.ready) throw new Error("Native worker failed to start.");
    const pixels = Boolean(args.native || args.model || args.planner || args.redb);
    const driver = page ? await createBrowserDriver(page, { pixels })
      : await createDesktopDriver();
    let frames = 0, delivered = 0, trailing = 0, eof = false;
    session = createAuaSession({
      driver, ...system,
      frameIntervalMs: args.native ? 100 : 80,
      captureOnAction: !args.native,
      maxSteps: Number(args.steps ?? (interactive ? 36000 : 100)),
      maxDurationMs: interactive ? 3600000 : 60000,
      onEvent(event) {
        if (event.type === "frame") frames++;
        if (event.type === "thinking" && event.status === "failed") console.error("Planner", event.error);
        if (event.type === "heuristic") console.log("Heuristic", event.status, event.candidateId ?? "", event.reason ?? event.error ?? "");
        if (event.type === "receipt") {
          if (event.committed) delivered++;
          console.log(event.committed ? "sent" : "dropped", event.action, event.reason ?? "");
        }
      },
      onTransition(record) {
        if (args.profile && record.type === "step") {
          const { routingMs, policyMs, environmentMs, observationAgeAtDispatchMs } = record.timing;
          console.log("Timing (ms)", JSON.stringify({ step: record.step, action: record.action.name,
            route: +routingMs.toFixed(2), policy: +policyMs.toFixed(2), inputAndRefresh: +environmentMs.toFixed(2),
            frameAge: observationAgeAtDispatchMs }));
        }
        if (record.type === "step" && args.native && eof && !interactive && ++trailing >= 4) finish();
      },
    });
    const commands = createCommands(session, {
      partial: args.partial,
      onText: ({ text, final }) => console.log(final ? "heard" : "partial", text),
      onResult(result) {
        if (result.reason === "cancelled") return;
        console.log(result.reason, { steps: result.steps, frames, delivered,
          routedWhileThinking: result.asyncMetrics.routedWhileThinking });
        if (result.error || result.reason !== "success") {
          fail(new Error(result.error?.message ?? result.reason));
        } else if (!interactive && (!args.wav || eof)) finish();
      },
    });
    if (interactive) {
      console.log("Enter a goal, stop or quit.");
      terminal = createInterface({ input: process.stdin });
      let last;
      terminal.on("line", line => {
        if (line === "quit") finish();
        else last = commands.input(line);
      });
      if (!args.mic && !args.wav) terminal.on("close", () => Promise.resolve(last).then(finish, fail));
    }
    if (args.goal || args.native || (!args.wav && !interactive)) {
      const first = commands.input(args.goal ?? (args.native ? "Follow spoken colors" :
        args.arm ? "Move block to C" : "Red > Blue > Red"));
      if (!first && !args.wav && !interactive) finish();
    }
    if (args.mic || args.wav) {
      voice = await startVoice({ ...commands, wav: args.wav, asr: !args.native, language: args.language,
        model: args.asr, onError: fail });
      voice.done.then(() => {
        eof = true;
        if (!interactive && !args.native && !session.current) finish();
      }, fail);
    }
    await exit.promise;
    if (!interactive && args.native && !delivered) throw new Error("No click predicted for this recording.");
    if (!page || page.isClosed()) return;
    if (!args.url && !args.arm) console.log("Browser received", await page.evaluate(() => hits));
    if (args.arm) console.log(await page.locator("output").innerText());
  } finally {
    terminal?.close();
    await session?.close();
    system?.close?.();
    await voice?.close();
    for (const candidate of system?.system0 ?? []) await candidate.policy.close?.();
    await arm?.close();
    process.removeListener("SIGINT", finish);
  }
}

if (args.heuristics && (!args.model || !args.planner)) throw new Error("--heuristics requires --model and --planner.");
if (args.native && (args.model || args.arm || args.redb)) throw new Error("Use the native policy separately from --model and --arm.");
if (args.desktop && (args.arm || args.url || args.native || (!args.goal && !args.interactive && !args.mic && !args.wav))) {
  throw new Error("Use --desktop with an explicit goal, interactive input or speech, separately from browser demos.");
}
const browser = args.desktop ? null : await chromium.launch({ handleSIGINT: false, headless: !args.headed, channel: "chromium", executablePath: process.env.CHROMIUM_PATH });
try {
  await run(await browser?.newPage({ viewport: { width: 1080, height: 760 } }));
} finally {
  await browser?.close();
}
