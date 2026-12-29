# RedBird-2B as System 1

NanoSkyDive uses the [RedBird-2B release](https://huggingface.co/InfRec-Cardinal/RedBird-2B) as a local router. It estimates which of the available model-backed S0 controllers best fits the request. S0 proposes one action, the driver checks whether it can still be committed, and an optional S2 planner provides guidance in parallel.

## Try the actual checkpoint

Install the [browser prerequisites](../README.md#run-locally). Obtain the full release from [Hugging Face](https://huggingface.co/InfRec-Cardinal/RedBird-2B) or [ModelScope](https://modelscope.cn/models/InfRec-Cardinal/RedBird-2B). It includes Python inference code that will run locally. Use a separate environment for its dependencies.

```sh
export REDBIRD_ROOT="$PWD/RedBird-2B"
hf download InfRec-Cardinal/RedBird-2B --local-dir "$REDBIRD_ROOT"
# Alternative mirror
# ms download InfRec-Cardinal/RedBird-2B --local-dir "$REDBIRD_ROOT"
python3.11 -m venv .venv-redbird
export REDBIRD_PYTHON="$PWD/.venv-redbird/bin/python"
"$REDBIRD_PYTHON" -m pip install -r "$REDBIRD_ROOT/requirements.txt"
npm run demo:redbird
```

This probe runs RedBird on the initial Chromium screenshot and the goal `Blue > Red > Blue`. It dispatches the selected S0 slot to a scripted label controller. Both slots use the same script so you can reproduce the test without backend credentials. On a local CPU run the two estimates were 0.748 for `qwen/qwen3.8-omni-flash` and 0.617 for `gpt-6.1-sol`. The second controller slot was selected and the browser received all three clicks in order. These are independent model scores for one input, not measured success rates. The test does not compare the two remote models.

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

The first decision waits for the ranking. Later decisions reuse it while a single background refresh runs, by default starting eight steps after its source frame. A changed candidate set or new goal forces a new ranking. A stale result cannot select a controller for the next goal. Cancellation invalidates pending input immediately. An already running forward pass may still consume compute before the worker accepts a new request.

## Scope and license

The router is an optional dependency. Its external Python code, model weights and accompanying terms remain under the [RedBird Community License 1.0](https://huggingface.co/InfRec-Cardinal/RedBird-2B/blob/main/LICENSE). NanoSkyDive ships the bridge and the separate [two-colour policy](../native/README.md). It does not redistribute the RedBird checkpoint.
