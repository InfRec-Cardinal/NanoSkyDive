# RedBird as System 1

NanoSkyDive uses the [RedBird release](https://huggingface.co/InfRec-Cardinal/RedB-v0.1-2B) as a local router. It estimates which of the available model-backed S0 controllers best fits the request. S0 proposes one action, the driver checks whether it can still be committed, and an optional S2 planner provides guidance in parallel.

## Try the actual checkpoint

Install the [browser prerequisites](../README.md#run-locally). Obtain the full release from [Hugging Face](https://huggingface.co/InfRec-Cardinal/RedB-v0.1-2B) or [ModelScope](https://modelscope.cn/models/InfRec-Cardinal/RedB-v0.1-2B). The download commands use the published repository ID. The router appears as RedBird in NanoSkyDive. The release includes Python inference code that will run locally. Use a separate environment for its dependencies.

```sh
export REDBIRD_ROOT="$PWD/RedBird"
hf download InfRec-Cardinal/RedB-v0.1-2B --local-dir "$REDBIRD_ROOT"
# Alternative mirror
# ms download InfRec-Cardinal/RedB-v0.1-2B --local-dir "$REDBIRD_ROOT"
python3.11 -m venv .venv-redbird
export REDBIRD_PYTHON="$PWD/.venv-redbird/bin/python"
"$REDBIRD_PYTHON" -m pip install -r "$REDBIRD_ROOT/requirements.txt"
npm run demo:redbird
```

This probe runs RedBird on the initial Chromium screenshot and the goal `Blue > Red > Blue`. It dispatches the selected S0 slot to a scripted label controller. Both slots use the same script so you can reproduce the test without backend credentials. On a local CPU run the two estimates were 0.748 for `qwen/qwen3.8-omni-flash` and 0.617 for `gpt-6.1-sol`. The second controller slot was selected and the browser received all three clicks in order. These are independent model scores for one input, not measured success rates. The test does not compare the two remote models.

## Choosing a device

The checkpoint uses CUDA when available and CPU otherwise. Set `REDBIRD_DEVICE` for the CLI or pass `device` to `createRedBirdRouter` to override that choice. On an Apple Silicon Mac with PyTorch MPS support and sufficient unified memory, try `REDBIRD_DEVICE=mps npm run demo:redbird`. Keep the router alive across goals to amortize loading the weights. MPS can take longer to initialize, and floating-point results can vary slightly across devices.

To compare devices on the same task, run the following commands separately on a compatible machine.

```sh
REDBIRD_DEVICE=cpu npm run demo:redbird -- --profile
REDBIRD_DEVICE=mps npm run demo:redbird -- --profile
```

`loadMs` measures worker startup through checkpoint readiness. `firstMs` measures the initial ranking on a 640 × 360 Chromium screenshot. After checking the three scripted clicks, the probe replays each post-click screenshot with the same initial text and candidate list. Each replay forces a fresh ranking with the loaded model. `warmMs` reports those three durations. The timings exclude browser launch, screen capture and controller execution. The probe keeps the screenshots in memory.

## Route real vision requests

Use a streaming chat endpoint with image and JSON response support. Set `REA_BASE_URL` and, when needed, `REA_API_KEY`. List the compatible deployments you actually have. Each entry maps one RedBird vocabulary label to your endpoint's name for the corresponding backend. Omit `=deployment` if they match. Only the chosen S0 backend receives an action request. A configured S2 also receives screen data.

```sh
node scripts/nanoskydive.mjs --redbird "$REDBIRD_ROOT" \
  --model "gpt-6.1-sol=$SOL_DEPLOYMENT,qwen/qwen3.8-omni-flash=$QWEN_DEPLOYMENT" \
  --url "$PAGE_URL" --goal "Find and focus the search field" --headed
```

Add `--planner "$PLANNER_MODEL"` for background planning. With RedBird enabled this is opt-in. The checkpoint knows 32 labels. Do not map unrelated scripts, robot commands or the red/blue policy to a model label. Use the ordinary label or arm route for those capabilities.

## SDK

```js
import { createAuaSession, createRedBirdRouter } from "nanoskydive";

const router = await createRedBirdRouter({
  models: { sol: "gpt-6.1-sol", omni: "qwen/qwen3.8-omni-flash" },
  refreshSteps: 8,
  onRanking: ({ model, scores, sourceStep }) => console.log(model, scores, sourceStep),
});
// driver, solPolicy and omniPolicy come from the calling application.
const agent = createAuaSession({
  driver, system1: router.route,
  system0: [{ id: "sol", policy: solPolicy }, { id: "omni", policy: omniPolicy }],
});
try {
  await agent.setGoal("Find and focus the search field");
} finally {
  await agent.close();
  router.close();
}
```

The SDK also works with REA's asynchronous `systems.system1` module factory using `{ type: "module", options: { module: "nanoskydive/routers/redbird", models } }`. Use one router per session. The Python worker loads once and receives the goal, first image, visible text, available action names, most recent action, feedback and any planner directive. Raw microphone samples stay in the speech or native policy path.

The first decision waits for a ranking. The fast controller then keeps acting while the router checks for changes every eight steps by default. At most one background refresh runs at a time. When the encoded frame and every other field sent to RedBird are identical to the last scored request, the router skips inference. `sourceStep` stays at the last actual inference, and `onRanking` fires only for fresh results. A new goal or a changed set of eligible candidates starts with a fresh ranking, even on an unchanged screen.

Cancellation invalidates pending input immediately. The worker reads cancellations during inference and checks them between vision and language blocks. A kernel already running can still finish. The next request uses the same loaded checkpoint and cannot receive a score from the superseded request.

## Scope and license

The router is an optional dependency. Its external Python code, model weights and accompanying terms remain under the [RedBird Community License 1.0](https://huggingface.co/InfRec-Cardinal/RedB-v0.1-2B/blob/main/LICENSE). NanoSkyDive ships the bridge and the separate [two-colour policy](../native/README.md). It does not redistribute the RedBird checkpoint.
